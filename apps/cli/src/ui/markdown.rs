use comrak::{
    Arena, Options,
    nodes::{AstNode, ListType, NodeValue},
    parse_document,
};
use ratatui::{
    style::{Color, Modifier, Style},
    text::Span,
};
use std::{
    cell::RefCell,
    collections::{HashMap, hash_map::DefaultHasher},
    hash::{Hash, Hasher},
    sync::Arc,
};
use unicode_width::UnicodeWidthStr;

use super::theme::conversation_body_text_style;

const MARKDOWN_CACHE_CAPACITY: usize = 1024;
const MARKDOWN_CACHE_EVICT_TARGET: usize = 768;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct MarkdownCacheKey {
    text_hash: u64,
    text: String,
    fg: Option<Color>,
    add_modifier: Modifier,
}

impl MarkdownCacheKey {
    fn new(text: &str, body_style: Style) -> Self {
        let mut hasher = DefaultHasher::new();
        text.hash(&mut hasher);
        Self {
            text_hash: hasher.finish(),
            text: text.to_string(),
            fg: body_style.fg,
            add_modifier: body_style.add_modifier,
        }
    }
}

type CachedMarkdownLines = Arc<Vec<Vec<Span<'static>>>>;

struct MarkdownLruCache {
    entries: HashMap<MarkdownCacheKey, (u64, CachedMarkdownLines)>,
    clock: u64,
    #[cfg(test)]
    parse_count: usize,
}

impl MarkdownLruCache {
    fn new() -> Self {
        Self {
            entries: HashMap::with_capacity(256),
            clock: 0,
            #[cfg(test)]
            parse_count: 0,
        }
    }

    fn next_tick(&mut self) -> u64 {
        self.clock = self.clock.wrapping_add(1);
        self.clock
    }

    fn get(&mut self, key: &MarkdownCacheKey) -> Option<Arc<Vec<Vec<Span<'static>>>>> {
        let tick = self.next_tick();
        if let Some((last_used, value)) = self.entries.get_mut(key) {
            *last_used = tick;
            return Some(Arc::clone(value));
        }
        None
    }

    fn insert(&mut self, key: MarkdownCacheKey, value: Arc<Vec<Vec<Span<'static>>>>) {
        if self.entries.len() >= MARKDOWN_CACHE_CAPACITY {
            self.evict_lru();
        }
        let tick = self.next_tick();
        self.entries.insert(key, (tick, value));
    }

    /// Evicts the least-recently-used 25% of entries without clearing hot blocks.
    fn evict_lru(&mut self) {
        if self.entries.len() <= MARKDOWN_CACHE_EVICT_TARGET {
            return;
        }
        let mut timestamps: Vec<u64> = self.entries.values().map(|(ts, _)| *ts).collect();
        let remove_count = self
            .entries
            .len()
            .saturating_sub(MARKDOWN_CACHE_EVICT_TARGET);
        if remove_count == 0 || remove_count >= timestamps.len() {
            return;
        }
        let (_, threshold, _) = timestamps.select_nth_unstable(remove_count);
        let cutoff = *threshold;
        self.entries.retain(|_, (ts, _)| *ts > cutoff);
    }
}

thread_local! {
    static MARKDOWN_CACHE: RefCell<MarkdownLruCache> = RefCell::new(MarkdownLruCache::new());
}

pub(in crate::ui) fn markdown_lines(text: &str) -> Vec<Vec<Span<'static>>> {
    markdown_lines_with_style(text, conversation_body_text_style())
}

pub(in crate::ui) fn markdown_lines_with_style(
    text: &str,
    body_style: Style,
) -> Vec<Vec<Span<'static>>> {
    if text.is_empty() {
        return vec![vec![]];
    }

    // Documents containing link reference definitions (e.g. `[id]: https://...`) have cross-block
    // resolution semantics; cache them whole rather than splitting into blocks.
    if contains_link_reference_definition(text) {
        return parse_or_get_cached_block(text, body_style).as_ref().clone();
    }

    let blocks = split_markdown_blocks(text);
    if blocks.len() <= 1 {
        let slice = blocks.first().copied().unwrap_or(text);
        return parse_or_get_cached_block(slice, body_style)
            .as_ref()
            .clone();
    }

    let mut out = Vec::new();
    for block in blocks {
        let rendered = parse_or_get_cached_block(block, body_style);
        // An empty single-line sentinel from a whitespace-only block shouldn't add spurious rows.
        if rendered.len() == 1 && rendered[0].is_empty() {
            continue;
        }
        out.extend(rendered.iter().cloned());
    }
    if out.is_empty() { vec![vec![]] } else { out }
}

fn parse_or_get_cached_block(text: &str, body_style: Style) -> Arc<Vec<Vec<Span<'static>>>> {
    let key = MarkdownCacheKey::new(text, body_style);
    MARKDOWN_CACHE.with(|cache| {
        let mut cache = cache.borrow_mut();
        if let Some(hit) = cache.get(&key) {
            return hit;
        }

        let parsed = Arc::new(parse_markdown_uncached(text, body_style));
        #[cfg(test)]
        {
            cache.parse_count += 1;
        }
        cache.insert(key, Arc::clone(&parsed));
        parsed
    })
}

fn parse_markdown_uncached(text: &str, body_style: Style) -> Vec<Vec<Span<'static>>> {
    let arena = Arena::new();
    let root = parse_document(&arena, text, &markdown_options());

    let mut builder = MdBuilder::new();
    render_markdown_node(root, &mut builder, body_style, 0, false);
    builder.into_lines()
}

fn contains_link_reference_definition(text: &str) -> bool {
    for line in text.lines() {
        let trimmed = line.trim_start();
        if let Some(rest) = trimmed.strip_prefix('[')
            && let Some(close_idx) = rest.find("]:")
            && close_idx > 0
            && !rest[..close_idx].contains('[')
        {
            return true;
        }
    }
    false
}

fn fence_marker(line: &str) -> Option<(u8, usize)> {
    let trimmed = line.trim_start();
    let leading_spaces = line.len().saturating_sub(trimmed.len());
    if leading_spaces > 3 {
        return None;
    }
    let first = *trimmed.as_bytes().first()?;
    if first != b'`' && first != b'~' {
        return None;
    }
    let count = trimmed.bytes().take_while(|&b| b == first).count();
    if count < 3 {
        return None;
    }
    Some((first, count))
}

fn is_closing_fence(line: &str, open_char: u8, open_len: usize) -> bool {
    let trimmed = line.trim_start();
    let leading_spaces = line.len().saturating_sub(trimmed.len());
    if leading_spaces > 3 {
        return false;
    }
    let count = trimmed.bytes().take_while(|&b| b == open_char).count();
    count >= open_len && trimmed[count..].trim().is_empty()
}

fn is_ordered_list_item(line: &str) -> bool {
    let trimmed = line.trim_start();
    let digits = trimmed.bytes().take_while(|b| b.is_ascii_digit()).count();
    if digits == 0 || digits > 9 {
        return false;
    }
    let after = &trimmed.as_bytes()[digits..];
    matches!(after.first(), Some(b'.' | b')'))
        && after
            .get(1)
            .is_none_or(|b| *b == b' ' || *b == b'\t' || *b == b'\r' || *b == b'\n')
}

fn is_indented_continuation(line: &str) -> bool {
    line.starts_with("  ") || line.starts_with('\t')
}

/// Splits Markdown text into independent top-level blocks separated by blank lines outside
/// fenced code blocks, preserving loose ordered lists and indented continuations within a block.
fn split_markdown_blocks(text: &str) -> Vec<&str> {
    let mut blocks = Vec::new();
    let mut block_start: Option<usize> = None;
    let mut block_end: usize = 0;
    let mut active_fence: Option<(u8, usize)> = None;
    let mut block_has_ordered_list = false;
    let mut saw_blank_since_content = false;

    let mut offset = 0usize;
    for raw_line in text.split_inclusive('\n') {
        let line_len = raw_line.len();
        let line = raw_line.trim_end_matches(['\r', '\n']);

        if let Some((fence_char, fence_len)) = active_fence {
            block_end = offset + line_len;
            if is_closing_fence(line, fence_char, fence_len) {
                active_fence = None;
            }
            offset += line_len;
            continue;
        }

        if line.trim().is_empty() {
            if block_start.is_some() {
                saw_blank_since_content = true;
            }
            offset += line_len;
            continue;
        }

        if saw_blank_since_content {
            let keep_in_same_block = (block_has_ordered_list && is_ordered_list_item(line))
                || is_indented_continuation(line);
            if !keep_in_same_block {
                if let Some(start) = block_start.take() {
                    blocks.push(&text[start..block_end]);
                }
                block_has_ordered_list = false;
            }
            saw_blank_since_content = false;
        }

        if block_start.is_none() {
            block_start = Some(offset);
        }
        if is_ordered_list_item(line) {
            block_has_ordered_list = true;
        }
        if let Some((fence_char, fence_len)) = fence_marker(line) {
            let after_fence = &line.trim_start()[fence_len..];
            // CommonMark: backtick info strings cannot contain backticks.
            if fence_char != b'`' || !after_fence.contains('`') {
                active_fence = Some((fence_char, fence_len));
            }
        }
        block_end = offset + line_len;
        offset += line_len;
    }

    if let Some(start) = block_start {
        blocks.push(&text[start..block_end]);
    }
    blocks
}

fn markdown_options() -> Options<'static> {
    let mut opts = Options::default();
    opts.extension.strikethrough = true;
    opts.extension.table = true;
    opts.extension.tasklist = true;
    opts.extension.autolink = true;
    opts.extension.superscript = true;
    opts.render.hardbreaks = true;
    opts
}

fn render_markdown_node<'a>(
    node: &'a AstNode<'a>,
    builder: &mut MdBuilder,
    style: Style,
    list_depth: usize,
    in_table_cell: bool,
) {
    match &node.data.borrow().value {
        NodeValue::Document => {
            for child in node.children() {
                render_markdown_node(child, builder, style, list_depth, false);
            }
        }
        NodeValue::Paragraph => {
            for child in node.children() {
                render_markdown_node(child, builder, style, list_depth, in_table_cell);
            }
            if !in_table_cell {
                builder.new_line();
            }
        }
        NodeValue::Heading(heading) => {
            let h_style = style
                .fg(Color::Yellow)
                .add_modifier(Modifier::BOLD)
                .add_modifier(if heading.level <= 2 {
                    Modifier::UNDERLINED
                } else {
                    Modifier::empty()
                });
            for child in node.children() {
                render_markdown_node(child, builder, h_style, list_depth, in_table_cell);
            }
            if !in_table_cell {
                builder.new_line();
            }
        }
        NodeValue::Text(text) => {
            builder.push_span(Span::styled(text.to_string(), style));
        }
        NodeValue::Code(code) => {
            builder.push_span(Span::styled(
                format!("`{}`", code.literal),
                style.fg(Color::Magenta),
            ));
        }
        NodeValue::CodeBlock(code) => {
            builder.new_line();
            let code_style = Style::default().fg(Color::Cyan);
            for line in code.literal.lines() {
                builder.push_span(Span::styled(format!("  {}", line), code_style));
                builder.new_line();
            }
            builder.new_line();
        }
        NodeValue::Strong => {
            let strong_style = style.add_modifier(Modifier::BOLD);
            for child in node.children() {
                render_markdown_node(child, builder, strong_style, list_depth, in_table_cell);
            }
        }
        NodeValue::Emph => {
            let emph_style = style.add_modifier(Modifier::ITALIC);
            for child in node.children() {
                render_markdown_node(child, builder, emph_style, list_depth, in_table_cell);
            }
        }
        NodeValue::Strikethrough => {
            let strike_style = style.add_modifier(Modifier::CROSSED_OUT);
            for child in node.children() {
                render_markdown_node(child, builder, strike_style, list_depth, in_table_cell);
            }
        }
        NodeValue::SoftBreak | NodeValue::LineBreak => {
            if !in_table_cell {
                builder.new_line();
            } else {
                builder.push_span(Span::raw(" "));
            }
        }
        NodeValue::ThematicBreak => {
            builder.push_span(Span::styled(
                "--------------------------------".to_string(),
                style.fg(Color::DarkGray),
            ));
            builder.new_line();
        }
        NodeValue::List(list) => {
            let mut idx = 0usize;
            for item in node.children() {
                idx += 1;
                let indent = "  ".repeat(list_depth);
                let marker = match list.list_type {
                    ListType::Bullet => "- ".to_string(),
                    ListType::Ordered => format!("{}. ", idx),
                };
                builder.push_span(Span::raw(indent));
                builder.push_span(Span::styled(
                    marker,
                    Style::default()
                        .fg(Color::Yellow)
                        .add_modifier(Modifier::BOLD),
                ));
                render_markdown_node(item, builder, style, list_depth + 1, false);
                builder.new_line();
            }
        }
        NodeValue::Item(_) => {
            for child in node.children() {
                render_markdown_node(child, builder, style, list_depth, in_table_cell);
            }
        }
        NodeValue::Link(_) => {
            let link_style = style
                .fg(Color::Blue)
                .add_modifier(Modifier::UNDERLINED | Modifier::BOLD);
            for child in node.children() {
                render_markdown_node(child, builder, link_style, list_depth, in_table_cell);
            }
        }
        NodeValue::Table(_) => {
            render_bordered_table(node, builder, style);
        }
        NodeValue::TableRow(_) | NodeValue::TableCell => {}
        _ => {
            for child in node.children() {
                render_markdown_node(child, builder, style, list_depth, in_table_cell);
            }
        }
    }
}

fn collect_table_rows<'a>(table_node: &'a AstNode<'a>) -> Vec<Vec<String>> {
    table_node
        .children()
        .filter_map(|row_node| match &row_node.data.borrow().value {
            NodeValue::TableRow(_) => Some(
                row_node
                    .children()
                    .map(|cell| extract_inline_plain_text(cell))
                    .collect(),
            ),
            _ => None,
        })
        .collect()
}

fn extract_inline_plain_text<'a>(node: &'a AstNode<'a>) -> String {
    let mut out = String::new();
    extract_inline_plain_text_inner(node, &mut out);
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn extract_inline_plain_text_inner<'a>(node: &'a AstNode<'a>, out: &mut String) {
    match &node.data.borrow().value {
        NodeValue::Text(text) => out.push_str(text),
        NodeValue::Code(code) => out.push_str(&code.literal),
        NodeValue::SoftBreak | NodeValue::LineBreak => out.push(' '),
        _ => {
            for child in node.children() {
                extract_inline_plain_text_inner(child, out);
            }
        }
    }
}

fn compute_column_widths(rows: &[Vec<String>]) -> Vec<usize> {
    let column_count = rows.iter().map(|row| row.len()).max().unwrap_or(0);
    let mut widths = vec![0usize; column_count];
    for row in rows {
        for (index, cell) in row.iter().enumerate() {
            widths[index] = widths[index].max(UnicodeWidthStr::width(cell.as_str()));
        }
    }
    widths.into_iter().map(|width| width.max(1)).collect()
}

fn pad_cell(text: &str, width: usize) -> String {
    let visible_width = UnicodeWidthStr::width(text);
    if visible_width >= width {
        text.to_string()
    } else {
        format!("{text}{}", " ".repeat(width - visible_width))
    }
}

fn table_border_style() -> Style {
    Style::default().fg(Color::DarkGray)
}

fn build_table_row_spans(
    cells: &[String],
    column_widths: &[usize],
    row_style: Style,
) -> Vec<Span<'static>> {
    let border_style = table_border_style();
    let mut spans = Vec::new();
    spans.push(Span::styled("│".to_string(), border_style));
    for (index, width) in column_widths.iter().enumerate() {
        let cell = cells.get(index).map(String::as_str).unwrap_or("");
        spans.push(Span::raw(" ".to_string()));
        spans.push(Span::styled(pad_cell(cell, *width), row_style));
        spans.push(Span::raw(" ".to_string()));
        spans.push(Span::styled("│".to_string(), border_style));
    }
    spans
}

fn horizontal_border(left: char, middle: char, right: char, column_widths: &[usize]) -> String {
    let mut line = String::new();
    line.push(left);
    for (index, width) in column_widths.iter().enumerate() {
        line.push_str(&"─".repeat(width + 2));
        if index + 1 < column_widths.len() {
            line.push(middle);
        }
    }
    line.push(right);
    line
}

fn render_bordered_table<'a>(table_node: &'a AstNode<'a>, builder: &mut MdBuilder, style: Style) {
    let rows = collect_table_rows(table_node);
    if rows.is_empty() {
        return;
    }

    let column_widths = compute_column_widths(&rows);
    let border_style = table_border_style();

    builder.new_line();
    builder.push_line_styled(
        horizontal_border('┌', '┬', '┐', &column_widths),
        border_style,
    );

    for (row_index, row) in rows.iter().enumerate() {
        let row_style = if row_index == 0 {
            style.add_modifier(Modifier::BOLD)
        } else {
            style
        };
        builder.push_line_spans(build_table_row_spans(row, &column_widths, row_style));
        if row_index == 0 && rows.len() > 1 {
            builder.push_line_styled(
                horizontal_border('├', '┼', '┤', &column_widths),
                border_style,
            );
        }
    }

    builder.push_line_styled(
        horizontal_border('└', '┴', '┘', &column_widths),
        border_style,
    );
    builder.new_line();
}

struct MdBuilder {
    lines: Vec<Vec<Span<'static>>>,
}

impl MdBuilder {
    fn new() -> Self {
        Self {
            lines: vec![Vec::new()],
        }
    }

    fn push_span(&mut self, span: Span<'static>) {
        if let Some(last) = self.lines.last_mut() {
            last.push(span);
        }
    }

    fn push_line_styled(&mut self, text: String, style: Style) {
        self.lines.push(vec![Span::styled(text, style)]);
    }

    fn push_line_spans(&mut self, spans: Vec<Span<'static>>) {
        self.lines.push(spans);
    }

    fn new_line(&mut self) {
        if self.lines.last().map(|l| l.is_empty()).unwrap_or(false) {
            return;
        }
        self.lines.push(Vec::new());
    }

    fn into_lines(mut self) -> Vec<Vec<Span<'static>>> {
        while self.lines.len() > 1 && self.lines.last().is_some_and(|l| l.is_empty()) {
            self.lines.pop();
        }
        if self.lines.is_empty() {
            vec![vec![]]
        } else {
            self.lines
        }
    }
}

#[cfg(test)]
mod markdown_table_tests {
    use super::{
        MARKDOWN_CACHE, MARKDOWN_CACHE_CAPACITY, conversation_body_text_style, markdown_lines,
        markdown_lines_with_style, parse_markdown_uncached, split_markdown_blocks,
    };

    #[test]
    fn pipe_rows_without_separator_stay_plain_text() {
        let sample = "Col A | Col B | Col C\nRow 1 | Val 1 | Val 2";
        let lines = markdown_lines(sample);
        let rendered = lines
            .iter()
            .map(|line| {
                line.iter()
                    .map(|span| span.content.as_ref())
                    .collect::<String>()
            })
            .collect::<Vec<_>>();
        assert!(
            !rendered.iter().any(|line| line.contains('┌')),
            "rows without GFM separator should not become bordered tables: {rendered:?}"
        );
    }

    #[test]
    fn block_cached_render_matches_whole_document_parse() {
        let doc = "# Title\n\n\
First **bold** paragraph with `inline` code.\n\n\
```rust\nfn main() {\n\n    println!(\"blank inside fence\");\n}\n```\n\n\
1. First ordered item\n\n\
2. Second ordered item\n\n\
- Bullet A\n\
- Bullet B\n\n\
| Col 1 | Col 2 |\n\
| --- | --- |\n\
| A | B |\n\n\
Final paragraph with [link](https://example.com) and ~~strike~~.";

        let style = conversation_body_text_style();
        let expected = parse_markdown_uncached(doc, style);
        let actual = markdown_lines_with_style(doc, style);
        assert_eq!(actual, expected);
    }

    #[test]
    fn reference_links_match_whole_document_parse() {
        let doc = "See [docs][ref-1] for details.\n\n[ref-1]: https://example.com/docs";
        let style = conversation_body_text_style();
        assert_eq!(
            markdown_lines_with_style(doc, style),
            parse_markdown_uncached(doc, style)
        );
    }

    #[test]
    fn streaming_tail_reuses_settled_blocks_without_reparsing() {
        MARKDOWN_CACHE.with(|c| {
            let mut cache = c.borrow_mut();
            cache.entries.clear();
            cache.parse_count = 0;
        });

        let style = conversation_body_text_style();
        let settled = "# Heading\n\nFirst settled paragraph.\n\n```rust\nlet x = 1;\n```\n\n";
        let first = format!("{settled}Streaming token 1");
        let _ = markdown_lines_with_style(&first, style);
        let after_first = MARKDOWN_CACHE.with(|c| c.borrow().parse_count);
        assert_eq!(after_first, 4, "3 settled blocks + 1 tail block");

        for i in 2..=10 {
            let next = format!("{settled}Streaming token 1..{i}");
            let _ = markdown_lines_with_style(&next, style);
        }
        let after_stream = MARKDOWN_CACHE.with(|c| c.borrow().parse_count);
        assert_eq!(
            after_stream,
            after_first + 9,
            "only the active tail block should be parsed per streaming delta"
        );
    }

    #[test]
    fn lru_eviction_preserves_hot_entries_instead_of_clearing_all() {
        MARKDOWN_CACHE.with(|c| {
            let mut cache = c.borrow_mut();
            cache.entries.clear();
            cache.parse_count = 0;
        });
        let style = conversation_body_text_style();
        let hot = "hot paragraph reused often";
        let _ = markdown_lines_with_style(hot, style);

        for i in 0..(MARKDOWN_CACHE_CAPACITY + 10) {
            if i % 100 == 0 {
                // Keep `hot` recently accessed.
                let _ = markdown_lines_with_style(hot, style);
            }
            let _ = markdown_lines_with_style(&format!("cold block {i}"), style);
        }

        let before_recheck = MARKDOWN_CACHE.with(|c| c.borrow().parse_count);
        let _ = markdown_lines_with_style(hot, style);
        let after_recheck = MARKDOWN_CACHE.with(|c| c.borrow().parse_count);
        assert_eq!(
            before_recheck, after_recheck,
            "hot entry should survive LRU eviction"
        );
        let len = MARKDOWN_CACHE.with(|c| c.borrow().entries.len());
        assert!(len > 500 && len <= MARKDOWN_CACHE_CAPACITY);
    }

    #[test]
    fn split_markdown_blocks_keeps_blank_lines_inside_fences() {
        let doc = "Intro\n\n```\nline 1\n\nline 2\n```\n\nOutro";
        let blocks = split_markdown_blocks(doc);
        assert_eq!(blocks.len(), 3);
        assert!(blocks[1].contains("line 1\n\nline 2"));
    }
}
