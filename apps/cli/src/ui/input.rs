use super::*;
use crate::{bidi, locale::TextDirection};
use ratatui::layout::Alignment;
use rust_i18n::t;
use std::{cell::RefCell, path::Path};
use unicode_segmentation::UnicodeSegmentation;

thread_local! {
    static INPUT_CURSOR_DEBUG_SIGNATURE: RefCell<Option<String>> = const { RefCell::new(None) };
}

pub(in crate::ui) fn input_block_border_style(
    shell_mode_active: bool,
    bottom_form_open: bool,
) -> Style {
    if let Some(color) = cli_ui_border_color(CliUiHookSlot::InputFrame) {
        return Style::default().fg(color);
    }
    if bottom_form_open {
        return subtle_aux_text_style().add_modifier(Modifier::DIM);
    }
    if shell_mode_active {
        return Style::default().fg(Color::Rgb(184, 134, 11));
    }
    conversation_body_text_style()
}

pub(in crate::ui) fn input_text_style(shell_mode_active: bool, bottom_form_open: bool) -> Style {
    if bottom_form_open {
        return subtle_aux_text_style().add_modifier(Modifier::DIM);
    }
    if shell_mode_active {
        return Style::default().fg(Color::Rgb(184, 134, 11));
    }
    primary_text_style()
}

pub(in crate::ui) fn deemphasize_pending_style(style: Style, bottom_form_open: bool) -> Style {
    if bottom_form_open {
        style.add_modifier(Modifier::DIM)
    } else {
        style
    }
}

pub(in crate::ui) fn build_footer_line(app: &TuiViewModel<'_>, width: usize) -> Line<'static> {
    let footer_style = subtle_aux_text_style();
    let approval_label = approval_level_label(app.approval_level);
    let approval_style = approval_level_accent_color(app.approval_level)
        .map(|color| Style::default().fg(color))
        .unwrap_or(footer_style);
    let left_suffix = if app.daemon_reconnecting {
        Some((
            "  |  Reconnecting…".to_string(),
            Style::default().fg(Color::Yellow),
        ))
    } else if app.rewind_picker.is_some() {
        Some((
            format!("  |  {}", t!("ui.footer.rewind_hint")),
            footer_style,
        ))
    } else if app.fork_picker.is_some() {
        Some((format!("  |  {}", t!("ui.footer.fork_hint")), footer_style))
    } else if app.move_background_hint_visible {
        let shortcut = if cfg!(target_os = "macos") {
            "Ctrl+B / ⌘B"
        } else {
            "Ctrl+B"
        };
        Some((
            format!(
                "  |  {}",
                t!("ui.footer.move_background_hint", shortcut = shortcut)
            ),
            footer_style,
        ))
    } else if app.pending_response_active && app.pending_aux_state().is_some() {
        Some((
            format!("  |  {}", t!("ui.footer.interrupt_reply_hint")),
            footer_style,
        ))
    } else {
        None
    };
    let mut left_segments: Vec<(String, Style)> =
        vec![(approval_label.to_string(), approval_style)];
    if let Some((suffix, style)) = left_suffix {
        left_segments.push((suffix, style));
    }

    let model_name = app.config.active_model_name();
    let model_label = match app
        .model_effort
        .and_then(crate::host_protocol::normalize_effort_token)
    {
        Some(effort) if effort != "default" && !model_name.is_empty() => {
            let label = match effort {
                "xhigh" => "Extra High".to_owned(),
                _ => format!("{}{}", effort[..1].to_ascii_uppercase(), &effort[1..]),
            };
            format!("{model_name} · {label}")
        }
        _ => model_name.to_owned(),
    };
    let right_label = match format_context_usage_badge(app) {
        Some(ctx_text) if !model_label.is_empty() => format!("{ctx_text}  |  {model_label}"),
        Some(ctx_text) => ctx_text,
        None => model_label,
    };
    let side_padding = if width >= 12 {
        2
    } else if width >= 6 {
        1
    } else {
        0
    };

    if width == 0 {
        return Line::from(Vec::<Span<'static>>::new());
    }

    let content_width = width.saturating_sub(side_padding * 2);
    if content_width == 0 {
        return Line::from(Span::styled(" ".repeat(width), footer_style));
    }

    const MIN_TRUNCATED_RIGHT_WIDTH: usize = 8;
    let core_left_width = UnicodeWidthStr::width(left_segments[0].0.as_str());
    let full_left_width: usize = left_segments
        .iter()
        .map(|(text, _)| UnicodeWidthStr::width(text.as_str()))
        .sum();
    let right_width = UnicodeWidthStr::width(right_label.as_str());

    let (left_budget, right_budget) = if right_width == 0 {
        (content_width, 0)
    } else if full_left_width + 1 + right_width <= content_width {
        (full_left_width, right_width)
    } else if full_left_width + 1 + right_width.min(MIN_TRUNCATED_RIGHT_WIDTH) <= content_width {
        (full_left_width, content_width - full_left_width - 1)
    } else if core_left_width + 1 + right_width.min(MIN_TRUNCATED_RIGHT_WIDTH) <= content_width {
        let right_b = right_width.min(MIN_TRUNCATED_RIGHT_WIDTH);
        (content_width - right_b - 1, right_b)
    } else {
        // Narrow terminals prioritize left approval status over the model name.
        (content_width, 0)
    };

    // Drop the optional hint before its ellipsis would truncate the approval label.
    if left_budget <= core_left_width {
        left_segments.truncate(1);
    }
    let (left_spans, left_width) =
        truncate_styled_segments_to_width(&left_segments, left_budget, footer_style);
    let right_text = if right_budget > 0 {
        truncate_to_width(right_label.as_str(), right_budget)
    } else {
        String::new()
    };
    let rendered_right_width = UnicodeWidthStr::width(right_text.as_str());
    let gap = content_width.saturating_sub(left_width + rendered_right_width);

    let mut spans = Vec::with_capacity(left_spans.len() + 4);
    if side_padding > 0 {
        spans.push(Span::styled(" ".repeat(side_padding), footer_style));
    }
    if app.direction.is_rtl() {
        // Mirror footer slots in RTL: secondary telemetry (ctx | model) anchors left,
        // primary status (approval | hint) anchors right while keeping
        // the same narrow-terminal truncation priority.
        if !right_text.is_empty() {
            spans.push(Span::styled(right_text, footer_style));
        }
        if gap > 0 {
            spans.push(Span::styled(" ".repeat(gap), footer_style));
        }
        let rtl_primary = reorder_footer_primary_segments_for_rtl(&left_spans);
        spans.extend(rtl_primary);
    } else {
        spans.extend(left_spans);
        if gap > 0 {
            spans.push(Span::styled(" ".repeat(gap), footer_style));
        }
        if !right_text.is_empty() {
            spans.push(Span::styled(right_text, footer_style));
        }
    }
    if side_padding > 0 {
        spans.push(Span::styled(" ".repeat(side_padding), footer_style));
    }
    Line::from(spans)
}

/// Reverses `  |  `-delimited footer status items for RTL visual order so the approval label anchors
/// at the rightmost edge (e.g. `hint  |  approval`).
fn reorder_footer_primary_segments_for_rtl(spans: &[Span<'static>]) -> Vec<Span<'static>> {
    const SEP: &str = "  |  ";
    let mut groups: Vec<Vec<Span<'static>>> = vec![Vec::new()];
    let mut sep_style = subtle_aux_text_style();

    for span in spans {
        let content = span.content.as_ref();
        if !content.contains(SEP) {
            if !content.is_empty() {
                groups.last_mut().expect("footer group").push(span.clone());
            }
            continue;
        }
        sep_style = span.style;
        let parts: Vec<&str> = content.split(SEP).collect();
        for (idx, part) in parts.iter().enumerate() {
            if idx > 0 {
                groups.push(Vec::new());
            }
            if !part.is_empty() {
                groups
                    .last_mut()
                    .expect("footer group")
                    .push(Span::styled((*part).to_string(), span.style));
            }
        }
    }

    groups.retain(|g| !g.is_empty());
    groups.reverse();

    let mut out = Vec::with_capacity(spans.len() + groups.len());
    for (idx, group) in groups.into_iter().enumerate() {
        if idx > 0 {
            out.push(Span::styled(SEP.to_string(), sep_style));
        }
        out.extend(group);
    }
    out
}

fn truncate_styled_segments_to_width(
    segments: &[(String, Style)],
    max_width: usize,
    ellipsis_style: Style,
) -> (Vec<Span<'static>>, usize) {
    if max_width == 0 {
        return (Vec::new(), 0);
    }

    let total_width: usize = segments
        .iter()
        .map(|(text, _)| UnicodeWidthStr::width(text.as_str()))
        .sum();
    if total_width <= max_width {
        let spans = segments
            .iter()
            .filter(|(text, _)| !text.is_empty())
            .map(|(text, style)| Span::styled(text.clone(), *style))
            .collect();
        return (spans, total_width);
    }

    if max_width == 1 {
        return (vec![Span::styled("…".to_string(), ellipsis_style)], 1);
    }

    let mut out = Vec::new();
    let mut used = 0usize;
    'outer: for (text, style) in segments {
        let mut chunk = String::new();
        for g in text.graphemes(true) {
            let g_width = UnicodeWidthStr::width(g);
            if used + g_width + 1 > max_width {
                if !chunk.is_empty() {
                    out.push(Span::styled(chunk, *style));
                }
                break 'outer;
            }
            chunk.push_str(g);
            used += g_width;
        }
        if !chunk.is_empty() {
            out.push(Span::styled(chunk, *style));
        }
    }

    out.push(Span::styled("…".to_string(), ellipsis_style));
    (out, used + 1)
}

fn format_compact_tokens(tokens: u64) -> String {
    if tokens >= 1_000_000 {
        let formatted = format!("{:.1}", tokens as f64 / 1_000_000.0);
        format!("{}M", formatted.trim_end_matches(".0"))
    } else if tokens >= 100_000 {
        format!("{}k", (tokens + 500) / 1_000)
    } else if tokens >= 1_000 {
        let formatted = format!("{:.1}", tokens as f64 / 1_000.0);
        format!("{}k", formatted.trim_end_matches(".0"))
    } else {
        tokens.to_string()
    }
}

fn format_context_usage_badge(app: &TuiViewModel<'_>) -> Option<String> {
    let usage = app.context_usage?;
    let (tokens, limit) =
        if let Some(window) = usage.context_window.filter(|window| window.size > 0) {
            (window.used, Some(window.size))
        } else {
            let tokens = if usage.input_tokens > 0 {
                usage.input_tokens
            } else {
                usage.total_tokens
            };
            if tokens == 0 {
                return None;
            }
            (tokens, app.config.active_model_context_length())
        };
    if let Some(limit) = limit {
        let pct = ((tokens as f64 / limit as f64) * 100.0).round() as u64;
        Some(format!(
            "ctx {}/{} ({}%)",
            format_compact_tokens(tokens),
            format_compact_tokens(limit),
            pct
        ))
    } else {
        Some(format!("ctx {}", format_compact_tokens(tokens)))
    }
}

fn todo_strip_line_count(app: &TuiViewModel<'_>) -> usize {
    match &app.todo_strip {
        None => 0,
        Some(strip) if strip.items.is_empty() => 0,
        Some(strip) if strip.expanded => strip.items.len(),
        Some(_) => 1,
    }
}

fn displayed_input<'a>(app: &'a TuiViewModel<'_>) -> &'a str {
    app.composer_prediction_hint
        .as_deref()
        .unwrap_or(&app.input)
}

pub(in crate::ui) const MAX_INPUT_BLOCK_HEIGHT: u16 = 12;

pub(in crate::ui) fn input_block_desired_height_cached(
    app: &TuiViewModel<'_>,
    max_width: usize,
    wrap_cache: &mut InputWrapCache,
) -> u16 {
    let dir_mode = main_input_direction_mode(app);
    let content_lines = todo_strip_line_count(app)
        .saturating_add(pending_input_header_line_count(app))
        .saturating_add(wrap_cache.visual_line_count(displayed_input(app), max_width, dir_mode))
        .max(1);
    content_lines.saturating_add(2).min(usize::from(u16::MAX)) as u16
}

pub(in crate::ui) fn input_block_height_from_desired(desired: u16, viewport_height: u16) -> u16 {
    let max_height = MAX_INPUT_BLOCK_HEIGHT
        .min((viewport_height / 2).max(3))
        .min(viewport_height);
    desired.min(max_height)
}

pub(in crate::ui) fn input_block_height_cached(
    app: &TuiViewModel<'_>,
    max_width: usize,
    viewport_height: u16,
    wrap_cache: &mut InputWrapCache,
) -> u16 {
    let desired = input_block_desired_height_cached(app, max_width, wrap_cache);
    input_block_height_from_desired(desired, viewport_height)
}

#[cfg(test)]
pub(in crate::ui) fn input_block_desired_height(app: &TuiViewModel<'_>, max_width: usize) -> u16 {
    let content_lines = todo_strip_line_count(app)
        .saturating_add(pending_input_header_line_count(app))
        .saturating_add(input_visual_line_count(displayed_input(app), max_width))
        .max(1);
    content_lines.saturating_add(2).min(usize::from(u16::MAX)) as u16
}

#[cfg(test)]
pub(in crate::ui) fn input_block_height(
    app: &TuiViewModel<'_>,
    max_width: usize,
    viewport_height: u16,
) -> u16 {
    let desired = input_block_desired_height(app, max_width);
    input_block_height_from_desired(desired, viewport_height)
}

pub(in crate::ui) fn input_vertical_scroll(cursor_row: u16, visible_rows: u16) -> u16 {
    if visible_rows == 0 {
        return 0;
    }
    cursor_row.saturating_sub(visible_rows.saturating_sub(1))
}

fn main_input_direction_mode(app: &TuiViewModel<'_>) -> bidi::ParagraphDirectionMode {
    if app.shell_mode_active || app.input.trim_start().starts_with('/') {
        bidi::ParagraphDirectionMode::Forced(TextDirection::Ltr)
    } else {
        bidi::ParagraphDirectionMode::Auto(app.direction)
    }
}

pub(in crate::ui) fn input_cursor_position_cached(
    app: &TuiViewModel<'_>,
    max_width: usize,
    wrap_cache: &mut InputWrapCache,
) -> (u16, u16) {
    let dir_mode = main_input_direction_mode(app);
    let (row, col) =
        wrap_cache.cursor_position(displayed_input(app), app.input_cursor, max_width, dir_mode);
    (
        todo_strip_line_count(app)
            .saturating_add(pending_input_header_line_count(app))
            .saturating_add(row)
            .min(usize::from(u16::MAX)) as u16,
        col.min(usize::from(u16::MAX)) as u16,
    )
}

#[cfg(test)]
pub(in crate::ui) fn input_cursor_position(app: &TuiViewModel<'_>, max_width: usize) -> (u16, u16) {
    let dir_mode = main_input_direction_mode(app);
    let (row, col) = wrapped_text_cursor_position_with_dir(
        displayed_input(app),
        app.input_cursor,
        max_width,
        dir_mode,
    );
    (
        todo_strip_line_count(app)
            .saturating_add(pending_input_header_line_count(app))
            .saturating_add(row)
            .min(usize::from(u16::MAX)) as u16,
        col.min(usize::from(u16::MAX)) as u16,
    )
}

#[cfg(test)]
pub(in crate::ui) fn build_input_lines(
    app: &TuiViewModel<'_>,
    max_width: usize,
    bottom_form_open: bool,
) -> Vec<Line<'static>> {
    let mut wrap_cache = InputWrapCache::default();
    input_presentation(app, max_width, bottom_form_open, &mut wrap_cache).to_lines()
}

struct InputPresentation {
    headers: Vec<Line<'static>>,
    wrapped_lines: Arc<Vec<(String, TextDirection)>>,
    editor_style: Style,
    display_mode: bidi::BidiDisplayMode,
}

impl InputPresentation {
    fn matches(&self, other: &Self) -> bool {
        // InputWrapCache replaces the immutable rows on text, width or direction changes.
        Arc::ptr_eq(&self.wrapped_lines, &other.wrapped_lines)
            && self.editor_style == other.editor_style
            && self.display_mode == other.display_mode
            && self.headers == other.headers
    }

    fn to_lines(&self) -> Vec<Line<'static>> {
        let mut lines = Vec::with_capacity(self.headers.len() + self.wrapped_lines.len());
        lines.extend_from_slice(&self.headers);
        for (line, dir) in self.wrapped_lines.iter() {
            lines.push(bidi::format_line_for_direction(
                Line::from(Span::styled(line.clone(), self.editor_style)),
                *dir,
            ));
        }
        lines
    }
}

pub(in crate::ui) struct CachedInputParagraph {
    presentation: InputPresentation,
    widget: Paragraph<'static>,
}

impl UiRuntimeState {
    pub(in crate::ui) fn input_paragraph(
        &mut self,
        app: &TuiViewModel<'_>,
        width: usize,
        bottom_form_open: bool,
        scroll_y: u16,
    ) -> &Paragraph<'static> {
        let presentation =
            input_presentation(app, width, bottom_form_open, &mut self.input_wrap_cache);
        if self
            .input_paragraph
            .as_ref()
            .is_some_and(|cached| !cached.presentation.matches(&presentation))
        {
            // Release the previous draft before styling its replacement.
            self.input_paragraph = None;
        }
        let input = self.input_paragraph.get_or_insert_with(|| {
            Box::new(CachedInputParagraph {
                widget: Paragraph::new(presentation.to_lines()),
                presentation,
            })
        });
        let border_style = input_block_border_style(app.shell_mode_active, bottom_form_open);
        input.widget = std::mem::take(&mut input.widget)
            .scroll((scroll_y, 0))
            .block(
                Block::default()
                    .borders(Borders::ALL)
                    .border_type(BorderType::Rounded)
                    .border_style(border_style),
            );
        &input.widget
    }
}

fn input_presentation(
    app: &TuiViewModel<'_>,
    max_width: usize,
    bottom_form_open: bool,
    wrap_cache: &mut InputWrapCache,
) -> InputPresentation {
    let is_rtl = app.direction.is_rtl();
    let align_chrome = |line: Line<'static>| -> Line<'static> {
        if is_rtl {
            line.alignment(Alignment::Right)
        } else {
            line
        }
    };
    let mut lines = Vec::new();

    if let Some(strip) = &app.todo_strip {
        if strip.expanded {
            let first_pending = strip
                .items
                .iter()
                .position(|entry| entry.status != "completed");
            for (index, item) in strip.items.iter().enumerate() {
                let marker = if item.status == "completed" {
                    "✓"
                } else if first_pending == Some(index) {
                    "◐"
                } else {
                    "○"
                };
                let rendered = if is_rtl {
                    let suffix = format!(" {marker}");
                    let suffix_w = UnicodeWidthStr::width(suffix.as_str());
                    if max_width == 0 {
                        String::new()
                    } else if max_width <= suffix_w {
                        truncate_from_left_to_width(&suffix, max_width)
                    } else {
                        format!(
                            "{}{suffix}",
                            truncate_to_width(&item.title, max_width - suffix_w)
                        )
                    }
                } else {
                    truncate_to_width(&format!("{marker} {}", item.title), max_width)
                };
                lines.push(align_chrome(Line::from(Span::styled(
                    rendered,
                    if item.status == "completed" {
                        Style::default().fg(Color::DarkGray)
                    } else {
                        primary_text_style()
                    },
                ))));
            }
        } else if let Some(active) = strip
            .items
            .iter()
            .find(|entry| entry.status != "completed")
            .or_else(|| strip.items.last())
        {
            let label = t!("ui.input.todo_label");
            let progress = format!("  {}/{}", strip.completed_count, strip.items.len());
            let label_w = UnicodeWidthStr::width(label.as_ref());
            let progress_w = UnicodeWidthStr::width(progress.as_str());
            let reserved = label_w.saturating_add(1).saturating_add(progress_w);
            let title = truncate_to_width(&active.title, max_width.saturating_sub(reserved));
            let summary = if is_rtl {
                let count_badge = format!("{}/{}", strip.completed_count, strip.items.len());
                if !title.is_empty() {
                    format!("{count_badge}  {title} {label}")
                } else if label_w.saturating_add(progress_w) <= max_width {
                    format!("{count_badge}  {label}")
                } else {
                    truncate_to_width(label.as_ref(), max_width)
                }
            } else if title.is_empty() {
                truncate_to_width(&format!("{label}{progress}"), max_width)
            } else {
                truncate_to_width(&format!("{label} {title}{progress}"), max_width)
            };
            lines.push(align_chrome(Line::from(Span::styled(
                summary,
                Style::default().fg(Color::Cyan),
            ))));
        }
    }

    if let Some(approval) = &app.pending_subagent_approval {
        let summary = t!(
            "ui.input.subagent_pending_approval",
            session = approval.session_title,
            tool = approval.tool_name
        )
        .into_owned();
        lines.push(align_chrome(Line::from(Span::styled(
            truncate_to_width(&summary, max_width),
            deemphasize_pending_style(
                Style::default()
                    .fg(Color::Yellow)
                    .add_modifier(Modifier::BOLD),
                bottom_form_open,
            ),
        ))));
        lines.push(align_chrome(Line::from(Span::styled(
            truncate_to_width(&approval.prompt, max_width),
            deemphasize_pending_style(Style::default().fg(Color::LightYellow), bottom_form_open),
        ))));
    }

    if !app.pending_image_paths.is_empty() {
        let count = app.pending_image_paths.len();
        let summary = format!("{}", t!("ui.pending.images.summary", count = count));
        lines.push(align_chrome(Line::from(Span::styled(
            truncate_to_width(&summary, max_width),
            deemphasize_pending_style(
                Style::default()
                    .fg(Color::Green)
                    .add_modifier(Modifier::BOLD),
                bottom_form_open,
            ),
        ))));
        lines.push(align_chrome(Line::from(Span::styled(
            summarize_pending_images(&app.pending_image_paths, max_width),
            deemphasize_pending_style(Style::default().fg(Color::Cyan), bottom_form_open),
        ))));
    }

    if !app.pending_mcp_resources.is_empty() {
        let count = app.pending_mcp_resources.len();
        let summary = format!("{}", t!("ui.pending.mcp_resources.summary", count = count));
        lines.push(align_chrome(Line::from(Span::styled(
            truncate_to_width(&summary, max_width),
            deemphasize_pending_style(
                Style::default()
                    .fg(Color::Yellow)
                    .add_modifier(Modifier::BOLD),
                bottom_form_open,
            ),
        ))));
        lines.push(align_chrome(Line::from(Span::styled(
            summarize_pending_mcp_resources(&app.pending_mcp_resources, max_width),
            deemphasize_pending_style(Style::default().fg(Color::LightYellow), bottom_form_open),
        ))));
    }

    let dir_mode = main_input_direction_mode(app);
    let editor_style = if app.composer_prediction_hint.is_some() {
        subtle_aux_text_style()
    } else {
        input_text_style(app.shell_mode_active, bottom_form_open)
    };
    InputPresentation {
        headers: lines,
        wrapped_lines: wrap_cache.wrapped_lines(displayed_input(app), max_width, dir_mode),
        editor_style,
        display_mode: bidi::bidi_display_mode(),
    }
}

pub(in crate::ui) fn pending_input_header_line_count(app: &TuiViewModel<'_>) -> usize {
    let mut lines = 0;
    if app.pending_subagent_approval.is_some() {
        lines += 2;
    }
    if !app.pending_image_paths.is_empty() {
        lines += 2;
    }
    if !app.pending_mcp_resources.is_empty() {
        lines += 2;
    }
    lines
}

pub(in crate::ui) fn format_input_cursor_diagnostics(
    input_chars: usize,
    input_cursor: usize,
    max_width: usize,
    input_cursor_row: u16,
    input_cursor_col: u16,
    visual_lines: usize,
) -> String {
    format!(
        "[input] render chars={input_chars} cursor={input_cursor} width={max_width} row={input_cursor_row} col={input_cursor_col} visual_lines={visual_lines}"
    )
}

pub(in crate::ui) fn maybe_log_input_cursor_diagnostics(
    app: &TuiViewModel<'_>,
    max_width: usize,
    input_cursor_row: u16,
    input_cursor_col: u16,
    wrap_cache: &mut InputWrapCache,
) {
    if !logging::input_debug_logging_enabled() {
        return;
    }
    let input_chars = app.input.chars().count();
    let should_log = app.input.contains('\n') || input_chars >= 48 || !app.input.is_ascii();
    if !should_log {
        return;
    }

    let dir_mode = main_input_direction_mode(app);
    let visual_lines = wrap_cache.visual_line_count(displayed_input(app), max_width, dir_mode);
    let line = format_input_cursor_diagnostics(
        input_chars,
        app.input_cursor,
        max_width,
        input_cursor_row,
        input_cursor_col,
        visual_lines,
    );

    INPUT_CURSOR_DEBUG_SIGNATURE.with(|last| {
        let mut last = last.borrow_mut();
        if last.as_deref() == Some(line.as_str()) {
            return;
        }
        logging::log_event(&line);
        *last = Some(line);
    });
}

pub(in crate::ui) fn summarize_pending_images(paths: &[String], max_width: usize) -> String {
    if max_width == 0 {
        return String::new();
    }

    let mut parts = Vec::new();
    for path in paths {
        let name = file_name_for_display(path);
        parts.push(format!("[img] {}", truncate_to_width(&name, 18)));
    }

    let mut line = String::new();
    let mut remaining = parts.len();
    for part in parts {
        let candidate = if line.is_empty() {
            part.clone()
        } else {
            format!("{}  {}", line, part)
        };
        if UnicodeWidthStr::width(candidate.as_str()) > max_width {
            break;
        }
        line = candidate;
        remaining = remaining.saturating_sub(1);
    }

    if line.is_empty() {
        return truncate_to_width("[img] …", max_width);
    }

    if remaining > 0 {
        let suffix = format!("  +{}", remaining);
        let combined = format!("{}{}", line, suffix);
        if UnicodeWidthStr::width(combined.as_str()) <= max_width {
            combined
        } else {
            truncate_to_width(&line, max_width)
        }
    } else {
        line
    }
}

pub(in crate::ui) fn summarize_pending_mcp_resources(
    resources: &[PendingMcpResource],
    max_width: usize,
) -> String {
    if max_width == 0 {
        return String::new();
    }

    let mut parts = Vec::new();
    for resource in resources {
        parts.push(format!(
            "[mcp] {}",
            truncate_to_width(&resource.short_label(), 26)
        ));
    }

    let mut line = String::new();
    let mut remaining = parts.len();
    for part in parts {
        let candidate = if line.is_empty() {
            part.clone()
        } else {
            format!("{}  {}", line, part)
        };
        if UnicodeWidthStr::width(candidate.as_str()) > max_width {
            break;
        }
        line = candidate;
        remaining = remaining.saturating_sub(1);
    }

    if line.is_empty() {
        return truncate_to_width("[mcp] …", max_width);
    }

    if remaining > 0 {
        let suffix = format!("  +{}", remaining);
        let combined = format!("{}{}", line, suffix);
        if UnicodeWidthStr::width(combined.as_str()) <= max_width {
            combined
        } else {
            truncate_to_width(&line, max_width)
        }
    } else {
        line
    }
}

pub(in crate::ui) fn file_name_for_display(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| path.to_string())
}
