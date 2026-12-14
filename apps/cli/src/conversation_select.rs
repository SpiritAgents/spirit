//! Conversation area wrapping, selection normalization, and slicing by "display column" — using ratatui's public API (WordWrapper).

use ratatui::{
    style::{Modifier, Style},
    text::{Line, Span, StyledGrapheme},
};
use unicode_width::UnicodeWidthStr;

use crate::word_wrap::{LineComposer, WordWrapper};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CellPointer {
    pub line: usize,
    pub col: usize,
}

#[derive(Clone, Copy, Debug)]
pub struct NormRange {
    pub line_start: usize,
    pub col_start: usize,
    pub line_end: usize,
    /// The upper bound of the last column is **exclusive** (display column coordinates).
    pub col_end_excl: usize,
}

pub fn normalize_selection(a: CellPointer, b: CellPointer) -> NormRange {
    let (start, end) = if (a.line, a.col) <= (b.line, b.col) {
        (a, b)
    } else {
        (b, a)
    };
    NormRange {
        line_start: start.line,
        col_start: start.col,
        line_end: end.line,
        col_end_excl: end.col.saturating_add(1),
    }
}

impl NormRange {
    pub fn covers_grapheme(self, row: usize, g_col: usize, g_width: usize) -> bool {
        if row < self.line_start || row > self.line_end {
            return false;
        }
        let g_end = g_col.saturating_add(g_width);
        if self.line_start == self.line_end {
            return g_col < self.col_end_excl && g_end > self.col_start;
        }
        if row == self.line_start {
            return g_end > self.col_start;
        }
        if row == self.line_end {
            return g_col < self.col_end_excl;
        }
        true
    }
}

fn push_coalesced_span(spans: &mut Vec<Span<'static>>, text: &str, style: Style) {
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

enum LinePrefix<'slice, 'text> {
    None,
    Graphemes(&'slice [StyledGrapheme<'text>]),
    Indent(&'slice HangingIndent),
}

fn push_styled_grapheme(
    spans: &mut Vec<Span<'static>>,
    plain: &mut String,
    col: &mut usize,
    row: usize,
    sel: Option<NormRange>,
    g: &StyledGrapheme<'_>,
) {
    let w = g.symbol.width();
    let rev = sel.is_some_and(|s| s.covers_grapheme(row, *col, w));
    let st = if rev {
        g.style.add_modifier(Modifier::REVERSED)
    } else {
        g.style
    };
    push_coalesced_span(spans, g.symbol, st);
    if g.symbol == "\u{00a0}" {
        plain.push(' ');
    } else {
        plain.push_str(g.symbol);
    }
    *col += w;
}

fn grapheme_line_to_owned(
    line: &[StyledGrapheme<'_>],
    prefix: LinePrefix<'_, '_>,
    row: usize,
    sel: Option<NormRange>,
) -> (Line<'static>, String) {
    let mut spans: Vec<Span<'static>> = Vec::with_capacity(8);
    let mut plain = String::with_capacity(line.len().saturating_add(8));
    let mut col = 0usize;

    match prefix {
        LinePrefix::None => {}
        LinePrefix::Graphemes(prefix_graphemes) => {
            for g in prefix_graphemes {
                push_styled_grapheme(&mut spans, &mut plain, &mut col, row, sel, g);
            }
        }
        LinePrefix::Indent(prefix) => {
            for segment in &prefix.segments {
                let rev = sel.is_some_and(|s| s.covers_grapheme(row, col, segment.width));
                let st = if rev {
                    segment.style.add_modifier(Modifier::REVERSED)
                } else {
                    segment.style
                };
                push_coalesced_span(&mut spans, &segment.text, st);
                plain.push_str(&segment.plain);
                col += segment.width;
            }
        }
    }

    for g in line {
        push_styled_grapheme(&mut spans, &mut plain, &mut col, row, sel, g);
    }

    (Line::from(spans), plain)
}

#[derive(Clone, Debug)]
struct HangingIndentSegment {
    text: String,
    plain: String,
    style: Style,
    width: usize,
}

#[derive(Clone, Debug, Default)]
struct HangingIndent {
    segments: Vec<HangingIndentSegment>,
    width: usize,
}

fn is_display_space(symbol: &str) -> bool {
    symbol == "\u{00a0}" || symbol.chars().all(char::is_whitespace)
}

fn push_indent_space(indent: &mut HangingIndent, grapheme: &StyledGrapheme<'_>) {
    let width = grapheme.symbol.width();
    if width == 0 {
        return;
    }
    let space = " ".repeat(width);
    indent.segments.push(HangingIndentSegment {
        text: space.clone(),
        plain: space,
        style: grapheme.style,
        width,
    });
    indent.width = indent.width.saturating_add(width);
}

fn push_indent_symbol(indent: &mut HangingIndent, grapheme: &StyledGrapheme<'_>) {
    let width = grapheme.symbol.width();
    let symbol = if grapheme.symbol == "\u{00a0}" {
        " ".to_string()
    } else {
        grapheme.symbol.to_string()
    };
    indent.segments.push(HangingIndentSegment {
        plain: symbol.clone(),
        text: symbol,
        style: grapheme.style,
        width,
    });
    indent.width = indent.width.saturating_add(width);
}

fn build_hanging_indent(line: &[StyledGrapheme<'_>]) -> (HangingIndent, usize) {
    let mut indent = HangingIndent::default();
    let mut consumed = 0usize;

    let mut iter = line.iter().peekable();
    while let Some(grapheme) = iter.next_if(|g| is_display_space(g.symbol)) {
        push_indent_space(&mut indent, grapheme);
        consumed += 1;
    }

    if let Some(marker) = iter.peek() {
        if matches!(marker.symbol, ">" | "❯") {
            if let Some(marker) = iter.next() {
                push_indent_space(&mut indent, marker);
                consumed += 1;
            }
            while let Some(grapheme) = iter.next_if(|g| is_display_space(g.symbol)) {
                push_indent_space(&mut indent, grapheme);
                consumed += 1;
            }
            return (indent, consumed);
        }

        while let Some(marker) = iter.peek() {
            if matches!(marker.symbol, "│" | "▌") {
                if let Some(marker) = iter.next() {
                    push_indent_symbol(&mut indent, marker);
                    consumed += 1;
                }
                while let Some(grapheme) = iter.next_if(|g| is_display_space(g.symbol)) {
                    push_indent_space(&mut indent, grapheme);
                    consumed += 1;
                }
            } else {
                break;
            }
        }
    }

    (indent, consumed)
}

/// Applies `Modifier::REVERSED` selection highlight in place only on rows covered by `sel`.
pub fn apply_selection_to_wrapped_lines(lines: &mut [Line<'static>], sel: NormRange) {
    if lines.is_empty() {
        return;
    }
    let start = sel.line_start.min(lines.len().saturating_sub(1));
    let end = sel.line_end.min(lines.len().saturating_sub(1));
    for (row, line) in lines.iter_mut().enumerate().take(end + 1).skip(start) {
        let mut spans: Vec<Span<'static>> = Vec::with_capacity(line.spans.len().saturating_add(2));
        let mut col = 0usize;
        for g in line.styled_graphemes(Style::default()) {
            let w = g.symbol.width();
            let rev = sel.covers_grapheme(row, col, w);
            let st = if rev {
                g.style.add_modifier(Modifier::REVERSED)
            } else {
                g.style
            };
            push_coalesced_span(&mut spans, g.symbol, st);
            col += w;
        }
        *line = Line::from(spans);
    }
}

/// Wraps all logical lines in a single pass, returning wrapped lines, plain rows, and the
/// starting visual row index for each logical line.
pub fn flatten_wrapped_history_with_offsets(
    logical_lines: &[Line<'static>],
    width: u16,
) -> (Vec<Line<'static>>, Vec<String>, Vec<usize>) {
    let mut out_lines = Vec::with_capacity(logical_lines.len());
    let mut plain_rows = Vec::with_capacity(logical_lines.len());
    let mut offsets = Vec::with_capacity(logical_lines.len());
    let mut row = 0usize;

    for line in logical_lines {
        offsets.push(row);
        let graphemes = line.styled_graphemes(Style::default()).collect::<Vec<_>>();
        let (indent, prefix_grapheme_count) = build_hanging_indent(&graphemes);
        let body = &graphemes[prefix_grapheme_count..];
        let min_body_width = body
            .iter()
            .map(|g| g.symbol.width())
            .max()
            .unwrap_or(0)
            .max(1);
        let use_hanging_indent =
            indent.width > 0 && indent.width.saturating_add(min_body_width) <= usize::from(width);

        if use_hanging_indent {
            let first_prefix = &graphemes[..prefix_grapheme_count];
            let content_width = width.saturating_sub(indent.width as u16).max(1);
            let mut composer =
                WordWrapper::new(std::iter::once(body.iter().cloned()), content_width, false);
            let mut visual_index = 0usize;

            while let Some(wl) = composer.next_line() {
                let prefix = if visual_index == 0 {
                    LinePrefix::Graphemes(first_prefix)
                } else {
                    LinePrefix::Indent(&indent)
                };
                let (display_line, line_plain) = grapheme_line_to_owned(wl.line, prefix, row, None);

                plain_rows.push(line_plain);
                out_lines.push(display_line);
                row += 1;
                visual_index += 1;
            }
        } else {
            let mut composer =
                WordWrapper::new(std::iter::once(graphemes.into_iter()), width, false);

            while let Some(wl) = composer.next_line() {
                let (display_line, line_plain) =
                    grapheme_line_to_owned(wl.line, LinePrefix::None, row, None);

                plain_rows.push(line_plain);
                out_lines.push(display_line);
                row += 1;
            }
        }
    }

    (out_lines, plain_rows, offsets)
}

/// Same pipeline as `Paragraph::wrap(Wrap { trim: false })`: wraps into viewport rows by width.
pub fn flatten_wrapped_history(
    logical_lines: Vec<Line<'static>>,
    width: u16,
    sel: Option<NormRange>,
) -> (Vec<Line<'static>>, Vec<String>) {
    let (mut out_lines, plain_rows, _) =
        flatten_wrapped_history_with_offsets(&logical_lines, width);
    if let Some(sel) = sel {
        apply_selection_to_wrapped_lines(&mut out_lines, sel);
    }
    (out_lines, plain_rows)
}

pub(crate) fn slice_row_by_display_cols(row: &str, start: usize, end_excl: usize) -> String {
    if start >= end_excl {
        return String::new();
    }
    let mut out = String::new();
    let mut col = 0usize;
    for g in Span::raw(row).styled_graphemes(Style::default()) {
        let w = UnicodeWidthStr::width(g.symbol);
        let c0 = col;
        let c1 = col.saturating_add(w);
        if c1 > start && c0 < end_excl {
            out.push_str(g.symbol);
        }
        col = c1;
    }
    out
}

pub fn selection_plain_text(rows: &[String], sel: NormRange) -> String {
    let mut chunks: Vec<String> = Vec::new();
    for line_idx in sel.line_start..=sel.line_end {
        let Some(row) = rows.get(line_idx) else {
            break;
        };
        let cs = if line_idx == sel.line_start {
            sel.col_start
        } else {
            0
        };
        let ce = if line_idx == sel.line_end {
            sel.col_end_excl
        } else {
            usize::MAX
        };
        chunks.push(slice_row_by_display_cols(row, cs, ce));
    }
    chunks.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::style::Color;

    fn line_display_width(line: &Line<'_>) -> usize {
        line.spans
            .iter()
            .map(|span| UnicodeWidthStr::width(span.content.as_ref()))
            .sum()
    }

    #[test]
    fn wrapped_continuation_lines_with_hanging_indent_fit_within_width() {
        let cases = [
            ("> alpha beta gamma delta epsilon zeta", 14u16, "  "),
            ("❯ one two three four five six seven", 12u16, "  "),
            ("  ▌ first second third fourth fifth sixth", 16u16, "  ▌ "),
            (
                "  │   ▌ nested tool detail output line here",
                18u16,
                "  │   ▌ ",
            ),
            ("    indented_identifier_segment_one two", 15u16, "    "),
        ];

        for (raw, width, expected_continuation_prefix) in cases {
            let logical = vec![Line::from(Span::styled(
                raw.to_string(),
                Style::default().fg(Color::Gray),
            ))];
            let (wrapped, plain, offsets) = flatten_wrapped_history_with_offsets(&logical, width);
            assert_eq!(offsets, vec![0]);
            assert!(
                wrapped.len() >= 2,
                "expected {raw:?} to wrap at width {width}, got {plain:?}"
            );
            for (idx, (line, row_plain)) in wrapped.iter().zip(&plain).enumerate() {
                let w = line_display_width(line);
                assert!(
                    w <= usize::from(width),
                    "row {idx} of {raw:?} exceeded width {width}: {row_plain:?} (width {w})"
                );
                assert_eq!(
                    UnicodeWidthStr::width(row_plain.as_str()),
                    w,
                    "plain row width must match styled line width"
                );
                if idx > 0 {
                    assert!(
                        row_plain.starts_with(expected_continuation_prefix),
                        "continuation row {idx} should start with {expected_continuation_prefix:?}, got {row_plain:?}"
                    );
                }
            }

            let joined_body: String = plain
                .iter()
                .enumerate()
                .map(|(idx, row)| {
                    if idx == 0 {
                        row.as_str()
                    } else {
                        row.strip_prefix(expected_continuation_prefix)
                            .unwrap_or(row)
                    }
                })
                .collect::<Vec<_>>()
                .join(" ");
            for word in raw.split_whitespace().skip(1) {
                assert!(
                    joined_body.contains(word) || plain.iter().any(|row| row.contains(word)),
                    "missing token {word:?} after wrapping {raw:?}: {plain:?}"
                );
            }
        }
    }

    #[test]
    fn wrapped_hanging_indent_handles_cjk_and_narrow_viewports_without_overflow_or_loss() {
        let wide = vec![Line::from("  │   ▌ 中文测试内容继续换行")];
        // width = 11: indent is 8 cols, body width is 3 cols (odd width with 2-col CJK chars).
        let (wrapped, plain, _) = flatten_wrapped_history_with_offsets(&wide, 11);
        assert!(wrapped.len() >= 4, "expected CJK wrapping: {plain:?}");
        for (idx, (line, row_plain)) in wrapped.iter().zip(&plain).enumerate() {
            let w = line_display_width(line);
            assert!(
                w <= 11,
                "CJK row {idx} exceeded width 11: {row_plain:?} (width {w})"
            );
            if idx > 0 {
                assert!(row_plain.starts_with("  │   ▌ "));
            }
        }
        let reconstructed: String = plain
            .iter()
            .map(|row| row.strip_prefix("  │   ▌ ").unwrap_or(row))
            .collect();
        assert_eq!(reconstructed, "中文测试内容继续换行");

        // width = 9: indent (8) + CJK char width (2) > 9 -> falls back without dropping CJK chars.
        let (narrow_wrapped, narrow_plain, _) = flatten_wrapped_history_with_offsets(&wide, 9);
        for (idx, (line, row_plain)) in narrow_wrapped.iter().zip(&narrow_plain).enumerate() {
            assert!(
                line_display_width(line) <= 9,
                "narrow fallback row {idx} exceeded width 9: {row_plain:?}"
            );
        }
        let all_narrow = narrow_plain.join("");
        for ch in "中文测试内容继续换行".chars() {
            assert!(
                all_narrow.contains(ch),
                "narrow viewport dropped character {ch:?}: {narrow_plain:?}"
            );
        }
    }

    #[test]
    fn selection_on_wrapped_continuation_lines_covers_rightmost_visible_column() {
        let logical = vec![Line::from("> alpha beta gamma delta")];
        let (wrapped, plain) = flatten_wrapped_history(logical, 12, None);
        assert!(wrapped.len() >= 2, "expected multiple rows: {plain:?}");
        let last_row_idx = plain.len() - 1;
        let last_col = UnicodeWidthStr::width(plain[last_row_idx].as_str()).saturating_sub(1);
        assert!(last_col < 12);

        let sel = normalize_selection(
            CellPointer { line: 1, col: 2 },
            CellPointer {
                line: last_row_idx,
                col: last_col,
            },
        );
        let selected = selection_plain_text(&plain, sel);
        assert!(
            selected.ends_with("delta"),
            "expected selection through rightmost column to include trailing text, got {selected:?} from {plain:?}"
        );
    }
}
