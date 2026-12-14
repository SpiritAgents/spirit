//! Conversation area wrapping, selection normalization, and slicing by "display column" — using ratatui's public API (WordWrapper).

use ratatui::{
    layout::Alignment,
    style::{Modifier, Style},
    text::{Line, Span, StyledGrapheme},
};
use unicode_width::UnicodeWidthStr;

use crate::{
    bidi,
    locale::TextDirection,
    word_wrap::{LineComposer, WordWrapper},
};

/// Layout metadata for a logical line passed into conversation history wrapping.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LogicalLineMeta {
    /// Line spans are already in final physical left-to-right visual order (e.g. bordered RTL
    /// tables and pre-mirrored RTL tool card headers). Exempt from trailing hanging-indent
    /// stripping, whole-line UAX #9 BiDi reordering, and UAX #9 selection reversal.
    pub preordered: bool,
    /// Optional explicit count of trailing right-edge RTL chrome graphemes (e.g. list/task
    /// markers `" -"`, `" [x] -"`, `" .1"`, quote gutters `" │"`, user prompt `" ❮"`,
    /// tool card rails `" ▐  "`, skipped banner `" …"`).
    /// When `None`, `build_trailing_hanging_indent` detects standard right-edge rails (`❮`, `│`, `▐`).
    pub rtl_trailing_chrome_graphemes: Option<usize>,
}

/// Logical history line paired with layout metadata for wrapping and BiDi selection.
#[derive(Clone, Debug)]
pub struct LogicalHistoryLine {
    pub line: Line<'static>,
    pub meta: LogicalLineMeta,
}

impl LogicalHistoryLine {
    pub fn plain(line: Line<'static>) -> Self {
        Self {
            line,
            meta: LogicalLineMeta::default(),
        }
    }

    pub fn preordered(line: Line<'static>) -> Self {
        Self {
            line,
            meta: LogicalLineMeta {
                preordered: true,
                rtl_trailing_chrome_graphemes: None,
            },
        }
    }

    pub fn with_rtl_chrome(line: Line<'static>, trailing_chrome_graphemes: usize) -> Self {
        Self {
            line,
            meta: LogicalLineMeta {
                preordered: false,
                rtl_trailing_chrome_graphemes: Some(trailing_chrome_graphemes),
            },
        }
    }
}

/// Per-wrapped-row layout metadata stored alongside `wrapped_lines` and `plain_rows`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct WrappedRowMeta {
    pub is_rtl: bool,
    pub preordered: bool,
    /// Count of leading graphemes in `wrapped_lines[i]` that belong to fixed left-edge LTR chrome.
    pub prefix_graphemes: usize,
    /// UTF-8 byte length of the leading prefix in `plain_rows[i]`.
    pub prefix_bytes: usize,
    /// Display column width of the leading prefix.
    pub prefix_width: usize,
    /// Count of trailing graphemes in `wrapped_lines[i]` that belong to fixed right-edge RTL chrome.
    pub suffix_graphemes: usize,
    /// UTF-8 byte length of the trailing suffix in `plain_rows[i]`.
    pub suffix_bytes: usize,
    /// Display column width of the trailing suffix.
    pub suffix_width: usize,
}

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

fn grapheme_line_to_owned_with_affix(
    line: &[StyledGrapheme<'_>],
    prefix: LinePrefix<'_, '_>,
    suffix: LinePrefix<'_, '_>,
    alignment: Option<Alignment>,
    preordered: bool,
    row: usize,
    sel: Option<NormRange>,
) -> (Line<'static>, String, WrappedRowMeta) {
    let mut prefix_spans: Vec<Span<'static>> = Vec::with_capacity(4);
    let mut body_spans: Vec<Span<'static>> = Vec::with_capacity(8);
    let mut suffix_spans: Vec<Span<'static>> = Vec::with_capacity(4);
    let mut plain = String::with_capacity(line.len().saturating_add(8));
    let mut col = 0usize;

    let push_affix = |affix: LinePrefix<'_, '_>,
                      target: &mut Vec<Span<'static>>,
                      plain: &mut String,
                      col: &mut usize| match affix {
        LinePrefix::None => {}
        LinePrefix::Graphemes(affix_graphemes) => {
            for g in affix_graphemes {
                push_styled_grapheme(target, plain, col, row, sel, g);
            }
        }
        LinePrefix::Indent(indent) => {
            for segment in &indent.segments {
                let rev = sel.is_some_and(|s| s.covers_grapheme(row, *col, segment.width));
                let st = if rev {
                    segment.style.add_modifier(Modifier::REVERSED)
                } else {
                    segment.style
                };
                push_coalesced_span(target, &segment.text, st);
                plain.push_str(&segment.plain);
                *col += segment.width;
            }
        }
    };

    push_affix(prefix, &mut prefix_spans, &mut plain, &mut col);
    let body_plain_start = plain.len();
    let body_col_start = col;

    for g in line {
        push_styled_grapheme(&mut body_spans, &mut plain, &mut col, row, sel, g);
    }

    let body_plain_end = plain.len();
    let body_col_end = col;
    push_affix(suffix, &mut suffix_spans, &mut plain, &mut col);

    let is_rtl = alignment == Some(Alignment::Right);
    let dir = if is_rtl {
        TextDirection::Rtl
    } else {
        TextDirection::Ltr
    };
    let body_spans = if preordered {
        body_spans
    } else {
        bidi::reorder_spans_for_display(body_spans, dir, bidi::bidi_display_mode())
    };
    let prefix_graphemes: usize = prefix_spans
        .iter()
        .map(|s| s.styled_graphemes(Style::default()).count())
        .sum();
    let prefix_bytes = body_plain_start;
    let prefix_width = body_col_start;
    let suffix_graphemes: usize = suffix_spans
        .iter()
        .map(|s| s.styled_graphemes(Style::default()).count())
        .sum();
    let suffix_bytes = plain.len().saturating_sub(body_plain_end);
    let suffix_width = col.saturating_sub(body_col_end);
    let mut spans = Vec::with_capacity(prefix_spans.len() + body_spans.len() + suffix_spans.len());
    spans.extend(prefix_spans);
    spans.extend(body_spans);
    spans.extend(suffix_spans);
    let mut out = Line::from(spans);
    if let Some(align) = alignment {
        out = out.alignment(align);
    }
    (
        out,
        plain,
        WrappedRowMeta {
            is_rtl,
            preordered,
            prefix_graphemes,
            prefix_bytes,
            prefix_width,
            suffix_graphemes,
            suffix_bytes,
            suffix_width,
        },
    )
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

/// Mirror of `build_hanging_indent` for RTL lines whose prompt/rail markers sit on the right edge
/// (e.g. `\u{00a0}❮`, ` ▐`, ` │`, ` ▐ │  `).
fn build_trailing_hanging_indent(line: &[StyledGrapheme<'_>]) -> (HangingIndent, usize) {
    let mut rev_segments: Vec<HangingIndentSegment> = Vec::new();
    let mut total_width = 0usize;
    let mut consumed = 0usize;

    let mut iter = line.iter().rev().peekable();
    let push_space_seg =
        |segs: &mut Vec<HangingIndentSegment>, total: &mut usize, g: &StyledGrapheme<'_>| {
            let w = g.symbol.width();
            if w == 0 {
                return;
            }
            let sp = " ".repeat(w);
            segs.push(HangingIndentSegment {
                text: sp.clone(),
                plain: sp,
                style: g.style,
                width: w,
            });
            *total = total.saturating_add(w);
        };
    let push_sym_seg =
        |segs: &mut Vec<HangingIndentSegment>, total: &mut usize, g: &StyledGrapheme<'_>| {
            let w = g.symbol.width();
            let sym = if g.symbol == "\u{00a0}" {
                " ".to_string()
            } else {
                g.symbol.to_string()
            };
            segs.push(HangingIndentSegment {
                plain: sym.clone(),
                text: sym,
                style: g.style,
                width: w,
            });
            *total = total.saturating_add(w);
        };

    while let Some(grapheme) = iter.next_if(|g| is_display_space(g.symbol)) {
        push_space_seg(&mut rev_segments, &mut total_width, grapheme);
        consumed += 1;
    }

    if let Some(marker) = iter.peek() {
        if matches!(marker.symbol, "<" | "❮") {
            if let Some(marker) = iter.next() {
                push_space_seg(&mut rev_segments, &mut total_width, marker);
                consumed += 1;
            }
            while let Some(grapheme) = iter.next_if(|g| is_display_space(g.symbol)) {
                push_space_seg(&mut rev_segments, &mut total_width, grapheme);
                consumed += 1;
            }
            rev_segments.reverse();
            return (
                HangingIndent {
                    segments: rev_segments,
                    width: total_width,
                },
                consumed,
            );
        }

        while let Some(marker) = iter.peek() {
            if matches!(marker.symbol, "│" | "▐") {
                if let Some(marker) = iter.next() {
                    push_sym_seg(&mut rev_segments, &mut total_width, marker);
                    consumed += 1;
                }
                while let Some(grapheme) = iter.next_if(|g| is_display_space(g.symbol)) {
                    push_space_seg(&mut rev_segments, &mut total_width, grapheme);
                    consumed += 1;
                }
            } else {
                break;
            }
        }
    }

    rev_segments.reverse();
    (
        HangingIndent {
            segments: rev_segments,
            width: total_width,
        },
        consumed,
    )
}

/// Builds a continuation hanging indent from an explicit trailing RTL chrome slice:
/// vertical rails (`│`, `▐`) repeat on wrapped continuation lines while markers (`❮`, `-`,
/// `[x]`, `.1`, `…`) and spaces become matching-width spaces.
fn build_explicit_trailing_indent(suffix: &[StyledGrapheme<'_>]) -> HangingIndent {
    let mut indent = HangingIndent::default();
    for g in suffix {
        if matches!(g.symbol, "│" | "▐") {
            push_indent_symbol(&mut indent, g);
        } else {
            push_indent_space(&mut indent, g);
        }
    }
    indent
}

/// Applies `Modifier::REVERSED` selection highlight in place on rows covered by `sel`,
/// mapping visual screen columns consistently with [`slice_history_row_by_meta`] across both
/// `BidiDisplayMode::Logical` and `BidiDisplayMode::Visual`, including right-aligned RTL prose
/// with trailing chrome and pre-ordered composite rows (tables, tool headers).
pub fn apply_selection_to_wrapped_lines(
    lines: &mut [Line<'static>],
    row_metas: &[WrappedRowMeta],
    sel: NormRange,
    wrap_width: u16,
) {
    if lines.is_empty() {
        return;
    }
    let mode = bidi::bidi_display_mode();
    let start = sel.line_start.min(lines.len().saturating_sub(1));
    let end = sel.line_end.min(lines.len().saturating_sub(1));
    for (row, line) in lines.iter_mut().enumerate().take(end + 1).skip(start) {
        let meta = row_metas.get(row).copied().unwrap_or_default();
        let alignment = line.alignment;
        let is_rtl = meta.is_rtl || alignment == Some(Alignment::Right);
        let line_width: usize = line
            .spans
            .iter()
            .map(|span| UnicodeWidthStr::width(span.content.as_ref()))
            .sum();
        let align_offset = if is_rtl && wrap_width > 0 {
            usize::from(wrap_width).saturating_sub(line_width)
        } else {
            0
        };
        let mut spans: Vec<Span<'static>> = Vec::with_capacity(line.spans.len().saturating_add(2));

        let needs_logical_bidi_map = !meta.preordered
            && mode == bidi::BidiDisplayMode::Logical
            && (is_rtl
                || line
                    .spans
                    .iter()
                    .any(|span| bidi::contains_rtl_char(span.content.as_ref())));

        if !needs_logical_bidi_map {
            let mut col = align_offset;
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
        } else {
            // In Logical mode on RTL rows or LTR rows with embedded RTL runs, `body` spans are
            // stored in logical order while the terminal displays them in UAX #9 visual order
            // between any fixed left-edge LTR prefix and right-edge RTL chrome suffix.
            let all_graphemes: Vec<StyledGrapheme<'_>> =
                line.styled_graphemes(Style::default()).collect();
            let prefix_count = meta.prefix_graphemes.min(all_graphemes.len());
            let body_end = all_graphemes
                .len()
                .saturating_sub(meta.suffix_graphemes)
                .max(prefix_count);
            let prefix_graphemes = &all_graphemes[..prefix_count];
            let body_graphemes = &all_graphemes[prefix_count..body_end];
            let suffix_graphemes = &all_graphemes[body_end..];

            let mut col = align_offset;
            for g in prefix_graphemes {
                let w = g.symbol.width();
                let rev = sel.covers_grapheme(row, col, w);
                let st = if rev {
                    g.style.add_modifier(Modifier::REVERSED)
                } else {
                    g.style
                };
                push_coalesced_span(&mut spans, g.symbol, st);
                col = col.saturating_add(w);
            }

            let body_start_col = col;
            let mut body_text = String::new();
            let mut body_width = 0usize;
            for g in body_graphemes {
                if g.symbol == "\u{00a0}" {
                    body_text.push(' ');
                } else {
                    body_text.push_str(g.symbol);
                }
                body_width = body_width.saturating_add(g.symbol.width());
            }

            let row_dir = if is_rtl {
                TextDirection::Rtl
            } else {
                TextDirection::Ltr
            };
            let visual_map = bidi::visual_grapheme_col_map(&body_text, row_dir, body_start_col);
            let mut char_pos = 0usize;
            for g in body_graphemes {
                let g_chars = g.symbol.chars().count();
                let g_w = g.symbol.width();
                let (v_col, v_w) = visual_map
                    .iter()
                    .find(|&&(start_c, end_c, _, _)| char_pos >= start_c && char_pos < end_c)
                    .map(|&(_, _, col, w)| (col, w))
                    .unwrap_or((body_start_col, g_w));
                let rev = sel.covers_grapheme(row, v_col, v_w);
                let st = if rev {
                    g.style.add_modifier(Modifier::REVERSED)
                } else {
                    g.style
                };
                push_coalesced_span(&mut spans, g.symbol, st);
                char_pos = char_pos.saturating_add(g_chars);
            }

            let mut col = body_start_col.saturating_add(body_width);
            for g in suffix_graphemes {
                let w = g.symbol.width();
                let rev = sel.covers_grapheme(row, col, w);
                let st = if rev {
                    g.style.add_modifier(Modifier::REVERSED)
                } else {
                    g.style
                };
                push_coalesced_span(&mut spans, g.symbol, st);
                col = col.saturating_add(w);
            }
        }

        let mut rebuilt = Line::from(spans);
        if let Some(align) = alignment {
            rebuilt = rebuilt.alignment(align);
        }
        *line = rebuilt;
    }
}

/// Slices a single wrapped history plain row over visual display columns `[start_col, end_col_excl)`
/// using its [`WrappedRowMeta`] so BiDi prose bodies (RTL rows and LTR rows containing RTL runs)
/// use inverse UAX #9 column mapping while leading/trailing chrome and pre-ordered composite/table
/// rows map linearly.
pub fn slice_history_row_by_meta(
    row: &str,
    meta: WrappedRowMeta,
    wrap_width: u16,
    start_col: usize,
    end_col_excl: usize,
) -> String {
    if start_col >= end_col_excl || row.is_empty() {
        return String::new();
    }

    let row_width = UnicodeWidthStr::width(row);
    let align_offset = if meta.is_rtl && wrap_width > 0 {
        usize::from(wrap_width).saturating_sub(row_width)
    } else {
        0
    };

    if meta.preordered || (!meta.is_rtl && !bidi::contains_rtl_char(row)) {
        let rel_cs = start_col.saturating_sub(align_offset);
        let rel_ce = end_col_excl.saturating_sub(align_offset);
        return slice_row_by_display_cols(row, rel_cs, rel_ce);
    }

    let prefix_end = meta.prefix_bytes.min(row.len());
    let body_end = row.len().saturating_sub(meta.suffix_bytes).max(prefix_end);
    let (prefix, body, suffix) =
        if row.is_char_boundary(prefix_end) && row.is_char_boundary(body_end) {
            (
                &row[..prefix_end],
                &row[prefix_end..body_end],
                &row[body_end..],
            )
        } else {
            ("", row, "")
        };

    let prefix_width = if prefix.is_empty() {
        0
    } else {
        meta.prefix_width
    };
    let suffix_width = if suffix.is_empty() {
        0
    } else {
        meta.suffix_width
    };
    let body_width = row_width
        .saturating_sub(prefix_width)
        .saturating_sub(suffix_width);

    let mut selected = String::new();
    if !prefix.is_empty() {
        let pre_cs = start_col.saturating_sub(align_offset).min(prefix_width);
        let pre_ce = end_col_excl.saturating_sub(align_offset).min(prefix_width);
        selected.push_str(&slice_row_by_display_cols(prefix, pre_cs, pre_ce));
    }

    let body_start_col = align_offset.saturating_add(prefix_width);
    let body_cs = start_col.saturating_sub(body_start_col).min(body_width);
    let body_ce = end_col_excl.saturating_sub(body_start_col).min(body_width);
    let row_dir = if meta.is_rtl {
        TextDirection::Rtl
    } else {
        TextDirection::Ltr
    };
    selected.push_str(&bidi::slice_logical_row_by_visual_cols(
        body, row_dir, body_width, body_cs, body_ce,
    ));

    if !suffix.is_empty() {
        let suffix_start_col = body_start_col.saturating_add(body_width);
        let suf_cs = start_col.saturating_sub(suffix_start_col);
        let suf_ce = end_col_excl.saturating_sub(suffix_start_col);
        selected.push_str(&slice_row_by_display_cols(suffix, suf_cs, suf_ce));
    }
    selected
}

/// Wraps all logical lines with layout metadata in a single pass, returning wrapped lines,
/// logical plain rows, per-row selection metadata, and the starting visual row index for each
/// logical line.
pub fn flatten_wrapped_history_with_meta(
    logical_lines: &[LogicalHistoryLine],
    width: u16,
) -> (
    Vec<Line<'static>>,
    Vec<String>,
    Vec<WrappedRowMeta>,
    Vec<usize>,
) {
    let mut out_lines = Vec::with_capacity(logical_lines.len());
    let mut plain_rows = Vec::with_capacity(logical_lines.len());
    let mut row_metas = Vec::with_capacity(logical_lines.len());
    let mut offsets = Vec::with_capacity(logical_lines.len());
    let mut row = 0usize;

    for LogicalHistoryLine { line, meta } in logical_lines {
        offsets.push(row);
        let alignment = line.alignment;
        let is_rtl = alignment == Some(Alignment::Right);
        let graphemes = line.styled_graphemes(Style::default()).collect::<Vec<_>>();

        if meta.preordered {
            let mut composer =
                WordWrapper::new(std::iter::once(graphemes.into_iter()), width, false);

            while let Some(wl) = composer.next_line() {
                let (display_line, line_plain, row_meta) = grapheme_line_to_owned_with_affix(
                    wl.line,
                    LinePrefix::None,
                    LinePrefix::None,
                    alignment,
                    true,
                    row,
                    None,
                );

                plain_rows.push(line_plain);
                out_lines.push(display_line);
                row_metas.push(row_meta);
                row += 1;
            }
            continue;
        }

        if is_rtl {
            let (indent, suffix_grapheme_count) =
                if let Some(explicit) = meta.rtl_trailing_chrome_graphemes {
                    let count = explicit.min(graphemes.len());
                    let suffix_slice = &graphemes[graphemes.len() - count..];
                    (build_explicit_trailing_indent(suffix_slice), count)
                } else {
                    build_trailing_hanging_indent(&graphemes)
                };
            let body_len = graphemes.len().saturating_sub(suffix_grapheme_count);
            let body = &graphemes[..body_len];
            let min_body_width = if body.is_empty() {
                0
            } else {
                body.iter()
                    .map(|g| g.symbol.width())
                    .max()
                    .unwrap_or(0)
                    .max(1)
            };
            let use_hanging_indent = suffix_grapheme_count > 0
                && indent.width.saturating_add(min_body_width) <= usize::from(width);

            if use_hanging_indent {
                let first_suffix = &graphemes[body_len..];
                let content_width = width.saturating_sub(indent.width as u16).max(1);
                let mut composer =
                    WordWrapper::new(std::iter::once(body.iter().cloned()), content_width, false);
                let mut visual_index = 0usize;

                while let Some(wl) = composer.next_line() {
                    let suffix = if visual_index == 0 {
                        LinePrefix::Graphemes(first_suffix)
                    } else {
                        LinePrefix::Indent(&indent)
                    };
                    let (display_line, line_plain, row_meta) = grapheme_line_to_owned_with_affix(
                        wl.line,
                        LinePrefix::None,
                        suffix,
                        alignment,
                        false,
                        row,
                        None,
                    );

                    plain_rows.push(line_plain);
                    out_lines.push(display_line);
                    row_metas.push(row_meta);
                    row += 1;
                    visual_index += 1;
                }
            } else {
                let mut composer =
                    WordWrapper::new(std::iter::once(graphemes.into_iter()), width, false);

                while let Some(wl) = composer.next_line() {
                    let (display_line, line_plain, row_meta) = grapheme_line_to_owned_with_affix(
                        wl.line,
                        LinePrefix::None,
                        LinePrefix::None,
                        alignment,
                        false,
                        row,
                        None,
                    );

                    plain_rows.push(line_plain);
                    out_lines.push(display_line);
                    row_metas.push(row_meta);
                    row += 1;
                }
            }
            continue;
        }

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
                let (display_line, line_plain, row_meta) = grapheme_line_to_owned_with_affix(
                    wl.line,
                    prefix,
                    LinePrefix::None,
                    alignment,
                    false,
                    row,
                    None,
                );

                plain_rows.push(line_plain);
                out_lines.push(display_line);
                row_metas.push(row_meta);
                row += 1;
                visual_index += 1;
            }
        } else {
            let mut composer =
                WordWrapper::new(std::iter::once(graphemes.into_iter()), width, false);

            while let Some(wl) = composer.next_line() {
                let (display_line, line_plain, row_meta) = grapheme_line_to_owned_with_affix(
                    wl.line,
                    LinePrefix::None,
                    LinePrefix::None,
                    alignment,
                    false,
                    row,
                    None,
                );

                plain_rows.push(line_plain);
                out_lines.push(display_line);
                row_metas.push(row_meta);
                row += 1;
            }
        }
    }

    (out_lines, plain_rows, row_metas, offsets)
}

/// Wraps all logical lines in a single pass, returning wrapped lines, plain rows, and the
/// starting visual row index for each logical line.
#[cfg(test)]
pub fn flatten_wrapped_history_with_offsets(
    logical_lines: &[Line<'static>],
    width: u16,
) -> (Vec<Line<'static>>, Vec<String>, Vec<usize>) {
    let wrapped_input: Vec<LogicalHistoryLine> = logical_lines
        .iter()
        .cloned()
        .map(LogicalHistoryLine::plain)
        .collect();
    let (out_lines, plain_rows, _, offsets) =
        flatten_wrapped_history_with_meta(&wrapped_input, width);
    (out_lines, plain_rows, offsets)
}

/// Same pipeline as `Paragraph::wrap(Wrap { trim: false })`: wraps into viewport rows by width.
pub fn flatten_wrapped_history(
    logical_lines: Vec<Line<'static>>,
    width: u16,
    sel: Option<NormRange>,
) -> (Vec<Line<'static>>, Vec<String>) {
    let wrapped_input: Vec<LogicalHistoryLine> = logical_lines
        .into_iter()
        .map(LogicalHistoryLine::plain)
        .collect();
    let (mut out_lines, plain_rows, row_metas, _) =
        flatten_wrapped_history_with_meta(&wrapped_input, width);
    if let Some(sel) = sel {
        apply_selection_to_wrapped_lines(&mut out_lines, &row_metas, sel, width);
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

    #[test]
    fn mixed_ltr_row_selection_and_slicing_invert_bidi_in_both_display_modes() {
        struct ResetBidiModeGuard;
        impl Drop for ResetBidiModeGuard {
            fn drop(&mut self) {
                bidi::set_bidi_display_mode_test_override(None);
            }
        }
        let _guard = ResetBidiModeGuard;

        for mode in [
            bidi::BidiDisplayMode::Logical,
            bidi::BidiDisplayMode::Visual,
        ] {
            bidi::set_bidi_display_mode_test_override(Some(mode));

            // 1. Plain LTR row containing an RTL run: "abc مرحبا" (width 9).
            // Visual order: a(0) b(1) c(2) ' '(3) ا(4) ب(5) ح(6) ر(7) م(8).
            let logical = vec![LogicalHistoryLine::plain(Line::from("abc مرحبا"))];
            let (mut wrapped, plain, metas, _) = flatten_wrapped_history_with_meta(&logical, 20);
            assert_eq!(wrapped.len(), 1);
            assert!(!metas[0].is_rtl);
            assert!(!metas[0].preordered);

            if mode == bidi::BidiDisplayMode::Visual {
                let rendered: String = wrapped[0]
                    .spans
                    .iter()
                    .map(|s| s.content.as_ref())
                    .collect();
                assert_eq!(rendered, "abc ابحرم");
            }

            // Selecting visual col 4..5 targets 'ا' (visual leftmost of RTL run, logical end).
            assert_eq!(
                slice_history_row_by_meta(&plain[0], metas[0], 20, 4, 5),
                "ا",
                "mode={mode:?}: visual col 4 must copy 'ا', not logical 'م'"
            );
            // Selecting visual cols 7..9 targets 'ر' (col 7) and 'م' (col 8) -> logical "مر".
            assert_eq!(
                slice_history_row_by_meta(&plain[0], metas[0], 20, 7, 9),
                "مر",
                "mode={mode:?}: visual cols 7..9 must copy logical 'مر'"
            );
            // Selecting entire row returns canonical logical text.
            assert_eq!(
                slice_history_row_by_meta(&plain[0], metas[0], 20, 0, 20),
                "abc مرحبا"
            );

            // Selection highlighting must reverse the exact same characters ('م' and 'ر').
            let sel = normalize_selection(
                CellPointer { line: 0, col: 7 },
                CellPointer { line: 0, col: 8 },
            );
            apply_selection_to_wrapped_lines(&mut wrapped, &metas, sel, 20);
            let highlighted: String = wrapped[0]
                .spans
                .iter()
                .filter(|s| s.style.add_modifier.contains(Modifier::REVERSED))
                .map(|s| s.content.as_ref())
                .collect();
            let expected_highlight = match mode {
                bidi::BidiDisplayMode::Logical => "مر",
                bidi::BidiDisplayMode::Visual => "رم",
            };
            assert_eq!(
                highlighted, expected_highlight,
                "mode={mode:?}: highlighted characters must match copied logical text"
            );

            // 2. LTR row with hanging-indent prefix: "> abc אבג" (prefix "> " at 0..2, body at 2..9).
            // Visual body: a(2) b(3) c(4) ' '(5) ג(6) ב(7) א(8).
            let prefixed = vec![LogicalHistoryLine::plain(Line::from("> abc אבג"))];
            let (mut p_wrapped, p_plain, p_metas, _) =
                flatten_wrapped_history_with_meta(&prefixed, 20);
            assert_eq!(p_metas[0].prefix_width, 2);
            assert_eq!(
                slice_history_row_by_meta(&p_plain[0], p_metas[0], 20, 6, 7),
                "ג",
                "mode={mode:?}: visual col 6 after '> ' prefix must copy 'ג'"
            );
            assert_eq!(
                slice_history_row_by_meta(&p_plain[0], p_metas[0], 20, 0, 7),
                "> abc ג",
                "mode={mode:?}: selection spanning prefix and partial RTL run must copy '> abc ג'"
            );
            let sel_prefixed = normalize_selection(
                CellPointer { line: 0, col: 6 },
                CellPointer { line: 0, col: 6 },
            );
            apply_selection_to_wrapped_lines(&mut p_wrapped, &p_metas, sel_prefixed, 20);
            let p_highlighted: String = p_wrapped[0]
                .spans
                .iter()
                .filter(|s| s.style.add_modifier.contains(Modifier::REVERSED))
                .map(|s| s.content.as_ref())
                .collect();
            assert_eq!(
                p_highlighted, "ג",
                "mode={mode:?}: prefixed LTR row highlight must reverse 'ג'"
            );
        }
    }
}
