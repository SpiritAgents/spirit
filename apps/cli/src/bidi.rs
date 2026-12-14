//! Bidirectional text (UAX #9) and grapheme-cluster utilities for the Rust CLI and Ratatui TUI.
//!
//! Design principles:
//! - Keep canonical logical UTF-8 in `ratatui::buffer::Buffer` and clipboard/plain rows by default
//!   (`BidiDisplayMode::Logical`) so modern terminals with HarfBuzz/CoreText/DirectWrite shape
//!   Arabic natively and copy/paste/search stay lossless.
//! - Mirror layout geometry, alignment, gutters, markers, and composite chrome slots explicitly
//!   in the cell grid so RTL layout is 100% deterministic across all terminals.
//! - Provide opt-in `SPIRIT_CLI_BIDI_MODE=visual` reordering via `unicode-bidi` for legacy
//!   terminals without native BiDi support.
//! - Use `unicode-segmentation` everywhere for cursor stepping, word boundaries, wrapping, and
//!   truncation so Arabic diacritics/tashkeel (`U+064B..U+065F`, `U+0670`) and ZWJ/VS16 clusters
//!   are never split.

#[cfg(test)]
use std::cell::RefCell;

use ratatui::{
    layout::Alignment,
    style::Style,
    text::{Line, Span},
};
use unicode_bidi::{BidiInfo, Direction, Level, get_base_direction};
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

use crate::locale::TextDirection;

pub const ENV_CLI_BIDI_MODE: &str = "SPIRIT_CLI_BIDI_MODE";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum BidiDisplayMode {
    #[default]
    Logical,
    Visual,
}

#[cfg(test)]
thread_local! {
    static BIDI_DISPLAY_MODE_TEST_OVERRIDE: RefCell<Option<BidiDisplayMode>> =
        const { RefCell::new(None) };
}

#[cfg(test)]
pub fn set_bidi_display_mode_test_override(mode: Option<BidiDisplayMode>) {
    BIDI_DISPLAY_MODE_TEST_OVERRIDE.with(|cell| {
        *cell.borrow_mut() = mode;
    });
}

pub fn bidi_display_mode() -> BidiDisplayMode {
    #[cfg(test)]
    if let Some(override_mode) = BIDI_DISPLAY_MODE_TEST_OVERRIDE.with(|cell| *cell.borrow()) {
        return override_mode;
    }

    match std::env::var(ENV_CLI_BIDI_MODE) {
        Ok(value) if value.trim().eq_ignore_ascii_case("visual") => BidiDisplayMode::Visual,
        _ => BidiDisplayMode::Logical,
    }
}

/// Controls how paragraph base direction is determined for multi-line editors.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ParagraphDirectionMode {
    /// Detect each `\n`-delimited logical paragraph via UAX #9 P2/P3, falling back to `TextDirection`.
    Auto(TextDirection),
    /// Force every paragraph to the given direction regardless of script content (e.g. shell/slash/secret).
    Forced(TextDirection),
}

/// Detects the UAX #9 paragraph base direction (rules P2/P3), falling back to `fallback` when
/// no strong directional character (`L`, `R`, `AL`) is present.
pub fn detect_paragraph_direction(text: &str, fallback: TextDirection) -> TextDirection {
    match get_base_direction(text) {
        Direction::Rtl => TextDirection::Rtl,
        Direction::Ltr => TextDirection::Ltr,
        Direction::Mixed => fallback,
    }
}

/// Resolves the base direction for a logical paragraph under `mode`.
pub fn resolve_paragraph_direction(paragraph: &str, mode: ParagraphDirectionMode) -> TextDirection {
    match mode {
        ParagraphDirectionMode::Forced(dir) => dir,
        ParagraphDirectionMode::Auto(fallback) => detect_paragraph_direction(paragraph, fallback),
    }
}

/// Returns the logical `\n`-delimited paragraph slice containing `cursor_chars` (with trailing `\r` stripped).
pub fn active_paragraph_slice(text: &str, cursor_chars: usize) -> &str {
    let clamped = clamp_char_to_grapheme_boundary(text, cursor_chars);
    let byte_pos = char_to_byte_index(text, clamped);
    let start = text[..byte_pos].rfind('\n').map(|idx| idx + 1).unwrap_or(0);
    let end = text[byte_pos..]
        .find('\n')
        .map(|rel| byte_pos + rel)
        .unwrap_or(text.len());
    text[start..end]
        .strip_suffix('\r')
        .unwrap_or(&text[start..end])
}

/// Returns `true` if `text` contains any strong RTL character (Hebrew, Arabic, Syriac, Thaana, NKo, etc.).
pub fn contains_rtl_char(text: &str) -> bool {
    text.chars().any(|ch| {
        matches!(
            unicode_bidi::bidi_class(ch),
            unicode_bidi::BidiClass::R
                | unicode_bidi::BidiClass::AL
                | unicode_bidi::BidiClass::RLE
                | unicode_bidi::BidiClass::RLO
                | unicode_bidi::BidiClass::RLI
        )
    })
}

pub fn text_direction_to_alignment(direction: TextDirection) -> Alignment {
    match direction {
        TextDirection::Ltr => Alignment::Left,
        TextDirection::Rtl => Alignment::Right,
    }
}

/// Converts a Unicode scalar (`char`) index into a byte offset within `text`.
pub fn char_to_byte_index(text: &str, char_index: usize) -> usize {
    text.char_indices()
        .nth(char_index)
        .map(|(index, _)| index)
        .unwrap_or(text.len())
}

/// Returns `(char_start, char_end, grapheme_str)` for every extended grapheme cluster in `text`.
pub fn grapheme_char_ranges(text: &str) -> Vec<(usize, usize, &str)> {
    let mut out = Vec::new();
    let mut char_pos = 0usize;
    for g in text.graphemes(true) {
        let len = g.chars().count();
        out.push((char_pos, char_pos + len, g));
        char_pos += len;
    }
    out
}

/// Snaps `char_index` to a valid extended grapheme cluster boundary (never inside a cluster).
pub fn clamp_char_to_grapheme_boundary(text: &str, char_index: usize) -> usize {
    let total = text.chars().count();
    let target = char_index.min(total);
    if target == 0 || target == total {
        return target;
    }
    for (start, end, _) in grapheme_char_ranges(text) {
        if target <= start {
            return start;
        }
        if target < end {
            return start;
        }
    }
    total
}

/// Steps one extended grapheme cluster backward from `char_index` (returning a `char` index).
pub fn prev_grapheme_char_index(text: &str, char_index: usize) -> usize {
    let target = char_index.min(text.chars().count());
    if target == 0 {
        return 0;
    }
    let mut prev_start = 0usize;
    for (start, end, _) in grapheme_char_ranges(text) {
        if target <= start {
            return prev_start;
        }
        if target <= end {
            return start;
        }
        prev_start = start;
    }
    prev_start
}

/// Steps one extended grapheme cluster forward from `char_index` (returning a `char` index).
pub fn next_grapheme_char_index(text: &str, char_index: usize) -> usize {
    let total = text.chars().count();
    let target = char_index.min(total);
    if target >= total {
        return total;
    }
    for (start, end, _) in grapheme_char_ranges(text) {
        if target < end {
            return end;
        }
        if target == start {
            return end;
        }
    }
    total
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum GraphemeWordClass {
    Newline,
    Whitespace,
    Word,
    Punctuation,
}

fn classify_grapheme(grapheme: &str) -> GraphemeWordClass {
    if grapheme == "\n" || grapheme == "\r\n" {
        GraphemeWordClass::Newline
    } else if grapheme.chars().all(char::is_whitespace) {
        GraphemeWordClass::Whitespace
    } else if grapheme.chars().any(|ch| ch.is_alphanumeric() || ch == '_') {
        // Classifying by grapheme cluster keeps Arabic combining diacritics/harakat (U+064B..U+065F,
        // U+0670) and Latin combining accents attached to their base word rather than punctuation.
        GraphemeWordClass::Word
    } else {
        GraphemeWordClass::Punctuation
    }
}

/// Finds the previous word boundary before `cursor` (logical `char` index), grapheme-cluster-safe.
pub fn word_boundary_prev(text: &str, cursor: usize) -> usize {
    let clusters = grapheme_char_ranges(text);
    let target = clamp_char_to_grapheme_boundary(text, cursor);
    let mut g_idx = clusters
        .iter()
        .position(|&(start, _, _)| start >= target)
        .unwrap_or(clusters.len());
    if g_idx == 0 {
        return 0;
    }
    if classify_grapheme(clusters[g_idx - 1].2) == GraphemeWordClass::Newline {
        return clusters[g_idx - 1].0;
    }
    while g_idx > 0 && classify_grapheme(clusters[g_idx - 1].2) == GraphemeWordClass::Whitespace {
        g_idx -= 1;
    }
    if g_idx == 0 || classify_grapheme(clusters[g_idx - 1].2) == GraphemeWordClass::Newline {
        return if g_idx == 0 { 0 } else { clusters[g_idx].0 };
    }
    let class = classify_grapheme(clusters[g_idx - 1].2);
    while g_idx > 0 && classify_grapheme(clusters[g_idx - 1].2) == class {
        g_idx -= 1;
    }
    clusters[g_idx].0
}

/// Finds the next word boundary after `cursor` (logical `char` index), grapheme-cluster-safe.
pub fn word_boundary_next(text: &str, cursor: usize) -> usize {
    let clusters = grapheme_char_ranges(text);
    let total_chars = text.chars().count();
    let target = clamp_char_to_grapheme_boundary(text, cursor);
    let mut g_idx = clusters
        .iter()
        .position(|&(start, _, _)| start >= target)
        .unwrap_or(clusters.len());
    let len = clusters.len();
    if g_idx >= len {
        return total_chars;
    }
    if classify_grapheme(clusters[g_idx].2) == GraphemeWordClass::Newline {
        return clusters[g_idx].1;
    }
    while g_idx < len && classify_grapheme(clusters[g_idx].2) == GraphemeWordClass::Whitespace {
        g_idx += 1;
    }
    if g_idx >= len || classify_grapheme(clusters[g_idx].2) == GraphemeWordClass::Newline {
        return if g_idx >= len {
            total_chars
        } else {
            clusters[g_idx].0
        };
    }
    let class = classify_grapheme(clusters[g_idx].2);
    while g_idx < len && classify_grapheme(clusters[g_idx].2) == class {
        g_idx += 1;
    }
    if g_idx >= len {
        total_chars
    } else {
        clusters[g_idx].0
    }
}

/// Truncates `text` to at most `max_graphemes` extended grapheme clusters, returning `(prefix, was_truncated)`.
pub fn truncate_graphemes(text: &str, max_graphemes: usize) -> (&str, bool) {
    let mut iter = text.grapheme_indices(true);
    for _ in 0..max_graphemes {
        if iter.next().is_none() {
            return (text, false);
        }
    }
    match iter.next() {
        Some((byte_idx, _)) => (&text[..byte_idx], true),
        None => (text, false),
    }
}

/// Removes the final extended grapheme cluster from `text`. Returns `true` if `text` changed.
pub fn pop_last_grapheme(text: &mut String) -> bool {
    let Some((byte_idx, _)) = text.grapheme_indices(true).next_back() else {
        return false;
    };
    text.truncate(byte_idx);
    true
}

/// Wraps a single logical line (no `\n`) on grapheme-cluster boundaries to `max_width` display columns.
/// Preserves zero-width combining marks and skips single graphemes wider than `max_width`.
pub fn wrap_graphemes_to_width(line: &str, max_width: usize) -> Vec<String> {
    let width = max_width.max(1);
    if line.is_empty() {
        return vec![String::new()];
    }
    let mut out: Vec<String> = vec![String::new()];
    let mut col = 0usize;

    for g in line.graphemes(true) {
        let g_width = UnicodeWidthStr::width(g);
        if g_width > width {
            continue;
        }
        if g_width > 0 && col > 0 && col + g_width > width {
            out.push(String::new());
            col = 0;
        }
        out.last_mut().expect("wrap_graphemes_to_width").push_str(g);
        if g_width > 0 {
            col += g_width;
        }
    }

    if !line.is_empty() && col == width {
        out.push(String::new());
    }

    out
}

/// Computes `(char_index, display_col)` cursor stops for every visual row of `text`,
/// aligned with `ui::text::wrap_editor_text_lines`.
/// When `max_width` is `None`, only explicit `\n` / `\r\n` breaks create rows.
pub fn visual_line_cursor_stops(text: &str, max_width: Option<usize>) -> Vec<Vec<(usize, usize)>> {
    let width = max_width.map(|w| w.max(1));
    let clusters = grapheme_char_ranges(text);
    let total_chars = text.chars().count();
    let mut rows: Vec<Vec<(usize, usize)>> = vec![Vec::new()];
    let mut col = 0usize;

    for &(char_start, _char_end, g) in &clusters {
        if g == "\n" || g == "\r\n" {
            rows.last_mut().expect("visual row").push((char_start, col));
            rows.push(Vec::new());
            col = 0;
            continue;
        }

        let g_width = UnicodeWidthStr::width(g);
        if let Some(w) = width
            && g_width > 0
            && col > 0
            && col + g_width > w
        {
            rows.push(Vec::new());
            col = 0;
        }

        rows.last_mut().expect("visual row").push((char_start, col));
        if g_width > 0 {
            col += g_width;
        }
    }

    if let Some(w) = width
        && !clusters.is_empty()
        && col >= w
    {
        rows.push(vec![(total_chars, 0)]);
    } else {
        rows.last_mut()
            .expect("visual row")
            .push((total_chars, col));
    }

    rows
}

/// Represents a visual grapheme cluster positioned on a single display line.
#[derive(Debug, Clone)]
struct VisualGrapheme<'a> {
    logical_char_start: usize,
    logical_char_end: usize,
    symbol: &'a str,
    width: usize,
    is_rtl: bool,
}

fn build_visual_graphemes<'a>(line: &'a str, base_dir: TextDirection) -> Vec<VisualGrapheme<'a>> {
    if line.is_empty() {
        return Vec::new();
    }

    let level = match base_dir {
        TextDirection::Ltr => Level::ltr(),
        TextDirection::Rtl => Level::rtl(),
    };
    let bidi = BidiInfo::new(line, Some(level));
    let Some(para) = bidi.paragraphs.first() else {
        return Vec::new();
    };
    let (levels, runs) = bidi.visual_runs(para, 0..line.len());

    // Precompute byte_offset -> char_index map for O(log N) lookup.
    let mut byte_to_char: Vec<(usize, usize)> = line
        .char_indices()
        .enumerate()
        .map(|(char_idx, (byte_idx, _))| (byte_idx, char_idx))
        .collect();
    let total_chars = byte_to_char.len();
    byte_to_char.push((line.len(), total_chars));

    let lookup_char = |byte_idx: usize| -> usize {
        byte_to_char
            .binary_search_by_key(&byte_idx, |&(b, _)| b)
            .map(|idx| byte_to_char[idx].1)
            .unwrap_or(total_chars)
    };

    let mut out = Vec::new();
    for run in runs {
        let is_rtl = levels[run.start].is_rtl();
        let slice = &line[run.clone()];
        let mut run_graphemes: Vec<VisualGrapheme<'a>> = slice
            .grapheme_indices(true)
            .map(|(rel_byte, g)| {
                let abs_byte = run.start + rel_byte;
                let char_start = lookup_char(abs_byte);
                let char_end = char_start + g.chars().count();
                VisualGrapheme {
                    logical_char_start: char_start,
                    logical_char_end: char_end,
                    symbol: g,
                    width: UnicodeWidthStr::width(g),
                    is_rtl,
                }
            })
            .collect();
        if is_rtl {
            run_graphemes.reverse();
        }
        out.extend(run_graphemes);
    }
    out
}

/// Maps a logical `char_index` inside a single visual line to its physical display column `0..viewport_width`.
///
/// - For LTR lines without RTL runs, this matches the classic left-aligned prefix width.
/// - For RTL lines (right-aligned inside `viewport_width`), `char_index = 0` sits at the rightmost
///   column (`viewport_width - 1`) and advances leftward through RTL runs (and left-to-right within
///   embedded LTR runs) following UAX #9 `BidiInfo::visual_runs`.
pub fn logical_char_to_visual_col(
    line: &str,
    char_index: usize,
    base_dir: TextDirection,
    viewport_width: usize,
) -> usize {
    if viewport_width == 0 {
        return 0;
    }

    let total_chars = line.chars().count();
    let clamped = clamp_char_to_grapheme_boundary(line, char_index);

    if base_dir.is_ltr() && !contains_rtl_char(line) {
        let byte_end = char_to_byte_index(line, clamped);
        return UnicodeWidthStr::width(&line[..byte_end]).min(viewport_width.saturating_sub(1));
    }

    if line.is_empty() {
        return if base_dir.is_rtl() {
            viewport_width.saturating_sub(1)
        } else {
            0
        };
    }

    let visuals = build_visual_graphemes(line, base_dir);
    let line_width: usize = visuals.iter().map(|g| g.width).sum();
    let align_offset = if base_dir.is_rtl() {
        viewport_width.saturating_sub(line_width)
    } else {
        0
    };

    let max_col = viewport_width.saturating_sub(1);
    let mut x = align_offset;
    let mut last_logical: Option<(usize, usize, usize, bool)> = None;
    for vg in &visuals {
        if clamped < total_chars
            && clamped >= vg.logical_char_start
            && clamped < vg.logical_char_end
        {
            let col = if vg.is_rtl {
                x.saturating_add(vg.width.saturating_sub(1))
            } else {
                x
            };
            return col.min(max_col);
        }
        if last_logical.is_none_or(|(best_end, _, _, _)| vg.logical_char_end > best_end) {
            last_logical = Some((vg.logical_char_end, x, vg.width, vg.is_rtl));
        }
        x = x.saturating_add(vg.width);
    }

    if let Some((_, last_x, last_width, is_rtl)) = last_logical {
        if is_rtl {
            last_x.saturating_sub(1).min(max_col)
        } else {
            last_x.saturating_add(last_width).min(max_col)
        }
    } else if base_dir.is_rtl() {
        align_offset.saturating_sub(1).min(max_col)
    } else {
        align_offset.saturating_add(line_width).min(max_col)
    }
}

/// Maps each visual grapheme of `line` (under UAX #9 with `base_dir`) to
/// `(logical_char_start, logical_char_end, visual_col_start, display_width)`, offset by `align_offset`.
pub fn visual_grapheme_col_map(
    line: &str,
    base_dir: TextDirection,
    align_offset: usize,
) -> Vec<(usize, usize, usize, usize)> {
    let visuals = build_visual_graphemes(line, base_dir);
    let mut out = Vec::with_capacity(visuals.len());
    let mut col = align_offset;
    for vg in visuals {
        out.push((vg.logical_char_start, vg.logical_char_end, col, vg.width));
        col = col.saturating_add(vg.width);
    }
    out
}

/// Slices the logical text from a single wrapped row corresponding to visual columns `[start_col, end_col_excl)`.
/// Accounts for right-alignment padding (`align_offset`) and UAX #9 visual run ordering.
pub fn slice_logical_row_by_visual_cols(
    row: &str,
    row_dir: TextDirection,
    viewport_width: usize,
    start_col: usize,
    end_col_excl: usize,
) -> String {
    if start_col >= end_col_excl || row.is_empty() {
        return String::new();
    }

    let row_width = UnicodeWidthStr::width(row);
    let align_offset = if row_dir.is_rtl() {
        viewport_width.saturating_sub(row_width)
    } else {
        0
    };

    if row_dir.is_ltr() && !contains_rtl_char(row) {
        let mut out = String::new();
        let mut col = align_offset;
        for g in row.graphemes(true) {
            let w = UnicodeWidthStr::width(g);
            let c0 = col;
            let c1 = col.saturating_add(w);
            if c1 > start_col && c0 < end_col_excl {
                out.push_str(g);
            }
            col = c1;
        }
        return out;
    }

    let visuals = build_visual_graphemes(row, row_dir);
    let mut selected_logical: Vec<(usize, &str)> = Vec::new();
    let mut col = align_offset;
    for vg in &visuals {
        let c0 = col;
        let c1 = col.saturating_add(vg.width);
        if c1 > start_col && c0 < end_col_excl {
            selected_logical.push((vg.logical_char_start, vg.symbol));
        }
        col = c1;
    }
    selected_logical.sort_by_key(|&(logical_start, _)| logical_start);
    let mut out = String::new();
    for (_, symbol) in selected_logical {
        out.push_str(symbol);
    }
    out
}

/// Mirrors Unicode paired brackets (UAX #9 Bidi_Mirrored) for visual-order RTL runs.
pub fn mirror_bidi_bracket(symbol: &str) -> &str {
    match symbol {
        "(" => ")",
        ")" => "(",
        "[" => "]",
        "]" => "[",
        "{" => "}",
        "}" => "{",
        "<" => ">",
        ">" => "<",
        "‹" => "›",
        "›" => "‹",
        "«" => "»",
        "»" => "«",
        "❮" => "❯",
        "❯" => "❮",
        _ => symbol,
    }
}

/// Reorders styled spans into UAX #9 visual order when `mode == BidiDisplayMode::Visual`.
/// In `BidiDisplayMode::Logical`, returns `spans` unchanged so modern terminals shape canonical
/// Unicode natively and clipboard/scrollback search stay lossless.
pub fn reorder_spans_for_display(
    spans: Vec<Span<'static>>,
    base_dir: TextDirection,
    mode: BidiDisplayMode,
) -> Vec<Span<'static>> {
    if mode == BidiDisplayMode::Logical || spans.is_empty() {
        return spans;
    }

    let plain: String = spans.iter().map(|s| s.content.as_ref()).collect();
    if plain.is_empty() || (base_dir.is_ltr() && !contains_rtl_char(&plain)) {
        return spans;
    }

    // Build byte_offset -> Style lookup aligned to UTF-8 bytes of `plain`.
    let mut span_byte_ranges: Vec<(usize, usize, Style)> = Vec::with_capacity(spans.len());
    let mut offset = 0usize;
    for span in &spans {
        let len = span.content.len();
        span_byte_ranges.push((offset, offset + len, span.style));
        offset += len;
    }
    let style_at = |byte_idx: usize| -> Style {
        for &(start, end, style) in &span_byte_ranges {
            if byte_idx >= start && byte_idx < end {
                return style;
            }
        }
        Style::default()
    };

    let level = match base_dir {
        TextDirection::Ltr => Level::ltr(),
        TextDirection::Rtl => Level::rtl(),
    };
    let bidi = BidiInfo::new(&plain, Some(level));
    let Some(para) = bidi.paragraphs.first() else {
        return spans;
    };
    let (levels, runs) = bidi.visual_runs(para, 0..plain.len());

    let mut out: Vec<Span<'static>> = Vec::with_capacity(spans.len());
    for run in runs {
        let is_rtl = levels[run.start].is_rtl();
        let slice = &plain[run.clone()];
        let mut graphemes: Vec<(&str, Style)> = slice
            .grapheme_indices(true)
            .map(|(rel_byte, g)| {
                let text = if is_rtl { mirror_bidi_bracket(g) } else { g };
                (text, style_at(run.start + rel_byte))
            })
            .collect();
        if is_rtl {
            graphemes.reverse();
        }
        for (text, style) in graphemes {
            if let Some(last) = out.last_mut()
                && last.style == style
            {
                last.content.to_mut().push_str(text);
            } else {
                out.push(Span::styled(text.to_string(), style));
            }
        }
    }
    out
}

/// Applies `bidi_display_mode()` reordering (if Visual) and sets `Line::alignment` for `dir`.
pub fn format_line_for_direction(line: Line<'static>, dir: TextDirection) -> Line<'static> {
    let mode = bidi_display_mode();
    let spans = reorder_spans_for_display(line.spans, dir, mode);
    Line::from(spans).alignment(text_direction_to_alignment(dir))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detect_paragraph_direction_handles_arabic_latin_and_neutral_fallback() {
        assert_eq!(
            detect_paragraph_direction("مرحبا بالعالم", TextDirection::Ltr),
            TextDirection::Rtl
        );
        assert_eq!(
            detect_paragraph_direction("Hello world", TextDirection::Rtl),
            TextDirection::Ltr
        );
        assert_eq!(
            detect_paragraph_direction("12345 !@#", TextDirection::Rtl),
            TextDirection::Rtl
        );
        assert_eq!(
            detect_paragraph_direction("12345 !@#", TextDirection::Ltr),
            TextDirection::Ltr
        );
        assert_eq!(
            detect_paragraph_direction("`src/main.rs` مرحبا", TextDirection::Rtl),
            TextDirection::Ltr
        );
    }

    #[test]
    fn grapheme_cursor_and_word_boundaries_preserve_arabic_diacritics() {
        // "مَرْحَبًا بِكَ" has combining harakat (U+064E, U+0652, U+064B, U+0650).
        let text = "مَرْحَبًا بِكَ";
        let ranges = grapheme_char_ranges(text);
        assert_eq!(ranges[0].2, "مَ");
        assert_eq!(ranges[0].1, 2);
        assert_eq!(next_grapheme_char_index(text, 0), 2);
        assert_eq!(next_grapheme_char_index(text, 2), 4);
        assert_eq!(prev_grapheme_char_index(text, 4), 2);
        assert_eq!(prev_grapheme_char_index(text, 2), 0);

        // Word navigation must treat diacritized Arabic words as single Word runs, not Punctuation.
        let end = text.chars().count();
        let second_word_start = word_boundary_prev(text, end);
        assert_eq!(&text[char_to_byte_index(text, second_word_start)..], "بِكَ");
        let first_word_start = word_boundary_prev(text, second_word_start);
        assert_eq!(first_word_start, 0);
        let after_first = word_boundary_next(text, 0);
        assert_eq!(&text[..char_to_byte_index(text, after_first)], "مَرْحَبًا");
    }

    #[test]
    fn truncate_and_pop_graphemes_never_split_combining_marks() {
        let text = "مَرْحَبًا";
        let (prefix, truncated) = truncate_graphemes(text, 2);
        assert!(truncated);
        assert_eq!(prefix, "مَرْ");

        let mut owned = "بِكَ".to_string();
        assert!(pop_last_grapheme(&mut owned));
        assert_eq!(owned, "بِ");
        assert!(pop_last_grapheme(&mut owned));
        assert_eq!(owned, "");
        assert!(!pop_last_grapheme(&mut owned));
    }

    #[test]
    fn logical_char_to_visual_col_maps_rtl_and_mixed_bidi_accurately() {
        // Pure RTL "أبج" (width 3) right-aligned in width 10 -> occupies cols 7..10 (أ=9, ب=8, ج=7)
        let rtl = "أبج";
        assert_eq!(
            logical_char_to_visual_col(rtl, 0, TextDirection::Rtl, 10),
            9
        );
        assert_eq!(
            logical_char_to_visual_col(rtl, 1, TextDirection::Rtl, 10),
            8
        );
        assert_eq!(
            logical_char_to_visual_col(rtl, 2, TextDirection::Rtl, 10),
            7
        );
        assert_eq!(
            logical_char_to_visual_col(rtl, 3, TextDirection::Rtl, 10),
            6
        );

        // Empty RTL line anchors cursor at rightmost column.
        assert_eq!(logical_char_to_visual_col("", 0, TextDirection::Rtl, 10), 9);

        // Mixed RTL + LTR: "أب hi" (width 5, align_offset = 5).
        // Visual left-to-right: "hi" at 5..7, " " at 7, "ب" at 8, "أ" at 9.
        let mixed = "أب hi";
        assert_eq!(
            logical_char_to_visual_col(mixed, 0, TextDirection::Rtl, 10),
            9
        );
        assert_eq!(
            logical_char_to_visual_col(mixed, 1, TextDirection::Rtl, 10),
            8
        );
        assert_eq!(
            logical_char_to_visual_col(mixed, 3, TextDirection::Rtl, 10),
            5
        );
        assert_eq!(
            logical_char_to_visual_col(mixed, 4, TextDirection::Rtl, 10),
            6
        );
        // Logical end after trailing LTR run "hi" sits immediately after 'i' (col 7), not before 'h' (col 4).
        assert_eq!(
            logical_char_to_visual_col(mixed, 5, TextDirection::Rtl, 10),
            7
        );

        // RTL line ending in Latin run ("مرحبا abc", width 9, viewport 20 -> align_offset = 11):
        // Visual: "abc" at 11..14, " " at 14, "ابحرم" at 15..20.
        let rtl_then_ltr = "مرحبا abc";
        assert_eq!(
            logical_char_to_visual_col(rtl_then_ltr, 6, TextDirection::Rtl, 20),
            11
        );
        assert_eq!(
            logical_char_to_visual_col(rtl_then_ltr, 8, TextDirection::Rtl, 20),
            13
        );
        assert_eq!(
            logical_char_to_visual_col(
                rtl_then_ltr,
                rtl_then_ltr.chars().count(),
                TextDirection::Rtl,
                20
            ),
            14
        );

        // RTL -> LTR -> RTL ("أب abc جد", width 9, viewport 20 -> align_offset = 11):
        // Final logical run is RTL ("جد" at 11..13), so logical end sits at its visual left edge (10).
        let rtl_ltr_rtl = "أب abc جد";
        assert_eq!(
            logical_char_to_visual_col(
                rtl_ltr_rtl,
                rtl_ltr_rtl.chars().count(),
                TextDirection::Rtl,
                20
            ),
            10
        );

        // LTR line ending in RTL run ("hi أب", width 5, viewport 10 -> align_offset = 0):
        // Visual: "hi " at 0..3, "ب" at 3, "أ" at 4; logical end after 'ب' sits at its visual left edge (2).
        let ltr_then_rtl = "hi أب";
        assert_eq!(
            logical_char_to_visual_col(ltr_then_rtl, 3, TextDirection::Ltr, 10),
            4
        );
        assert_eq!(
            logical_char_to_visual_col(ltr_then_rtl, 4, TextDirection::Ltr, 10),
            3
        );
        assert_eq!(
            logical_char_to_visual_col(
                ltr_then_rtl,
                ltr_then_rtl.chars().count(),
                TextDirection::Ltr,
                10
            ),
            2
        );
    }

    #[test]
    fn visual_selection_slicing_maps_right_aligned_rtl_back_to_logical_text() {
        // "أبج" occupies cols 7..10 in width 10 (ج=7, ب=8, أ=9).
        let rtl = "أبج";
        // Selecting visual cols 8..10 covers أ and ب -> logical "أب".
        assert_eq!(
            slice_logical_row_by_visual_cols(rtl, TextDirection::Rtl, 10, 8, 10),
            "أب"
        );
        // Selecting empty left padding cols 0..5 returns empty string (no spurious leading spaces).
        assert_eq!(
            slice_logical_row_by_visual_cols(rtl, TextDirection::Rtl, 10, 0, 5),
            ""
        );
        // Selecting whole row 0..10 returns clean logical text "أبج".
        assert_eq!(
            slice_logical_row_by_visual_cols(rtl, TextDirection::Rtl, 10, 0, 10),
            "أبج"
        );
    }

    #[test]
    fn reorder_spans_for_display_visual_mode_reorders_rtl_and_mirrors_brackets() {
        let spans = vec![Span::raw("أب (hi)".to_string())];
        // Logical mode leaves spans untouched.
        let logical =
            reorder_spans_for_display(spans.clone(), TextDirection::Rtl, BidiDisplayMode::Logical);
        assert_eq!(logical[0].content.as_ref(), "أب (hi)");

        // Visual mode reorders RTL runs and mirrors parentheses around embedded LTR run.
        let visual = reorder_spans_for_display(spans, TextDirection::Rtl, BidiDisplayMode::Visual);
        let text: String = visual.iter().map(|s| s.content.as_ref()).collect();
        assert_eq!(text, "(hi) بأ");
    }

    #[test]
    fn wrap_and_cursor_stops_preserve_arabic_harakat_clusters() {
        let text = "مَرْحَبًا بِكُمْ";
        let wrapped = wrap_graphemes_to_width(text, 6);
        // Joining wrapped rows must reconstruct exact original text without splitting combining marks.
        assert_eq!(wrapped.concat(), text);
        for row in &wrapped {
            assert!(
                UnicodeWidthStr::width(row.as_str()) <= 6,
                "wrapped row exceeded width 6: {row:?}"
            );
        }

        let stops = visual_line_cursor_stops(text, Some(6));
        let all_char_stops: Vec<usize> = stops
            .iter()
            .flat_map(|row| row.iter().map(|&(c, _)| c))
            .collect();
        // Char index 1 is inside "مَ" (between 'م' and fatha 'َ') and must never be a cursor stop.
        assert!(
            !all_char_stops.contains(&1),
            "cursor stop split Arabic harakat cluster: {all_char_stops:?}"
        );
    }

    #[test]
    fn visual_line_cursor_stops_handles_crlf_and_width_one_wide_graphemes() {
        // CRLF (`\r\n`) is a single extended grapheme cluster and must break onto row 1.
        let crlf = "أب\r\nجد";
        let stops = visual_line_cursor_stops(crlf, Some(10));
        assert_eq!(stops.len(), 2, "CRLF must produce 2 rows: {stops:?}");
        assert_eq!(stops[0], vec![(0, 0), (1, 1), (2, 2)]);
        // `\r\n` spans char indices 2..4, so 'ج' starts at char index 4 on row 1.
        assert_eq!(stops[1], vec![(4, 0), (5, 1), (6, 2)]);

        // Width-1 editor with width-2 CJK char matches `wrap_editor_text_lines` row counts.
        assert_eq!(
            visual_line_cursor_stops("你A", Some(1)),
            vec![vec![(0, 0)], vec![(1, 0)], vec![(2, 0)]]
        );
        assert_eq!(
            visual_line_cursor_stops("你", Some(1)),
            vec![vec![(0, 0)], vec![(1, 0)]]
        );
    }

    #[test]
    fn test_override_switches_bidi_display_mode_cleanly() {
        assert_eq!(bidi_display_mode(), BidiDisplayMode::Logical);
        set_bidi_display_mode_test_override(Some(BidiDisplayMode::Visual));
        assert_eq!(bidi_display_mode(), BidiDisplayMode::Visual);
        set_bidi_display_mode_test_override(None);
        assert_eq!(bidi_display_mode(), BidiDisplayMode::Logical);
    }
}
