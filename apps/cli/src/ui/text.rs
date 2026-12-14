use ratatui::{layout::Rect, style::Style, text::Span};
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

use crate::{bidi, locale::TextDirection};

pub(in crate::ui) fn input_visual_line_count(text: &str, max_width: usize) -> usize {
    wrap_editor_text_lines(text, max_width).len().max(1)
}

pub(in crate::ui) fn wrapped_text_cursor_position(text: &str, max_width: usize) -> (usize, usize) {
    let visual_lines = wrap_editor_text_lines(text, max_width);
    let row = visual_lines.len().saturating_sub(1);
    let col = visual_lines
        .last()
        .map(|line| UnicodeWidthStr::width(line.as_str()))
        .unwrap_or(0);
    (row, col)
}

/// Direction-aware visual `(row, col)` cursor position inside `full_text` at logical `cursor_chars`.
///
/// For pure LTR text, this matches `wrapped_text_cursor_position(&prefix, max_width)`.
/// For RTL or mixed BiDi lines, this uses `unicode-bidi` UAX #9 run ordering and paragraph-level
/// direction (either forced or UAX #9 P2/P3 per `\n`-delimited paragraph) so cursor placement
/// matches editor rendering on every wrapped row.
pub(in crate::ui) fn wrapped_text_cursor_position_with_dir(
    full_text: &str,
    cursor_chars: usize,
    max_width: usize,
    dir_mode: bidi::ParagraphDirectionMode,
) -> (usize, usize) {
    let width = max_width.max(1);
    let clamped_cursor = bidi::clamp_char_to_grapheme_boundary(full_text, cursor_chars);

    let is_pure_ltr = matches!(
        dir_mode,
        bidi::ParagraphDirectionMode::Forced(TextDirection::Ltr)
            | bidi::ParagraphDirectionMode::Auto(TextDirection::Ltr)
    ) && !bidi::contains_rtl_char(full_text);
    if is_pure_ltr {
        let prefix_byte = bidi::char_to_byte_index(full_text, clamped_cursor);
        return wrapped_text_cursor_position(&full_text[..prefix_byte], width);
    }

    let visual_lines = wrap_editor_text_lines_with_dir(full_text, width, dir_mode);
    let stops = bidi::visual_line_cursor_stops(full_text, Some(width));

    let mut found_row = stops.len().saturating_sub(1);
    let mut row_start_char = stops
        .last()
        .and_then(|s| s.first().map(|&(c, _)| c))
        .unwrap_or(0);

    for (row_idx, row_stops) in stops.iter().enumerate() {
        let first_char = row_stops.first().map(|&(c, _)| c).unwrap_or(0);
        if row_stops.iter().any(|&(c, _)| c == clamped_cursor) {
            found_row = row_idx;
            row_start_char = first_char;
            break;
        }
    }

    let (line_text, row_dir) = visual_lines
        .get(found_row)
        .map(|(text, dir)| (text.as_str(), *dir))
        .unwrap_or_else(|| ("", bidi::resolve_paragraph_direction("", dir_mode)));
    let local_char = clamped_cursor.saturating_sub(row_start_char);
    let col = bidi::logical_char_to_visual_col(line_text, local_char, row_dir, width);
    (found_row, col)
}

/// Wraps `text` into visual rows paired with each row's resolved paragraph base direction
/// (computed once per `\n` / `\r\n`-delimited logical paragraph under `dir_mode`).
pub(in crate::ui) fn wrap_editor_text_lines_with_dir(
    text: &str,
    max_width: usize,
    dir_mode: bidi::ParagraphDirectionMode,
) -> Vec<(String, TextDirection)> {
    let width = max_width.max(1);
    let mut lines = Vec::new();
    let mut col = 0usize;
    let mut last_dir = bidi::resolve_paragraph_direction("", dir_mode);

    for raw_logical_line in text.split('\n') {
        let logical_line = raw_logical_line
            .strip_suffix('\r')
            .unwrap_or(raw_logical_line);
        let para_dir = bidi::resolve_paragraph_direction(logical_line, dir_mode);
        last_dir = para_dir;
        lines.push((String::new(), para_dir));
        col = 0;

        for g in logical_line.graphemes(true) {
            let g_width = UnicodeWidthStr::width(g);

            if g_width > 0 && col > 0 && col + g_width > width {
                lines.push((String::new(), para_dir));
                col = 0;
            }

            lines
                .last_mut()
                .expect("wrap_editor_text_lines_with_dir")
                .0
                .push_str(g);

            if g_width > 0 {
                col += g_width;
            }
        }
    }

    if !text.is_empty() && col >= width {
        lines.push((String::new(), last_dir));
    }

    lines
}

pub(in crate::ui) fn wrap_editor_text_lines(text: &str, max_width: usize) -> Vec<String> {
    wrap_editor_text_lines_with_dir(
        text,
        max_width,
        bidi::ParagraphDirectionMode::Forced(TextDirection::Ltr),
    )
    .into_iter()
    .map(|(line, _)| line)
    .collect()
}

pub(in crate::ui) fn truncate_to_width(text: &str, max_width: usize) -> String {
    if max_width == 0 {
        return String::new();
    }

    let text_width = UnicodeWidthStr::width(text);
    if text_width <= max_width {
        return text.to_string();
    }

    if max_width == 1 {
        return "…".to_string();
    }

    let mut out = String::new();
    let mut used = 0usize;
    for g in text.graphemes(true) {
        let width = UnicodeWidthStr::width(g);
        if used + width + 1 > max_width {
            break;
        }
        out.push_str(g);
        used += width;
    }
    out.push('…');
    out
}

pub(in crate::ui) fn truncate_from_left_to_width(text: &str, max_width: usize) -> String {
    if max_width == 0 {
        return String::new();
    }
    if UnicodeWidthStr::width(text) <= max_width {
        return text.to_string();
    }
    if max_width == 1 {
        return "…".to_string();
    }

    let graphemes: Vec<&str> = text.graphemes(true).collect();
    let mut collected = Vec::new();
    let mut used_width = 1;
    for &grapheme in graphemes.iter().rev() {
        let g_width = UnicodeWidthStr::width(grapheme);
        if used_width + g_width > max_width {
            break;
        }
        collected.push(grapheme);
        used_width += g_width;
    }
    collected.reverse();

    let mut out = String::with_capacity('…'.len_utf8() + text.len());
    out.push('…');
    for grapheme in collected {
        out.push_str(grapheme);
    }
    out
}

pub(in crate::ui) fn slice_styled_runs_from_display_column(
    runs: &[(String, Style)],
    start_col: usize,
    max_width: usize,
) -> Vec<Span<'static>> {
    if max_width == 0 {
        return Vec::new();
    }

    let mut out = Vec::new();
    let mut remaining = max_width;
    let mut skipping = start_col;

    for (text, style) in runs {
        let mut chunk = String::new();
        for g in text.graphemes(true) {
            let g_width = UnicodeWidthStr::width(g);
            if skipping > 0 {
                if g_width == 0 {
                    continue;
                }
                if skipping >= g_width {
                    skipping -= g_width;
                    continue;
                }
                // `start_col` landed inside a multi-cell glyph: pad the visible right half with spaces
                // so downstream display columns stay aligned without emitting a broken glyph.
                let pad = (g_width - skipping).min(remaining);
                skipping = 0;
                for _ in 0..pad {
                    chunk.push(' ');
                }
                remaining -= pad;
                if remaining == 0 {
                    if !chunk.is_empty() {
                        out.push(Span::styled(chunk, *style));
                    }
                    return out;
                }
                continue;
            }

            if g_width == 0 {
                chunk.push_str(g);
                continue;
            }
            if g_width > remaining {
                if !chunk.is_empty() {
                    out.push(Span::styled(chunk, *style));
                }
                return out;
            }
            chunk.push_str(g);
            remaining -= g_width;
            if remaining == 0 {
                if !chunk.is_empty() {
                    out.push(Span::styled(chunk, *style));
                }
                return out;
            }
        }

        if !chunk.is_empty() {
            out.push(Span::styled(chunk, *style));
        }
        if remaining == 0 {
            break;
        }
    }

    out
}

pub(in crate::ui) fn inset_rect(area: Rect, horizontal: u16, vertical: u16) -> Rect {
    let double_h = horizontal.saturating_mul(2);
    let double_v = vertical.saturating_mul(2);
    Rect {
        x: area.x.saturating_add(horizontal.min(area.width)),
        y: area.y.saturating_add(vertical.min(area.height)),
        width: area.width.saturating_sub(double_h),
        height: area.height.saturating_sub(double_v),
    }
}
