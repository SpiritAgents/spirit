use comrak::{
    Arena, Options,
    nodes::{AstNode, ListType, NodeValue, TableAlignment},
    parse_document,
};
use ratatui::{
    layout::Alignment,
    style::{Color, Modifier, Style},
    text::{Line, Span},
};
use std::{
    borrow::Cow,
    cell::RefCell,
    collections::{HashMap, hash_map::DefaultHasher},
    hash::{Hash, Hasher},
    sync::Arc,
};
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

use super::theme::conversation_body_text_style;
use crate::{bidi, conversation_select::LogicalHistoryLine, locale::TextDirection};

const MARKDOWN_CACHE_CAPACITY: usize = 1024;
const MARKDOWN_CACHE_EVICT_TARGET: usize = 768;
const MIN_BORDERED_TABLE_COL_WIDTH: usize = 4;
const STATIC_SPACE_PAD: &str = "                                ";

#[derive(Clone, Debug, PartialEq, Eq)]
struct MarkdownCacheKey {
    text_hash: u64,
    text: String,
    fg: Option<Color>,
    add_modifier: Modifier,
    max_width: Option<usize>,
    direction: TextDirection,
    bidi_mode: bidi::BidiDisplayMode,
}

#[derive(Clone, Copy)]
struct MarkdownCacheKeyRef<'a> {
    bucket_hash: u64,
    text_hash: u64,
    text: &'a str,
    fg: Option<Color>,
    add_modifier: Modifier,
    max_width: Option<usize>,
    direction: TextDirection,
    bidi_mode: bidi::BidiDisplayMode,
}

impl<'a> MarkdownCacheKeyRef<'a> {
    fn new(
        text: &'a str,
        body_style: Style,
        max_width: Option<usize>,
        direction: TextDirection,
        bidi_mode: bidi::BidiDisplayMode,
    ) -> Self {
        let mut text_hasher = DefaultHasher::new();
        text.hash(&mut text_hasher);
        let text_hash = text_hasher.finish();

        let mut bucket_hasher = DefaultHasher::new();
        text_hash.hash(&mut bucket_hasher);
        body_style.fg.hash(&mut bucket_hasher);
        body_style.add_modifier.hash(&mut bucket_hasher);
        max_width.hash(&mut bucket_hasher);
        direction.hash(&mut bucket_hasher);
        bidi_mode.hash(&mut bucket_hasher);
        let bucket_hash = bucket_hasher.finish();

        Self {
            bucket_hash,
            text_hash,
            text,
            fg: body_style.fg,
            add_modifier: body_style.add_modifier,
            max_width,
            direction,
            bidi_mode,
        }
    }

    fn to_owned_key(self) -> MarkdownCacheKey {
        MarkdownCacheKey {
            text_hash: self.text_hash,
            text: self.text.to_string(),
            fg: self.fg,
            add_modifier: self.add_modifier,
            max_width: self.max_width,
            direction: self.direction,
            bidi_mode: self.bidi_mode,
        }
    }
}

impl MarkdownCacheKey {
    fn matches(&self, other: &MarkdownCacheKeyRef<'_>) -> bool {
        self.text_hash == other.text_hash
            && self.fg == other.fg
            && self.add_modifier == other.add_modifier
            && self.max_width == other.max_width
            && self.direction == other.direction
            && self.bidi_mode == other.bidi_mode
            && self.text == other.text
    }
}

type CachedMarkdownLines = Arc<Vec<LogicalHistoryLine>>;

struct MarkdownCacheEntry {
    key: MarkdownCacheKey,
    last_used: u64,
    value: CachedMarkdownLines,
}

enum MarkdownCacheBucket {
    Single(MarkdownCacheEntry),
    Multiple(Vec<MarkdownCacheEntry>),
}

struct MarkdownLruCache {
    entries: HashMap<u64, MarkdownCacheBucket>,
    entry_count: usize,
    clock: u64,
    #[cfg(test)]
    parse_count: usize,
}

impl MarkdownLruCache {
    fn new() -> Self {
        Self {
            entries: HashMap::with_capacity(256),
            entry_count: 0,
            clock: 0,
            #[cfg(test)]
            parse_count: 0,
        }
    }

    #[cfg(test)]
    fn clear(&mut self) {
        self.entries.clear();
        self.entry_count = 0;
        self.parse_count = 0;
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.entry_count
    }

    fn next_tick(&mut self) -> u64 {
        self.clock = self.clock.wrapping_add(1);
        self.clock
    }

    fn get(&mut self, key: &MarkdownCacheKeyRef<'_>) -> Option<CachedMarkdownLines> {
        let tick = self.next_tick();
        let bucket = self.entries.get_mut(&key.bucket_hash)?;
        match bucket {
            MarkdownCacheBucket::Single(entry) => {
                if entry.key.matches(key) {
                    entry.last_used = tick;
                    return Some(Arc::clone(&entry.value));
                }
                None
            }
            MarkdownCacheBucket::Multiple(list) => {
                for entry in list {
                    if entry.key.matches(key) {
                        entry.last_used = tick;
                        return Some(Arc::clone(&entry.value));
                    }
                }
                None
            }
        }
    }

    fn insert(&mut self, key_ref: &MarkdownCacheKeyRef<'_>, value: CachedMarkdownLines) {
        if self.entry_count >= MARKDOWN_CACHE_CAPACITY {
            self.evict_lru();
        }
        let tick = self.next_tick();
        match self.entries.entry(key_ref.bucket_hash) {
            std::collections::hash_map::Entry::Vacant(vacant) => {
                vacant.insert(MarkdownCacheBucket::Single(MarkdownCacheEntry {
                    key: key_ref.to_owned_key(),
                    last_used: tick,
                    value,
                }));
                self.entry_count += 1;
            }
            std::collections::hash_map::Entry::Occupied(mut occupied) => {
                let bucket = occupied.get_mut();
                match bucket {
                    MarkdownCacheBucket::Single(existing) => {
                        if existing.key.matches(key_ref) {
                            existing.last_used = tick;
                            existing.value = value;
                            return;
                        }
                        let new_entry = MarkdownCacheEntry {
                            key: key_ref.to_owned_key(),
                            last_used: tick,
                            value,
                        };
                        let old = std::mem::replace(
                            bucket,
                            MarkdownCacheBucket::Multiple(Vec::with_capacity(2)),
                        );
                        if let MarkdownCacheBucket::Single(prev) = old
                            && let MarkdownCacheBucket::Multiple(list) = bucket
                        {
                            list.push(prev);
                            list.push(new_entry);
                        }
                        self.entry_count += 1;
                    }
                    MarkdownCacheBucket::Multiple(list) => {
                        for existing in list.iter_mut() {
                            if existing.key.matches(key_ref) {
                                existing.last_used = tick;
                                existing.value = value;
                                return;
                            }
                        }
                        list.push(MarkdownCacheEntry {
                            key: key_ref.to_owned_key(),
                            last_used: tick,
                            value,
                        });
                        self.entry_count += 1;
                    }
                }
            }
        }
    }

    fn evict_lru(&mut self) {
        if self.entry_count <= MARKDOWN_CACHE_EVICT_TARGET {
            return;
        }
        let mut timestamps: Vec<u64> = Vec::with_capacity(self.entry_count);
        for bucket in self.entries.values() {
            match bucket {
                MarkdownCacheBucket::Single(entry) => timestamps.push(entry.last_used),
                MarkdownCacheBucket::Multiple(list) => {
                    for entry in list {
                        timestamps.push(entry.last_used);
                    }
                }
            }
        }
        let remove_count = self.entry_count.saturating_sub(MARKDOWN_CACHE_EVICT_TARGET);
        if remove_count == 0 || remove_count >= timestamps.len() {
            return;
        }
        let (_, threshold, _) = timestamps.select_nth_unstable(remove_count);
        let cutoff = *threshold;
        let mut remaining = 0usize;
        self.entries.retain(|_, bucket| match bucket {
            MarkdownCacheBucket::Single(entry) => {
                if entry.last_used > cutoff {
                    remaining += 1;
                    true
                } else {
                    false
                }
            }
            MarkdownCacheBucket::Multiple(list) => {
                list.retain(|entry| entry.last_used > cutoff);
                remaining += list.len();
                !list.is_empty()
            }
        });
        self.entry_count = remaining;
    }
}

thread_local! {
    static MARKDOWN_CACHE: RefCell<MarkdownLruCache> = RefCell::new(MarkdownLruCache::new());
}

#[cfg(test)]
pub(in crate::ui) fn markdown_lines(text: &str) -> Vec<Vec<Span<'static>>> {
    markdown_lines_with_style_and_width(text, conversation_body_text_style(), None)
}

#[cfg(test)]
pub(in crate::ui) fn markdown_lines_with_width(
    text: &str,
    max_width: Option<usize>,
) -> Vec<Vec<Span<'static>>> {
    markdown_lines_with_style_and_width(text, conversation_body_text_style(), max_width)
}

#[cfg(test)]
pub(in crate::ui) fn markdown_lines_with_style(
    text: &str,
    body_style: Style,
) -> Vec<Vec<Span<'static>>> {
    markdown_lines_with_style_and_width(text, body_style, None)
}

#[cfg(test)]
pub(in crate::ui) fn markdown_lines_with_style_and_width(
    text: &str,
    body_style: Style,
    max_width: Option<usize>,
) -> Vec<Vec<Span<'static>>> {
    markdown_lines_for_direction(text, body_style, max_width, TextDirection::Ltr)
        .into_iter()
        .map(|line| line.spans)
        .collect()
}

pub(in crate::ui) fn markdown_history_lines_with_width_and_direction(
    text: &str,
    max_width: Option<usize>,
    direction: TextDirection,
) -> Vec<LogicalHistoryLine> {
    markdown_history_lines_for_direction(text, conversation_body_text_style(), max_width, direction)
}

#[cfg(test)]
pub(in crate::ui) fn markdown_lines_with_width_and_direction(
    text: &str,
    max_width: Option<usize>,
    direction: TextDirection,
) -> Vec<Line<'static>> {
    markdown_lines_for_direction(text, conversation_body_text_style(), max_width, direction)
}

#[cfg(test)]
pub(in crate::ui) fn markdown_lines_for_direction(
    text: &str,
    body_style: Style,
    max_width: Option<usize>,
    direction: TextDirection,
) -> Vec<Line<'static>> {
    markdown_history_lines_for_direction(text, body_style, max_width, direction)
        .into_iter()
        .map(|entry| entry.line)
        .collect()
}

pub(in crate::ui) fn markdown_history_lines_for_direction(
    text: &str,
    body_style: Style,
    max_width: Option<usize>,
    direction: TextDirection,
) -> Vec<LogicalHistoryLine> {
    markdown_history_lines_for_direction_inner(text, body_style, max_width, direction, true)
}

/// Renders Markdown for an actively streaming assistant message: settled prefix blocks still
/// populate and hit `MARKDOWN_CACHE`, while the volatile streaming tail block bypasses cache
/// insertion so transient prefixes never pollute or evict settled entries.
pub(in crate::ui) fn markdown_history_lines_for_direction_streaming(
    text: &str,
    body_style: Style,
    max_width: Option<usize>,
    direction: TextDirection,
) -> Vec<LogicalHistoryLine> {
    markdown_history_lines_for_direction_inner(text, body_style, max_width, direction, false)
}

fn markdown_history_lines_for_direction_inner(
    text: &str,
    body_style: Style,
    max_width: Option<usize>,
    direction: TextDirection,
    cache_tail: bool,
) -> Vec<LogicalHistoryLine> {
    if text.is_empty() {
        return vec![LogicalHistoryLine::plain(Line::default())];
    }

    let max_width = max_width.map(|w| w.max(1));
    let bidi_mode = bidi::bidi_display_mode();

    // Reference links resolve across Markdown blocks, so cache the whole document.
    if contains_link_reference_definition(text) {
        return parse_or_get_cached_block(
            text, body_style, max_width, direction, bidi_mode, cache_tail,
        )
        .as_ref()
        .clone();
    }

    let blocks = split_markdown_blocks(text);
    if blocks.len() <= 1 {
        let slice = blocks.first().copied().unwrap_or(text);
        return parse_or_get_cached_block(
            slice, body_style, max_width, direction, bidi_mode, cache_tail,
        )
        .as_ref()
        .clone();
    }

    let last_idx = blocks.len() - 1;
    let mut out = Vec::new();
    for (idx, block) in blocks.into_iter().enumerate() {
        let allow_insert = cache_tail || idx < last_idx;
        let rendered = parse_or_get_cached_block(
            block,
            body_style,
            max_width,
            direction,
            bidi_mode,
            allow_insert,
        );
        // An empty single-line sentinel from a whitespace-only block shouldn't add spurious rows.
        if rendered.len() == 1 && rendered[0].line.spans.is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push(LogicalHistoryLine::plain(Line::default()));
        }
        out.extend(rendered.iter().cloned());
    }
    if out.is_empty() {
        vec![LogicalHistoryLine::plain(Line::default())]
    } else {
        out
    }
}

fn parse_or_get_cached_block(
    text: &str,
    body_style: Style,
    max_width: Option<usize>,
    direction: TextDirection,
    bidi_mode: bidi::BidiDisplayMode,
    allow_insert: bool,
) -> CachedMarkdownLines {
    let key_ref = MarkdownCacheKeyRef::new(text, body_style, max_width, direction, bidi_mode);
    MARKDOWN_CACHE.with(|cache| {
        let mut cache = cache.borrow_mut();
        if let Some(hit) = cache.get(&key_ref) {
            return hit;
        }

        let parsed = Arc::new(parse_markdown_uncached_with_dir(
            text, body_style, max_width, direction, bidi_mode,
        ));
        #[cfg(test)]
        {
            cache.parse_count += 1;
        }
        if allow_insert {
            cache.insert(&key_ref, Arc::clone(&parsed));
        }
        parsed
    })
}

#[cfg(test)]
fn parse_markdown_uncached(
    text: &str,
    body_style: Style,
    max_width: Option<usize>,
) -> Vec<Vec<Span<'static>>> {
    parse_markdown_uncached_with_dir(
        text,
        body_style,
        max_width,
        TextDirection::Ltr,
        bidi::bidi_display_mode(),
    )
    .into_iter()
    .map(|entry| entry.line.spans)
    .collect()
}

fn parse_markdown_uncached_with_dir(
    text: &str,
    body_style: Style,
    max_width: Option<usize>,
    direction: TextDirection,
    bidi_mode: bidi::BidiDisplayMode,
) -> Vec<LogicalHistoryLine> {
    let arena = Arena::new();
    let root = parse_document(&arena, text, &markdown_options());

    let mut builder = MdBuilder::new(direction, bidi_mode);
    render_markdown_node(root, &mut builder, body_style, 0, false, max_width);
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
    max_width: Option<usize>,
) {
    match &node.data.borrow().value {
        NodeValue::Document => {
            render_container_blocks(node, builder, style, list_depth, max_width);
        }
        NodeValue::BlockQuote => {
            builder.end_line();
            builder.enter_quote();
            render_container_blocks(node, builder, style, list_depth, max_width);
            builder.exit_quote();
        }
        NodeValue::Paragraph => {
            for child in node.children() {
                render_markdown_node(child, builder, style, list_depth, in_table_cell, max_width);
            }
            if !in_table_cell {
                builder.end_line();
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
                render_markdown_node(
                    child,
                    builder,
                    h_style,
                    list_depth,
                    in_table_cell,
                    max_width,
                );
            }
            if !in_table_cell {
                builder.end_line();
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
            // Fenced/indented code blocks always remain strictly LTR even in RTL UI.
            let code_style = Style::default().fg(Color::Cyan);
            for line in code.literal.lines() {
                builder.push_ltr_line_styled(format!("  {}", line), code_style);
            }
        }
        NodeValue::Strong => {
            let strong_style = style.add_modifier(Modifier::BOLD);
            for child in node.children() {
                render_markdown_node(
                    child,
                    builder,
                    strong_style,
                    list_depth,
                    in_table_cell,
                    max_width,
                );
            }
        }
        NodeValue::Emph => {
            let emph_style = style.add_modifier(Modifier::ITALIC);
            for child in node.children() {
                render_markdown_node(
                    child,
                    builder,
                    emph_style,
                    list_depth,
                    in_table_cell,
                    max_width,
                );
            }
        }
        NodeValue::Strikethrough => {
            let strike_style = style.add_modifier(Modifier::CROSSED_OUT);
            for child in node.children() {
                render_markdown_node(
                    child,
                    builder,
                    strike_style,
                    list_depth,
                    in_table_cell,
                    max_width,
                );
            }
        }
        NodeValue::SoftBreak | NodeValue::LineBreak => {
            if !in_table_cell {
                builder.end_line();
            } else {
                builder.push_span(Span::raw(" "));
            }
        }
        NodeValue::ThematicBreak => {
            builder.push_line_styled(
                "--------------------------------".to_string(),
                style.fg(Color::DarkGray),
            );
        }
        NodeValue::List(list) => {
            let mut idx = list.start;
            let mut first_item = true;
            let is_rtl = builder.direction.is_rtl();
            for item in node.children() {
                if !first_item && !list.tight {
                    builder.request_blank_line();
                }
                first_item = false;
                let indent = "  ".repeat(list_depth);
                let marker_style = Style::default()
                    .fg(Color::Yellow)
                    .add_modifier(Modifier::BOLD);
                let marker = match list.list_type {
                    ListType::Bullet => {
                        if is_rtl {
                            " -".to_string()
                        } else {
                            "- ".to_string()
                        }
                    }
                    ListType::Ordered => {
                        let m = if is_rtl {
                            format!(" .{idx}")
                        } else {
                            format!("{idx}. ")
                        };
                        idx = idx.saturating_add(1);
                        m
                    }
                };
                if is_rtl {
                    let mut trailing = vec![Span::styled(marker, marker_style)];
                    if !indent.is_empty() {
                        trailing.push(Span::raw(indent));
                    }
                    builder.push_pending_rtl_suffix(trailing);
                    render_markdown_node(item, builder, style, list_depth + 1, false, max_width);
                    builder.end_line();
                } else {
                    if !indent.is_empty() {
                        builder.push_span(Span::raw(indent));
                    }
                    builder.push_span(Span::styled(marker, marker_style));
                    render_markdown_node(item, builder, style, list_depth + 1, false, max_width);
                    builder.end_line();
                }
            }
        }
        NodeValue::Item(_) => {
            render_list_item_children(node, builder, style, list_depth, in_table_cell, max_width);
        }
        NodeValue::TaskItem(checked) => {
            let is_rtl = builder.direction.is_rtl();
            let (checkbox, checkbox_style) = if checked.is_some() {
                (
                    if is_rtl { " [x]" } else { "[x] " },
                    Style::default()
                        .fg(Color::Green)
                        .add_modifier(Modifier::BOLD),
                )
            } else {
                (
                    if is_rtl { " [ ]" } else { "[ ] " },
                    Style::default().fg(Color::DarkGray),
                )
            };
            if is_rtl {
                builder.prepend_pending_rtl_suffix(Span::styled(checkbox, checkbox_style));
                render_list_item_children(
                    node,
                    builder,
                    style,
                    list_depth,
                    in_table_cell,
                    max_width,
                );
            } else {
                builder.push_span(Span::styled(checkbox, checkbox_style));
                render_list_item_children(
                    node,
                    builder,
                    style,
                    list_depth,
                    in_table_cell,
                    max_width,
                );
            }
        }
        NodeValue::Link(link) => {
            let link_style = style
                .fg(Color::Blue)
                .add_modifier(Modifier::UNDERLINED | Modifier::BOLD);
            let label = extract_inline_plain_text(node);
            let url = link.url.trim();
            if label.is_empty() {
                if !url.is_empty() {
                    builder.push_span(Span::styled(url.to_string(), link_style));
                }
            } else {
                for child in node.children() {
                    render_markdown_node(
                        child,
                        builder,
                        link_style,
                        list_depth,
                        in_table_cell,
                        max_width,
                    );
                }
                let redundant_url = url.is_empty()
                    || label == url
                    || url.strip_prefix("mailto:") == Some(label.as_str());
                if !redundant_url {
                    builder.push_span(Span::styled(format!(" ({url})"), style.fg(Color::DarkGray)));
                }
            }
        }
        NodeValue::Table(table) => {
            render_bordered_table(node, &table.alignments, builder, style, max_width);
        }
        NodeValue::TableRow(_) | NodeValue::TableCell => {}
        _ => {
            for child in node.children() {
                render_markdown_node(child, builder, style, list_depth, in_table_cell, max_width);
            }
        }
    }
}

fn render_container_blocks<'a>(
    node: &'a AstNode<'a>,
    builder: &mut MdBuilder,
    style: Style,
    list_depth: usize,
    max_width: Option<usize>,
) {
    let mut first = true;
    for child in node.children() {
        if !first {
            builder.request_blank_line();
        }
        first = false;
        render_markdown_node(child, builder, style, list_depth, false, max_width);
        builder.end_line();
    }
}

fn render_list_item_children<'a>(
    node: &'a AstNode<'a>,
    builder: &mut MdBuilder,
    style: Style,
    list_depth: usize,
    in_table_cell: bool,
    max_width: Option<usize>,
) {
    let mut first = true;
    for child in node.children() {
        let is_nested_list = matches!(child.data.borrow().value, NodeValue::List(_));
        if !first && !is_nested_list {
            builder.request_blank_line();
            if matches!(child.data.borrow().value, NodeValue::Paragraph) && list_depth > 0 {
                if builder.direction.is_rtl() {
                    builder.push_pending_rtl_suffix(vec![Span::raw("  ".repeat(list_depth))]);
                } else {
                    builder.push_span(Span::raw("  ".repeat(list_depth)));
                }
            }
        }
        first = false;
        render_markdown_node(child, builder, style, list_depth, in_table_cell, max_width);
        builder.end_line();
    }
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

struct TableRowData {
    is_header: bool,
    cells: Vec<Vec<Span<'static>>>,
}

fn collect_table_rows<'a>(table_node: &'a AstNode<'a>, style: Style) -> Vec<TableRowData> {
    table_node
        .children()
        .filter_map(|row_node| match &row_node.data.borrow().value {
            NodeValue::TableRow(is_header) => {
                let row_style = if *is_header {
                    style.add_modifier(Modifier::BOLD)
                } else {
                    style
                };
                let cells = row_node
                    .children()
                    .map(|cell| collect_table_cell_spans(cell, row_style))
                    .collect();
                Some(TableRowData {
                    is_header: *is_header,
                    cells,
                })
            }
            _ => None,
        })
        .collect()
}

fn collect_table_cell_spans<'a>(node: &'a AstNode<'a>, style: Style) -> Vec<Span<'static>> {
    let mut raw_spans = Vec::new();
    collect_inline_styled_spans(node, style, &mut raw_spans);
    normalize_cell_spans(raw_spans)
}

fn collect_inline_styled_spans<'a>(
    node: &'a AstNode<'a>,
    style: Style,
    out: &mut Vec<(Cow<'static, str>, Style, bool)>,
) {
    match &node.data.borrow().value {
        NodeValue::Text(text) => out.push((Cow::Owned(text.to_string()), style, false)),
        NodeValue::Code(code) => {
            let literal = code.literal.replace(['\r', '\n'], " ");
            out.push((
                Cow::Owned(format!("`{literal}`")),
                style.fg(Color::Magenta),
                true,
            ));
        }
        NodeValue::Strong => {
            let strong_style = style.add_modifier(Modifier::BOLD);
            for child in node.children() {
                collect_inline_styled_spans(child, strong_style, out);
            }
        }
        NodeValue::Emph => {
            let emph_style = style.add_modifier(Modifier::ITALIC);
            for child in node.children() {
                collect_inline_styled_spans(child, emph_style, out);
            }
        }
        NodeValue::Strikethrough => {
            let strike_style = style.add_modifier(Modifier::CROSSED_OUT);
            for child in node.children() {
                collect_inline_styled_spans(child, strike_style, out);
            }
        }
        NodeValue::Link(_) => {
            let link_style = style
                .fg(Color::Blue)
                .add_modifier(Modifier::UNDERLINED | Modifier::BOLD);
            for child in node.children() {
                collect_inline_styled_spans(child, link_style, out);
            }
        }
        NodeValue::SoftBreak | NodeValue::LineBreak => {
            out.push((Cow::Borrowed(" "), style, false));
        }
        _ => {
            for child in node.children() {
                collect_inline_styled_spans(child, style, out);
            }
        }
    }
}

fn push_coalesced_str(spans: &mut Vec<Span<'static>>, text: &str, style: Style) {
    if text.is_empty() {
        return;
    }
    if let Some(last) = spans.last_mut()
        && last.style == style
    {
        last.content.to_mut().push_str(text);
        return;
    }
    spans.push(Span::styled(text.to_string(), style));
}

fn normalize_cell_spans(raw_spans: Vec<(Cow<'static, str>, Style, bool)>) -> Vec<Span<'static>> {
    let mut spans: Vec<Span<'static>> = Vec::with_capacity(raw_spans.len());
    let mut prev_space = true;
    let mut pending_space: Option<Style> = None;

    for (text, style, preserve_spaces) in raw_spans {
        if text.is_empty() {
            continue;
        }
        if preserve_spaces {
            if let Some(space_style) = pending_space.take() {
                push_coalesced_str(&mut spans, " ", space_style);
            }
            push_coalesced_str(&mut spans, text.as_ref(), style);
            prev_space = false;
            continue;
        }

        let s = text.as_ref();
        let mut run_start: Option<usize> = None;
        for (byte_idx, ch) in s.char_indices() {
            if ch.is_whitespace() {
                if let Some(start) = run_start.take() {
                    if let Some(space_style) = pending_space.take() {
                        push_coalesced_str(&mut spans, " ", space_style);
                    }
                    push_coalesced_str(&mut spans, &s[start..byte_idx], style);
                    prev_space = false;
                }
                if !prev_space {
                    pending_space = Some(style);
                    prev_space = true;
                }
            } else if run_start.is_none() {
                run_start = Some(byte_idx);
            }
        }
        if let Some(start) = run_start {
            if let Some(space_style) = pending_space.take() {
                push_coalesced_str(&mut spans, " ", space_style);
            }
            push_coalesced_str(&mut spans, &s[start..], style);
            prev_space = false;
        }
    }

    // Strip any trailing spaces (including from preserve_spaces spans).
    while let Some(last) = spans.last_mut() {
        let trimmed_len = last.content.trim_end_matches(' ').len();
        if trimmed_len == 0 {
            spans.pop();
        } else {
            if trimmed_len < last.content.len() {
                last.content.to_mut().truncate(trimmed_len);
            }
            break;
        }
    }

    spans
}

fn spans_display_width(spans: &[Span<'static>]) -> usize {
    spans
        .iter()
        .map(|span| UnicodeWidthStr::width(span.content.as_ref()))
        .sum()
}

fn compute_column_widths(rows: &[TableRowData]) -> Vec<usize> {
    let column_count = rows.iter().map(|row| row.cells.len()).max().unwrap_or(0);
    let mut widths = vec![0usize; column_count];
    for row in rows {
        for (index, cell) in row.cells.iter().enumerate() {
            widths[index] = widths[index].max(spans_display_width(cell));
        }
    }
    widths.into_iter().map(|width| width.max(1)).collect()
}

fn fit_bordered_column_widths(
    natural_widths: &[usize],
    max_width: Option<usize>,
) -> Option<Vec<usize>> {
    let column_count = natural_widths.len();
    if column_count == 0 {
        return None;
    }
    let Some(limit) = max_width else {
        return Some(natural_widths.to_vec());
    };

    // Total width of a bordered table: (C + 1) borders + 2 padding spaces per column + sum(widths)
    let chrome_width = column_count.saturating_mul(3).saturating_add(1);
    let natural_content: usize = natural_widths.iter().sum();
    if chrome_width.saturating_add(natural_content) <= limit {
        return Some(natural_widths.to_vec());
    }

    if limit <= chrome_width {
        return None;
    }
    let available_content = limit - chrome_width;
    let min_required: usize = natural_widths
        .iter()
        .map(|&w| w.clamp(1, MIN_BORDERED_TABLE_COL_WIDTH))
        .sum();
    if available_content < min_required {
        return None;
    }

    // O(C log C) water-filling equivalent to repeatedly decrementing the widest shrinkable
    // column (breaking ties by highest column index, matching Iterator::max_by_key).
    let mut sorted = natural_widths.to_vec();
    sorted.sort_unstable_by(|a, b| b.cmp(a));

    let mut excess = natural_content - available_content;
    let mut level = MIN_BORDERED_TABLE_COL_WIDTH;
    let mut rem = 0usize;

    for k in 0..column_count {
        let cur = sorted[k];
        if cur <= MIN_BORDERED_TABLE_COL_WIDTH {
            break;
        }
        let next = if k + 1 < column_count {
            sorted[k + 1].max(MIN_BORDERED_TABLE_COL_WIDTH)
        } else {
            MIN_BORDERED_TABLE_COL_WIDTH
        };
        let count = k + 1;
        let drop = (cur - next).saturating_mul(count);
        if excess <= drop {
            let full_steps = excess / count;
            rem = excess % count;
            level = cur - full_steps;
            break;
        }
        excess -= drop;
    }

    let mut widths = natural_widths.to_vec();
    let mut rem_left = rem;
    for w in widths.iter_mut().rev() {
        if *w >= level {
            if rem_left > 0 {
                *w = level - 1;
                rem_left -= 1;
            } else {
                *w = level;
            }
        }
    }
    Some(widths)
}

fn push_grapheme_run(out: &mut Vec<Span<'static>>, run: &[(&str, Style, usize)]) {
    let mut idx = 0usize;
    while idx < run.len() {
        let style = run[idx].1;
        let start = idx;
        let mut bytes = 0usize;
        while idx < run.len() && run[idx].1 == style {
            bytes += run[idx].0.len();
            idx += 1;
        }
        if bytes == 0 {
            continue;
        }
        if let Some(last) = out.last_mut()
            && last.style == style
        {
            let buf = last.content.to_mut();
            buf.reserve(bytes);
            for &(sym, _, _) in &run[start..idx] {
                buf.push_str(sym);
            }
        } else {
            let mut text = String::with_capacity(bytes);
            for &(sym, _, _) in &run[start..idx] {
                text.push_str(sym);
            }
            out.push(Span::styled(text, style));
        }
    }
}

fn spans_fit_unwrapped_clean(spans: &[Span<'static>], max_width: usize) -> bool {
    if spans.is_empty() {
        return false;
    }
    let mut total_width = 0usize;
    let mut prev_ended_space = true;
    let mut prev_style: Option<Style> = None;
    for span in spans {
        let s = span.content.as_ref();
        if s.is_empty() || prev_style == Some(span.style) {
            return false;
        }
        prev_style = Some(span.style);
        if prev_ended_space && s.starts_with(' ') {
            return false;
        }
        if s.contains("  ") {
            return false;
        }
        prev_ended_space = s.ends_with(' ');
        total_width += UnicodeWidthStr::width(s);
        if total_width > max_width {
            return false;
        }
    }
    !prev_ended_space
}

fn wrap_styled_spans(spans: &[Span<'static>], max_width: usize) -> Vec<Vec<Span<'static>>> {
    let max_width = max_width.max(1);
    if spans.is_empty() {
        return vec![Vec::new()];
    }
    if spans_fit_unwrapped_clean(spans, max_width) {
        return vec![spans.to_vec()];
    }

    let mut styled_graphemes: Vec<(&str, Style, usize)> = Vec::new();
    for span in spans {
        for sym in span.content.graphemes(true) {
            styled_graphemes.push((sym, span.style, UnicodeWidthStr::width(sym)));
        }
    }
    if styled_graphemes.is_empty() {
        return vec![Vec::new()];
    }

    let mut lines: Vec<Vec<Span<'static>>> = Vec::new();
    let mut current: Vec<Span<'static>> = Vec::new();
    let mut current_width = 0usize;

    let mut idx = 0usize;
    while idx < styled_graphemes.len() {
        let mut space_token: Option<(&str, Style, usize)> = None;
        while idx < styled_graphemes.len() && styled_graphemes[idx].0 == " " {
            if space_token.is_none() {
                space_token = Some(styled_graphemes[idx]);
            }
            idx += 1;
        }
        if idx >= styled_graphemes.len() {
            break;
        }

        let word_start = idx;
        let mut word_width = 0usize;
        while idx < styled_graphemes.len() && styled_graphemes[idx].0 != " " {
            word_width += styled_graphemes[idx].2;
            idx += 1;
        }
        let word = &styled_graphemes[word_start..idx];

        let needs_space = !current.is_empty() && space_token.is_some();
        let space_width = usize::from(needs_space);

        if current_width + space_width + word_width <= max_width {
            if let Some(space) = space_token.filter(|_| needs_space) {
                push_coalesced_str(&mut current, space.0, space.1);
                current_width += 1;
            }
            push_grapheme_run(&mut current, word);
            current_width += word_width;
            continue;
        }

        if !current.is_empty() {
            lines.push(std::mem::take(&mut current));
            current_width = 0;
        }

        if word_width <= max_width {
            push_grapheme_run(&mut current, word);
            current_width = word_width;
            continue;
        }

        // Break words wider than `max_width` on grapheme cluster boundaries so VS16/ZWJ emoji
        // and combining marks stay intact and measured widths match `spans_display_width`.
        let mut slice_start = 0usize;
        for (i, &(_, _, g_width)) in word.iter().enumerate() {
            if g_width > 0 && current_width > 0 && current_width + g_width > max_width {
                if slice_start < i {
                    push_grapheme_run(&mut current, &word[slice_start..i]);
                }
                lines.push(std::mem::take(&mut current));
                current_width = 0;
                slice_start = i;
            }
            current_width += g_width;
        }
        if slice_start < word.len() {
            push_grapheme_run(&mut current, &word[slice_start..]);
        }
    }

    if !current.is_empty() || lines.is_empty() {
        lines.push(current);
    }

    lines
}

fn table_border_style() -> Style {
    Style::default().fg(Color::DarkGray)
}

fn space_pad_span(count: usize, style: Style) -> Span<'static> {
    if count <= STATIC_SPACE_PAD.len() {
        Span::styled(&STATIC_SPACE_PAD[..count], style)
    } else {
        Span::styled(" ".repeat(count), style)
    }
}

fn push_aligned_cell_spans(
    out: &mut Vec<Span<'static>>,
    cell_line: &[Span<'static>],
    width: usize,
    alignment: TableAlignment,
    row_style: Style,
    direction: TextDirection,
) {
    let visible_width = spans_display_width(cell_line);
    let pad_total = width.saturating_sub(visible_width);
    let (left_pad, right_pad) = match alignment {
        TableAlignment::Right => (pad_total, 0),
        TableAlignment::Center => (pad_total / 2, pad_total - (pad_total / 2)),
        TableAlignment::Left => (0, pad_total),
        TableAlignment::None => {
            if direction.is_rtl() {
                (pad_total, 0)
            } else {
                (0, pad_total)
            }
        }
    };
    if left_pad > 0 {
        out.push(space_pad_span(left_pad, row_style));
    }
    out.extend(cell_line.iter().cloned());
    if right_pad > 0 {
        out.push(space_pad_span(right_pad, row_style));
    }
}

fn build_table_subrow_spans(
    wrapped_cells: &[Vec<Vec<Span<'static>>>],
    subrow_index: usize,
    column_widths: &[usize],
    alignments: &[TableAlignment],
    row_style: Style,
    direction: TextDirection,
    bidi_mode: bidi::BidiDisplayMode,
) -> Vec<Span<'static>> {
    let border_style = table_border_style();
    let col_count = column_widths.len();
    let mut spans = Vec::with_capacity(col_count * 4 + 1);
    spans.push(Span::styled("│", border_style));
    let is_rtl = direction.is_rtl();
    for pos in 0..col_count {
        let index = if is_rtl { col_count - 1 - pos } else { pos };
        let width = column_widths[index];
        let cell_line = wrapped_cells
            .get(index)
            .and_then(|lines| lines.get(subrow_index))
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let reordered_cell: Vec<Span<'static>>;
        let display_cell: &[Span<'static>] =
            if bidi_mode == bidi::BidiDisplayMode::Visual && !cell_line.is_empty() {
                let cell_plain: String = cell_line.iter().map(|s| s.content.as_ref()).collect();
                let cell_dir = bidi::detect_paragraph_direction(&cell_plain, direction);
                reordered_cell =
                    bidi::reorder_spans_for_display(cell_line.to_vec(), cell_dir, bidi_mode);
                &reordered_cell
            } else {
                cell_line
            };
        let alignment = alignments
            .get(index)
            .copied()
            .unwrap_or(TableAlignment::None);
        spans.push(Span::raw(" "));
        push_aligned_cell_spans(
            &mut spans,
            display_cell,
            width,
            alignment,
            row_style,
            direction,
        );
        spans.push(Span::raw(" "));
        spans.push(Span::styled("│", border_style));
    }
    spans
}

fn horizontal_border(left: char, middle: char, right: char, column_widths: &[usize]) -> String {
    let total_chars: usize =
        column_widths.iter().map(|w| w + 2).sum::<usize>() + column_widths.len().saturating_add(1);
    let mut line = String::with_capacity(total_chars * 3);
    line.push(left);
    for (index, &width) in column_widths.iter().enumerate() {
        for _ in 0..(width + 2) {
            line.push('─');
        }
        if index + 1 < column_widths.len() {
            line.push(middle);
        }
    }
    line.push(right);
    line
}

fn render_stacked_table(
    rows: &[TableRowData],
    column_count: usize,
    max_width: usize,
    builder: &mut MdBuilder,
    style: Style,
) {
    let border_style = table_border_style();
    let max_width = max_width.max(1);
    let header_cells = rows
        .first()
        .filter(|row| row.is_header)
        .map(|row| row.cells.as_slice());
    let body_rows = if header_cells.is_some() {
        &rows[1..]
    } else {
        rows
    };

    builder.end_line();

    if body_rows.is_empty() {
        if let Some(headers) = header_cells {
            for cell in headers {
                for line in wrap_styled_spans(cell, max_width) {
                    builder.push_line_spans(line);
                }
            }
        }
        builder.end_line();
        return;
    }

    let separator = "─".repeat(max_width.min(20));
    for (card_index, row) in body_rows.iter().enumerate() {
        if card_index > 0 {
            builder.push_line_styled(separator.clone(), border_style);
        }
        for col in 0..column_count {
            let mut combined: Vec<Span<'static>> = Vec::new();
            if let Some(headers) = header_cells
                && let Some(header) = headers.get(col)
                && !header.is_empty()
            {
                combined.extend(header.iter().cloned());
                combined.push(Span::styled(": ", style.add_modifier(Modifier::BOLD)));
            }
            if let Some(cell) = row.cells.get(col) {
                combined.extend(cell.iter().cloned());
            }
            if combined.is_empty() {
                continue;
            }
            for line in wrap_styled_spans(&combined, max_width) {
                builder.push_line_spans(line);
            }
        }
    }

    builder.end_line();
}

fn render_bordered_table<'a>(
    table_node: &'a AstNode<'a>,
    alignments: &[TableAlignment],
    builder: &mut MdBuilder,
    style: Style,
    max_width: Option<usize>,
) {
    let rows = collect_table_rows(table_node, style);
    if rows.is_empty() {
        return;
    }

    let natural_widths = compute_column_widths(&rows);
    if natural_widths.is_empty() {
        return;
    }

    let Some(column_widths) = fit_bordered_column_widths(&natural_widths, max_width) else {
        render_stacked_table(
            &rows,
            natural_widths.len(),
            max_width.unwrap_or(1),
            builder,
            style,
        );
        return;
    };

    let wrapped_rows: Vec<Vec<Vec<Vec<Span<'static>>>>> = rows
        .iter()
        .map(|row| {
            column_widths
                .iter()
                .enumerate()
                .map(|(col_idx, &width)| {
                    row.cells
                        .get(col_idx)
                        .map(|cell| wrap_styled_spans(cell, width))
                        .unwrap_or_else(|| vec![Vec::new()])
                })
                .collect()
        })
        .collect();
    let any_body_row_wrapped = wrapped_rows
        .iter()
        .skip(1)
        .any(|cells| cells.iter().any(|lines| lines.len() > 1));

    let border_style = table_border_style();
    let direction = builder.direction;
    let bidi_mode = builder.bidi_mode;
    let visual_column_widths: Vec<usize> = if direction.is_rtl() {
        column_widths.iter().copied().rev().collect()
    } else {
        column_widths.clone()
    };

    builder.end_line();
    builder.push_preordered_line_styled(
        horizontal_border('┌', '┬', '┐', &visual_column_widths),
        border_style,
    );

    let mid_border = if rows.len() > 1 {
        Some(horizontal_border('├', '┼', '┤', &visual_column_widths))
    } else {
        None
    };

    for (row_index, (row, wrapped_cells)) in rows.iter().zip(wrapped_rows.iter()).enumerate() {
        let row_style = if row.is_header || row_index == 0 {
            style.add_modifier(Modifier::BOLD)
        } else {
            style
        };
        let row_height = wrapped_cells.iter().map(Vec::len).max().unwrap_or(1);
        for subrow_index in 0..row_height {
            builder.push_preordered_line_spans(build_table_subrow_spans(
                wrapped_cells,
                subrow_index,
                &column_widths,
                alignments,
                row_style,
                direction,
                bidi_mode,
            ));
        }
        let is_last_row = row_index + 1 >= rows.len();
        if !is_last_row
            && (row_index == 0 || any_body_row_wrapped)
            && let Some(ref border) = mid_border
        {
            builder.push_preordered_line_styled(border.clone(), border_style);
        }
    }

    builder.push_preordered_line_styled(
        horizontal_border('└', '┴', '┘', &visual_column_widths),
        border_style,
    );
}

fn quote_prefix_spans(depth: usize) -> Vec<Span<'static>> {
    let gutter_style = Style::default().fg(Color::DarkGray);
    (0..depth)
        .map(|_| Span::styled("│ ", gutter_style))
        .collect()
}

fn quote_suffix_spans(depth: usize) -> Vec<Span<'static>> {
    let gutter_style = Style::default().fg(Color::DarkGray);
    (0..depth)
        .map(|_| Span::styled(" │", gutter_style))
        .collect()
}

fn blank_line_spans(depth: usize, direction: TextDirection) -> Vec<Span<'static>> {
    if depth == 0 {
        return Vec::new();
    }
    let gutter_style = Style::default().fg(Color::DarkGray);
    let mut spans = Vec::with_capacity(depth);
    if direction.is_rtl() {
        spans.push(Span::styled("│", gutter_style));
        for _ in 0..(depth - 1) {
            spans.push(Span::styled(" │", gutter_style));
        }
    } else {
        for _ in 0..(depth - 1) {
            spans.push(Span::styled("│ ", gutter_style));
        }
        spans.push(Span::styled("│", gutter_style));
    }
    spans
}

fn spans_grapheme_count(spans: &[Span<'_>]) -> usize {
    spans
        .iter()
        .map(|s| s.content.graphemes(true).count())
        .sum()
}

struct MdBuilder {
    direction: TextDirection,
    bidi_mode: bidi::BidiDisplayMode,
    lines: Vec<LogicalHistoryLine>,
    current_line: Vec<Span<'static>>,
    pending_rtl_suffix: Vec<Span<'static>>,
    quote_depth: usize,
    pending_blank_depth: Option<usize>,
}

impl MdBuilder {
    fn new(direction: TextDirection, bidi_mode: bidi::BidiDisplayMode) -> Self {
        Self {
            direction,
            bidi_mode,
            lines: Vec::new(),
            current_line: Vec::new(),
            pending_rtl_suffix: Vec::new(),
            quote_depth: 0,
            pending_blank_depth: None,
        }
    }

    fn line_with_dir(&self, spans: Vec<Span<'static>>, dir: TextDirection) -> Line<'static> {
        let mut line = Line::from(spans);
        if dir.is_rtl() {
            line = line.alignment(Alignment::Right);
        } else if self.direction.is_rtl() {
            line = line.alignment(Alignment::Left);
        }
        line
    }

    fn push_pending_rtl_suffix(&mut self, spans: Vec<Span<'static>>) {
        if !self.pending_rtl_suffix.is_empty() {
            self.end_line();
        }
        self.pending_rtl_suffix = spans;
    }

    fn prepend_pending_rtl_suffix(&mut self, span: Span<'static>) {
        self.pending_rtl_suffix.insert(0, span);
    }

    fn enter_quote(&mut self) {
        self.quote_depth = self.quote_depth.saturating_add(1);
    }

    fn exit_quote(&mut self) {
        self.quote_depth = self.quote_depth.saturating_sub(1);
    }

    fn flush_pending_blank(&mut self) {
        if let Some(depth) = self.pending_blank_depth.take()
            && !self.lines.is_empty()
        {
            let spans = blank_line_spans(depth, self.direction);
            let chrome = if self.direction.is_rtl() {
                spans_grapheme_count(&spans)
            } else {
                0
            };
            let line = self.line_with_dir(spans, self.direction);
            let entry = if chrome > 0 {
                LogicalHistoryLine::with_rtl_chrome(line, chrome)
            } else {
                LogicalHistoryLine::plain(line)
            };
            self.lines.push(entry);
        }
    }

    fn push_span(&mut self, span: Span<'static>) {
        if self.current_line.is_empty() {
            self.flush_pending_blank();
            if self.quote_depth > 0 && self.direction.is_ltr() {
                self.current_line
                    .extend(quote_prefix_spans(self.quote_depth));
            }
        }
        self.current_line.push(span);
    }

    fn push_line_styled(&mut self, text: String, style: Style) {
        self.push_line_spans(vec![Span::styled(text, style)]);
    }

    fn push_preordered_line_styled(&mut self, text: String, style: Style) {
        self.push_preordered_line_spans(vec![Span::styled(text, style)]);
    }

    fn push_ltr_line_styled(&mut self, text: String, style: Style) {
        self.end_line();
        self.flush_pending_blank();
        let mut line = if self.quote_depth > 0 {
            quote_prefix_spans(self.quote_depth)
        } else {
            Vec::new()
        };
        line.push(Span::styled(text, style));
        let rendered = self.line_with_dir(line, TextDirection::Ltr);
        self.lines.push(LogicalHistoryLine::plain(rendered));
    }

    fn push_line_spans(&mut self, spans: Vec<Span<'static>>) {
        self.end_line();
        self.flush_pending_blank();
        let mut line = if self.direction.is_ltr() {
            quote_prefix_spans(self.quote_depth)
        } else {
            Vec::new()
        };
        line.extend(spans);
        let mut chrome = 0usize;
        if self.direction.is_rtl() && self.quote_depth > 0 {
            let quote_spans = quote_suffix_spans(self.quote_depth);
            chrome = spans_grapheme_count(&quote_spans);
            line.extend(quote_spans);
        }
        let rendered = self.line_with_dir(line, self.direction);
        let entry = if chrome > 0 {
            LogicalHistoryLine::with_rtl_chrome(rendered, chrome)
        } else {
            LogicalHistoryLine::plain(rendered)
        };
        self.lines.push(entry);
    }

    fn push_preordered_line_spans(&mut self, spans: Vec<Span<'static>>) {
        self.end_line();
        self.flush_pending_blank();
        let mut line = if self.direction.is_ltr() {
            quote_prefix_spans(self.quote_depth)
        } else {
            Vec::new()
        };
        line.extend(spans);
        if self.direction.is_rtl() && self.quote_depth > 0 {
            line.extend(quote_suffix_spans(self.quote_depth));
        }
        let rendered = self.line_with_dir(line, self.direction);
        self.lines.push(LogicalHistoryLine::preordered(rendered));
    }

    fn end_line(&mut self) {
        if !self.current_line.is_empty() {
            let mut line = std::mem::take(&mut self.current_line);
            let mut chrome = 0usize;
            if self.direction.is_rtl() {
                if !self.pending_rtl_suffix.is_empty() {
                    let suffix = std::mem::take(&mut self.pending_rtl_suffix);
                    chrome = chrome.saturating_add(spans_grapheme_count(&suffix));
                    line.extend(suffix);
                }
                if self.quote_depth > 0 {
                    let quote_spans = quote_suffix_spans(self.quote_depth);
                    chrome = chrome.saturating_add(spans_grapheme_count(&quote_spans));
                    line.extend(quote_spans);
                }
            }
            let rendered = self.line_with_dir(line, self.direction);
            let entry = if chrome > 0 {
                LogicalHistoryLine::with_rtl_chrome(rendered, chrome)
            } else {
                LogicalHistoryLine::plain(rendered)
            };
            self.lines.push(entry);
        } else if self.direction.is_rtl() && !self.pending_rtl_suffix.is_empty() {
            self.flush_pending_blank();
            let mut line = std::mem::take(&mut self.pending_rtl_suffix);
            let mut chrome = spans_grapheme_count(&line);
            if self.quote_depth > 0 {
                let quote_spans = quote_suffix_spans(self.quote_depth);
                chrome = chrome.saturating_add(spans_grapheme_count(&quote_spans));
                line.extend(quote_spans);
            }
            let rendered = self.line_with_dir(line, self.direction);
            self.lines
                .push(LogicalHistoryLine::with_rtl_chrome(rendered, chrome));
        } else {
            self.pending_rtl_suffix.clear();
        }
    }

    fn request_blank_line(&mut self) {
        self.end_line();
        if !self.lines.is_empty() {
            self.pending_blank_depth = Some(
                self.pending_blank_depth
                    .map_or(self.quote_depth, |existing| existing.min(self.quote_depth)),
            );
        }
    }

    fn into_lines(mut self) -> Vec<LogicalHistoryLine> {
        self.end_line();
        if self.lines.is_empty() {
            vec![LogicalHistoryLine::plain(
                self.line_with_dir(Vec::new(), self.direction),
            )]
        } else {
            self.lines
        }
    }
}

#[cfg(test)]
mod markdown_table_tests {
    use super::{
        MARKDOWN_CACHE, MARKDOWN_CACHE_CAPACITY, conversation_body_text_style, markdown_lines,
        markdown_lines_with_style, markdown_lines_with_style_and_width, markdown_lines_with_width,
        parse_markdown_uncached, split_markdown_blocks,
    };
    use unicode_width::UnicodeWidthStr;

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
    fn reference_links_match_whole_document_parse() {
        let doc = "See [docs][ref-1] for details.\n\n[ref-1]: https://example.com/docs";
        let style = conversation_body_text_style();
        assert_eq!(
            markdown_lines_with_style(doc, style),
            parse_markdown_uncached(doc, style, None)
        );
    }

    #[test]
    fn streaming_tail_reuses_settled_blocks_without_reparsing() {
        MARKDOWN_CACHE.with(|c| {
            c.borrow_mut().clear();
        });

        let style = conversation_body_text_style();
        let settled = "# Heading\n\nFirst settled paragraph.\n\n```rust\nlet x = 1;\n```\n\n";
        let first = format!("{settled}Streaming token 1");
        let _ = markdown_lines_with_style(&first, style);
        let after_first = MARKDOWN_CACHE.with(|c| c.borrow().parse_count);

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
            c.borrow_mut().clear();
        });
        let style = conversation_body_text_style();
        let hot = "hot paragraph reused often";
        let _ = markdown_lines_with_style(hot, style);

        for i in 0..(MARKDOWN_CACHE_CAPACITY + 10) {
            if i % 100 == 0 {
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
        let len = MARKDOWN_CACHE.with(|c| c.borrow().len());
        assert!(len <= MARKDOWN_CACHE_CAPACITY);
    }

    #[test]
    fn split_markdown_blocks_keeps_blank_lines_inside_fences() {
        let doc = "Intro\n\n```\nline 1\n\nline 2\n```\n\nOutro";
        let blocks = split_markdown_blocks(doc);
        assert_eq!(blocks.len(), 3);
        assert!(blocks[1].contains("line 1\n\nline 2"));
    }

    fn plain_lines(lines: &[Vec<ratatui::text::Span<'static>>]) -> Vec<String> {
        lines
            .iter()
            .map(|line| {
                line.iter()
                    .map(|span| span.content.as_ref())
                    .collect::<String>()
            })
            .collect()
    }

    #[test]
    fn link_renders_visible_url_unless_redundant() {
        let rendered = plain_lines(&markdown_lines(
            "Read [Spirit docs](https://example.com/docs), visit https://example.com, email user@example.com, or [empty](https://example.com/empty) and [](https://example.com/bare).",
        ));
        assert_eq!(
            rendered,
            vec![
                "Read Spirit docs (https://example.com/docs), visit https://example.com, email user@example.com, or empty (https://example.com/empty) and https://example.com/bare."
            ]
        );
    }

    #[test]
    fn bordered_table_wraps_columns_to_fit_viewport_width_without_overflow() {
        let doc = "| Command | Description |\n| --- | --- |\n| `cargo test` | Runs the full unit and integration test suite across packages |\n| `cargo fmt` | Formats Rust source files |";
        let max_width = 40;
        let lines = markdown_lines_with_width(doc, Some(max_width));
        let rendered = plain_lines(&lines);

        let table_lines: Vec<&String> = rendered.iter().filter(|l| !l.is_empty()).collect();
        assert!(
            table_lines
                .first()
                .is_some_and(|l| l.starts_with('┌') && l.ends_with('┐')),
            "expected intact top border: {table_lines:#?}"
        );
        assert!(
            table_lines
                .last()
                .is_some_and(|l| l.starts_with('└') && l.ends_with('┘')),
            "expected intact bottom border: {table_lines:#?}"
        );
        for line in &table_lines {
            let width = UnicodeWidthStr::width(line.as_str());
            assert!(
                width <= max_width,
                "table row width {width} exceeded max_width {max_width}: {line:?}"
            );
        }
        let widths: Vec<usize> = table_lines
            .iter()
            .map(|l| UnicodeWidthStr::width(l.as_str()))
            .collect();
        assert!(
            widths.iter().all(|&w| w == widths[0]),
            "all bordered rows must share identical display width: {widths:?}\n{table_lines:#?}"
        );
    }

    #[test]
    fn ordered_lists_honor_non_one_start_offset() {
        assert_eq!(
            plain_lines(&markdown_lines("0. Zero item\n1. One item")),
            vec!["0. Zero item", "1. One item"]
        );
        assert_eq!(
            plain_lines(&markdown_lines("5. Fifth item\n\n6. Sixth item")),
            vec!["5. Fifth item", "", "6. Sixth item"]
        );
    }

    #[test]
    fn rich_document_block_cache_matches_whole_document_parse() {
        let doc = "# Overview\n\n\
See [guide](https://example.com/guide) and https://example.com.\n\n\
> Quote line 1\n>\n> > Deep quote\n\n\
- [x] Done\n\
- [ ] Todo\n\n\
4. Fourth\n\
5. Fifth\n\n\
- Loose A\n\n\
- Loose B\n\n\
```txt\nalpha\n\nbeta\n```";
        let style = conversation_body_text_style();
        assert_eq!(
            markdown_lines_with_style(doc, style),
            parse_markdown_uncached(doc, style, None)
        );
    }

    #[test]
    fn bordered_table_falls_back_to_stacked_cards_when_viewport_is_too_narrow() {
        let doc = "| Name | Role | Status | Notes |\n| --- | --- | --- | --- |\n| **Alpha** | `worker` | Ready | Handles requests |\n| ~~Beta~~ | `backup` | Idle | Standby node |";
        let max_width = 22;
        let lines = markdown_lines_with_width(doc, Some(max_width));
        let rendered = plain_lines(&lines);

        assert!(
            rendered
                .iter()
                .all(|l| !l.contains('┌') && !l.contains('│')),
            "narrow 4-col table should fall back to stacked cards: {rendered:#?}"
        );
        for line in &rendered {
            let width = UnicodeWidthStr::width(line.as_str());
            assert!(
                width <= max_width,
                "stacked card line width {width} exceeded {max_width}: {line:?}"
            );
        }
        assert!(rendered.iter().any(|l| l.contains("Name: Alpha")));
        assert!(rendered.iter().any(|l| l.contains("Role: `worker`")));
        assert!(rendered.iter().any(|l| l.contains("Name: Beta")));
    }

    #[test]
    fn wrapped_cjk_table_cells_keep_borders_aligned() {
        let doc = "| 项目 | 说明 |\n| --- | --- |\n| 终端 | 支持中文宽度换行与边框对齐测试 |";
        let max_width = 28;
        let lines = markdown_lines_with_width(doc, Some(max_width));
        let rendered: Vec<String> = plain_lines(&lines)
            .into_iter()
            .filter(|l| !l.is_empty())
            .collect();
        let expected_width = UnicodeWidthStr::width(rendered[0].as_str());
        assert!(expected_width <= max_width);
        for line in &rendered {
            assert_eq!(
                UnicodeWidthStr::width(line.as_str()),
                expected_width,
                "CJK table row misaligned: {rendered:#?}"
            );
        }
    }

    #[test]
    fn markdown_cache_keys_distinguish_wrap_widths() {
        let doc = "| Col A | Col B |\n| --- | --- |\n| value | a very long description that wraps at narrow widths |";
        let style = conversation_body_text_style();
        let wide = plain_lines(&markdown_lines_with_style_and_width(doc, style, Some(80)));
        let narrow = plain_lines(&markdown_lines_with_style_and_width(doc, style, Some(30)));
        let wide_max = wide
            .iter()
            .map(|l| UnicodeWidthStr::width(l.as_str()))
            .max()
            .unwrap_or(0);
        let narrow_max = narrow
            .iter()
            .map(|l| UnicodeWidthStr::width(l.as_str()))
            .max()
            .unwrap_or(0);
        assert!(wide_max > 30);
        assert!(narrow_max <= 30);
    }

    #[test]
    fn wrapped_vs16_and_zwj_emoji_table_cells_stay_aligned_and_intact() {
        let warn = "\u{26A0}\u{FE0F}";
        let family = "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}";
        let doc = format!(
            "| Icon | Note |\n| --- | --- |\n| {warn}{warn}{warn} | {family}{family}{family} family alert {warn} |"
        );
        let max_width = 24;
        let lines = markdown_lines_with_width(&doc, Some(max_width));
        let rendered: Vec<String> = plain_lines(&lines)
            .into_iter()
            .filter(|l| !l.is_empty())
            .collect();
        let expected_width = UnicodeWidthStr::width(rendered[0].as_str());
        assert!(
            expected_width <= max_width,
            "table width {expected_width} exceeded {max_width}: {rendered:#?}"
        );
        for line in &rendered {
            assert_eq!(
                UnicodeWidthStr::width(line.as_str()),
                expected_width,
                "emoji table row misaligned: {rendered:#?}"
            );
        }
        let joined = rendered.join("\n");
        assert_eq!(
            joined.matches(family).count(),
            3,
            "ZWJ emoji must not be split mid-grapheme: {rendered:#?}"
        );
        assert_eq!(
            joined.matches(warn).count(),
            4,
            "VS16 emoji must stay intact: {rendered:#?}"
        );
    }

    #[test]
    fn rtl_markdown_mirrors_chrome_reverses_tables_keeps_code_ltr_and_separates_cache() {
        use crate::locale::TextDirection;
        use ratatui::layout::Alignment;

        let doc = "# عنوان\n\n\
فقرة نصية.\n\n\
> اقتباس\n\n\
- عنصر قائمة\n\
- [x] مهمة منجزة\n\n\
```rust\nlet x = 1;\n```\n\n\
| أول | ثاني |\n\
| --- | --- |\n\
| أ | ب |";

        let rtl_lines =
            super::markdown_lines_with_width_and_direction(doc, Some(50), TextDirection::Rtl);
        let plain = |line: &ratatui::text::Line<'_>| -> String {
            line.spans.iter().map(|s| s.content.as_ref()).collect()
        };

        let heading = rtl_lines
            .iter()
            .find(|l| plain(l).contains("عنوان"))
            .expect("heading line");
        assert_eq!(heading.alignment, Some(Alignment::Right));

        let prose = rtl_lines
            .iter()
            .find(|l| plain(l).contains("فقرة"))
            .expect("prose line");
        assert_eq!(prose.alignment, Some(Alignment::Right));

        let quote = rtl_lines
            .iter()
            .find(|l| plain(l).contains("اقتباس"))
            .expect("blockquote line");
        assert_eq!(quote.alignment, Some(Alignment::Right));
        assert!(
            plain(quote).trim_end().ends_with('│'),
            "RTL blockquote should place vertical bar on trailing right edge: {:?}",
            plain(quote)
        );

        let bullet = rtl_lines
            .iter()
            .find(|l| plain(l).contains("عنصر قائمة"))
            .expect("bullet line");
        assert_eq!(bullet.alignment, Some(Alignment::Right));
        assert!(
            plain(bullet).ends_with(" -"),
            "RTL bullet should be trailing: {:?}",
            plain(bullet)
        );

        let task = rtl_lines
            .iter()
            .find(|l| plain(l).contains("مهمة منجزة"))
            .expect("task line");
        assert_eq!(task.alignment, Some(Alignment::Right));
        assert!(
            plain(task).ends_with(" [x] -"),
            "RTL task checkbox should be trailing: {:?}",
            plain(task)
        );

        let code_line = rtl_lines
            .iter()
            .find(|l| plain(l).contains("let x = 1;"))
            .expect("code block line");
        assert_eq!(
            code_line.alignment,
            Some(Alignment::Left),
            "code block must stay strictly LTR inside RTL markdown"
        );

        let header_row = rtl_lines
            .iter()
            .find(|l| {
                let s = plain(l);
                s.contains("أول") && s.contains("ثاني")
            })
            .expect("RTL table header row");
        assert_eq!(header_row.alignment, Some(Alignment::Right));
        let header_plain = plain(header_row);
        let pos_col1 = header_plain.find("ثاني").expect("col 1");
        let pos_col0 = header_plain.find("أول").expect("col 0");
        assert!(
            pos_col1 < pos_col0,
            "RTL table should reverse columns (col 1 left of col 0): {header_plain:?}"
        );

        let ltr_lines =
            super::markdown_lines_with_width_and_direction(doc, Some(50), TextDirection::Ltr);
        let ltr_header = ltr_lines
            .iter()
            .find(|l| {
                let s = plain(l);
                s.contains("أول") && s.contains("ثاني")
            })
            .expect("LTR table header row");
        let ltr_header_plain = plain(ltr_header);
        assert!(
            ltr_header_plain.find("أول").unwrap() < ltr_header_plain.find("ثاني").unwrap(),
            "LTR table must keep original column order (cache must not bleed RTL): {ltr_header_plain:?}"
        );
    }

    #[test]
    fn rtl_markdown_list_items_preserve_markers_before_block_children() {
        use crate::locale::TextDirection;
        use ratatui::layout::Alignment;

        let doc = "- ```rust\n  let x = 1;\n  ```\n\n\
1. > اقتباس\n\n\
- [x]\n  | أ | ب |\n  | - | - |\n  | 1 | 2 |";

        let rtl_lines =
            super::markdown_lines_with_width_and_direction(doc, Some(40), TextDirection::Rtl);
        let plain: Vec<(Option<Alignment>, String)> = rtl_lines
            .iter()
            .map(|l| {
                (
                    l.alignment,
                    l.spans.iter().map(|s| s.content.as_ref()).collect(),
                )
            })
            .collect();

        assert!(
            plain
                .iter()
                .any(|(align, s)| *align == Some(Alignment::Right) && s == " -"),
            "RTL list item starting with code block must flush bullet marker: {plain:?}"
        );
        assert!(
            plain
                .iter()
                .any(|(align, s)| *align == Some(Alignment::Right) && s == " .1"),
            "RTL ordered item starting with blockquote must flush numeric marker: {plain:?}"
        );
        assert!(
            plain
                .iter()
                .any(|(align, s)| *align == Some(Alignment::Right) && s == " [x] -"),
            "RTL task item starting with table must flush checkbox + bullet marker: {plain:?}"
        );
    }

    #[test]
    fn water_filling_column_widths_matches_step_by_one_oracle() {
        fn oracle(natural_widths: &[usize], max_width: Option<usize>) -> Option<Vec<usize>> {
            let column_count = natural_widths.len();
            if column_count == 0 {
                return None;
            }
            let Some(limit) = max_width else {
                return Some(natural_widths.to_vec());
            };
            let chrome_width = column_count.saturating_mul(3).saturating_add(1);
            let natural_content: usize = natural_widths.iter().sum();
            if chrome_width.saturating_add(natural_content) <= limit {
                return Some(natural_widths.to_vec());
            }
            if limit <= chrome_width {
                return None;
            }
            let available_content = limit - chrome_width;
            let floors: Vec<usize> = natural_widths
                .iter()
                .map(|&w| w.clamp(1, super::MIN_BORDERED_TABLE_COL_WIDTH))
                .collect();
            let min_required: usize = floors.iter().sum();
            if available_content < min_required {
                return None;
            }
            let mut widths = natural_widths.to_vec();
            let mut total = natural_content;
            while total > available_content {
                let Some((idx, _)) = widths
                    .iter()
                    .enumerate()
                    .filter(|(i, w)| **w > floors[*i])
                    .max_by_key(|(_, w)| **w)
                else {
                    break;
                };
                widths[idx] -= 1;
                total -= 1;
            }
            Some(widths)
        }

        let cases: &[&[usize]] = &[
            &[10, 10, 10],
            &[10, 8, 10],
            &[10, 2, 10],
            &[1, 3, 4, 5, 25, 100],
            &[50, 50, 12, 4, 2, 50],
            &[300, 15, 2, 80, 80, 1],
            &[4, 4, 4, 4],
            &[20],
        ];
        for &widths in cases {
            let max_total = widths.iter().sum::<usize>() + widths.len() * 3 + 5;
            for limit in 0..=max_total {
                assert_eq!(
                    super::fit_bordered_column_widths(widths, Some(limit)),
                    oracle(widths, Some(limit)),
                    "mismatch for widths={widths:?} limit={limit}"
                );
            }
        }
        // Extreme excess case that would be very slow under step-by-1 shrinking.
        let extreme = [20_000usize, 15_000, 3, 12_000, 8_000, 4];
        let fitted = super::fit_bordered_column_widths(&extreme, Some(100)).expect("fits");
        assert_eq!(fitted.iter().sum::<usize>() + extreme.len() * 3 + 1, 100);
        assert_eq!(fitted[2], 3);
        assert_eq!(fitted[5], 4);
    }

    #[test]
    fn streaming_tail_bypass_prevents_markdown_cache_pollution() {
        use crate::locale::TextDirection;

        MARKDOWN_CACHE.with(|c| {
            c.borrow_mut().clear();
        });
        let style = conversation_body_text_style();
        let settled_other = "Previously settled message that must remain cached.";
        let _ = super::markdown_history_lines_for_direction(
            settled_other,
            style,
            Some(80),
            TextDirection::Ltr,
        );
        let settled_prefix = "# Streaming Doc\n\nSettled paragraph one.\n\n";

        for i in 0..(MARKDOWN_CACHE_CAPACITY + 200) {
            let doc = format!("{settled_prefix}Volatile streaming tail prefix {i}");
            let lines = super::markdown_history_lines_for_direction_streaming(
                &doc,
                style,
                Some(80),
                TextDirection::Ltr,
            );
            assert!(!lines.is_empty());
        }

        let cache_len = MARKDOWN_CACHE.with(|c| c.borrow().len());
        assert!(
            cache_len <= 4,
            "streaming tail prefixes must not pollute MARKDOWN_CACHE, got len={cache_len}"
        );

        let before = MARKDOWN_CACHE.with(|c| c.borrow().parse_count);
        let _ = super::markdown_history_lines_for_direction(
            settled_other,
            style,
            Some(80),
            TextDirection::Ltr,
        );
        let after = MARKDOWN_CACHE.with(|c| c.borrow().parse_count);
        assert_eq!(
            before, after,
            "settled entry must still be a zero-parse cache hit after heavy streaming"
        );
    }
}
