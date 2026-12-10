//! Conversation area wrapping, selection normalization, and slicing by "display column" — using ratatui's public API (WordWrapper).

use ratatui::{
    style::{Modifier, Style},
    text::{Line, Span, StyledGrapheme},
};
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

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

fn grapheme_line_to_owned(
    line: &[StyledGrapheme<'_>],
    prefix: Option<&HangingIndent>,
    row: usize,
    sel: Option<NormRange>,
) -> (Line<'static>, String) {
    let mut spans: Vec<Span<'static>> = Vec::with_capacity(8);
    let mut plain = String::with_capacity(line.len().saturating_add(8));
    let mut col = 0usize;

    if let Some(prefix) = prefix {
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

    for g in line {
        let w = g.symbol.width();
        let rev = sel.is_some_and(|s| s.covers_grapheme(row, col, w));
        let st = if rev {
            g.style.add_modifier(Modifier::REVERSED)
        } else {
            g.style
        };
        push_coalesced_span(&mut spans, g.symbol, st);
        if g.symbol == "\u{00a0}" {
            plain.push(' ');
        } else {
            plain.push_str(g.symbol);
        }
        col += w;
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
}

fn display_space_for_width(width: usize) -> String {
    " ".repeat(width.max(1))
}

fn is_display_space(symbol: &str) -> bool {
    symbol == "\u{00a0}" || symbol.chars().all(char::is_whitespace)
}

fn push_indent_space(indent: &mut HangingIndent, grapheme: &StyledGrapheme<'_>) {
    let space = display_space_for_width(grapheme.symbol.width());
    indent.segments.push(HangingIndentSegment {
        text: space.clone(),
        plain: space,
        style: grapheme.style,
        width: grapheme.symbol.width(),
    });
}

fn push_indent_symbol(indent: &mut HangingIndent, grapheme: &StyledGrapheme<'_>) {
    let symbol = if grapheme.symbol == "\u{00a0}" {
        " ".to_string()
    } else {
        grapheme.symbol.to_string()
    };
    indent.segments.push(HangingIndentSegment {
        plain: symbol.clone(),
        text: symbol,
        style: grapheme.style,
        width: grapheme.symbol.width(),
    });
}

fn build_hanging_indent(line: &[StyledGrapheme<'_>]) -> HangingIndent {
    let mut indent = HangingIndent::default();

    let mut iter = line.iter().peekable();
    while let Some(grapheme) = iter.next_if(|g| is_display_space(g.symbol)) {
        push_indent_space(&mut indent, grapheme);
    }

    if let Some(marker) = iter.peek() {
        if matches!(marker.symbol, ">" | "❯") {
            if let Some(marker) = iter.next() {
                push_indent_space(&mut indent, marker);
            }
            while let Some(grapheme) = iter.next_if(|g| is_display_space(g.symbol)) {
                push_indent_space(&mut indent, grapheme);
            }
            return indent;
        }

        while let Some(marker) = iter.peek() {
            if matches!(marker.symbol, "│" | "▌") {
                if let Some(marker) = iter.next() {
                    push_indent_symbol(&mut indent, marker);
                }
                while let Some(grapheme) = iter.next_if(|g| is_display_space(g.symbol)) {
                    push_indent_space(&mut indent, grapheme);
                }
            } else {
                break;
            }
        }
    }

    indent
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
        let indent = build_hanging_indent(&graphemes);
        let mut composer = WordWrapper::new(std::iter::once(graphemes.into_iter()), width, false);
        let mut visual_index = 0usize;

        while let Some(wl) = composer.next_line() {
            let (display_line, line_plain) = if visual_index == 0 {
                grapheme_line_to_owned(wl.line, None, row, None)
            } else {
                grapheme_line_to_owned(wl.line, Some(&indent), row, None)
            };

            plain_rows.push(line_plain);
            out_lines.push(display_line);
            row += 1;
            visual_index += 1;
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
    let mut out = String::new();
    let mut col = 0usize;
    for ch in row.chars() {
        let w = UnicodeWidthChar::width(ch).unwrap_or(0);
        let c0 = col;
        let c1 = col.saturating_add(w);
        if c1 > start && c0 < end_excl {
            out.push(ch);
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
