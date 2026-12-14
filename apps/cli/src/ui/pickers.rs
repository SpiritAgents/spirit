use super::subagent::subagent_status_badge;
use super::*;
use crate::locale::TextDirection;
use ratatui::layout::Alignment;
use rust_i18n::t;
use unicode_segmentation::UnicodeSegmentation;

pub(in crate::ui) fn inline_picker_bounds(
    total: usize,
    selected: usize,
    max_items: usize,
) -> (usize, usize) {
    let window = max_items.max(1);
    let pivot = window / 2;
    let max_start = total.saturating_sub(window);
    let start = selected.saturating_sub(pivot).min(max_start);
    let end = (start + window).min(total);
    (start, end)
}

/// Horizontal viewport scroll start: tries to keep the selected item centered unless already scrolled to either end (same semantics as [`inline_picker_bounds`]).
pub(in crate::ui) fn horizontal_viewport_scroll_start(
    total_extent: usize,
    selected_start: usize,
    selected_extent: usize,
    viewport: usize,
) -> usize {
    if total_extent <= viewport || viewport == 0 {
        return 0;
    }
    let selected_center = selected_start.saturating_add(selected_extent / 2);
    let pivot = viewport / 2;
    let max_start = total_extent.saturating_sub(viewport);
    selected_center.saturating_sub(pivot).min(max_start)
}

pub(in crate::ui) fn inline_picker_text_style(is_selected: bool) -> Style {
    if is_selected {
        primary_text_style().add_modifier(Modifier::BOLD)
    } else {
        subtle_aux_text_style()
    }
}

pub(in crate::ui) fn inline_picker_meta_style(is_selected: bool) -> Style {
    if is_selected {
        inline_picker_text_style(true)
    } else {
        subtle_aux_text_style().add_modifier(Modifier::DIM)
    }
}

pub(in crate::ui) fn picker_selection_prefix(is_selected: bool) -> &'static str {
    if is_selected { "❯ " } else { "  " }
}

pub(in crate::ui) fn picker_selection_prefix_for_dir(
    is_selected: bool,
    direction: TextDirection,
) -> &'static str {
    if direction.is_rtl() {
        if is_selected { " ❮" } else { "  " }
    } else {
        picker_selection_prefix(is_selected)
    }
}

pub(in crate::ui) fn inline_picker_area(area: Rect) -> Rect {
    inline_picker_area_for_dir(area, TextDirection::Ltr)
}

pub(in crate::ui) fn inline_picker_area_for_dir(area: Rect, direction: TextDirection) -> Rect {
    let offset = (if area.width >= 12 { 1 } else { 0 }).min(area.width.saturating_sub(1));

    if direction.is_rtl() {
        Rect {
            x: area.x,
            y: area.y,
            width: area.width.saturating_sub(offset),
            height: area.height,
        }
    } else {
        Rect {
            x: area.x.saturating_add(offset),
            y: area.y,
            width: area.width.saturating_sub(offset),
            height: area.height,
        }
    }
}

#[cfg(test)]
pub(in crate::ui) fn draw_inline_picker(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    lines: Vec<Line<'static>>,
) {
    draw_inline_picker_with_dir(frame, area, lines, TextDirection::Ltr);
}

pub(in crate::ui) fn draw_inline_picker_with_dir(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    lines: Vec<Line<'static>>,
    direction: TextDirection,
) {
    let picker_widget = Paragraph::new(lines).wrap(Wrap { trim: false });
    frame.render_widget(Clear, area);
    frame.render_widget(picker_widget, inline_picker_area_for_dir(area, direction));
}

fn align_picker_line(line: Line<'static>, direction: TextDirection) -> Line<'static> {
    if direction.is_rtl() {
        line.alignment(Alignment::Right)
    } else {
        line
    }
}

fn truncate_styled_line_to_width(spans: Vec<Span<'static>>, max_width: usize) -> Line<'static> {
    if max_width == 0 {
        return Line::default();
    }
    let total_width: usize = spans
        .iter()
        .map(|span| UnicodeWidthStr::width(span.content.as_ref()))
        .sum();
    if total_width <= max_width {
        return Line::from(spans);
    }
    if max_width == 1 {
        let style = spans.first().map(|span| span.style).unwrap_or_default();
        return Line::from(Span::styled("…", style));
    }

    let budget = max_width - 1;
    let mut out = Vec::new();
    let mut used = 0usize;
    let mut last_style = Style::default();
    for span in spans {
        if span.content.is_empty() {
            continue;
        }
        last_style = span.style;
        let span_width = UnicodeWidthStr::width(span.content.as_ref());
        if used + span_width <= budget {
            used += span_width;
            out.push(span);
            continue;
        }
        let mut partial = String::new();
        for g in span.content.graphemes(true) {
            let g_width = UnicodeWidthStr::width(g);
            if used + g_width > budget {
                break;
            }
            partial.push_str(g);
            used += g_width;
        }
        if !partial.is_empty() {
            out.push(Span::styled(partial, span.style));
        }
        break;
    }
    out.push(Span::styled("…", last_style));
    Line::from(out)
}

fn build_picker_footer_line(
    selected: usize,
    total: usize,
    extra_hints: &[String],
    max_width: usize,
    direction: TextDirection,
) -> Line<'static> {
    let mut parts = Vec::with_capacity(extra_hints.len() + 2);
    parts.push(format!("{}/{}", selected + 1, total));
    parts.extend(extra_hints.iter().cloned());
    parts.push(t!("ui.picker.footer_hint").into_owned());
    let text = if direction.is_rtl() {
        parts.reverse();
        format!("{}  ", parts.join("  "))
    } else {
        format!("  {}", parts.join("  "))
    };
    let style = inline_picker_meta_style(false);
    align_picker_line(
        Line::from(Span::styled(truncate_to_width(&text, max_width), style)),
        direction,
    )
}

fn format_rtl_marked_label(label: &str, marker: &str, max_width: usize) -> String {
    if max_width == 0 {
        return String::new();
    }
    let marker_w = UnicodeWidthStr::width(marker);
    if max_width <= marker_w {
        return truncate_from_left_to_width(marker, max_width);
    }
    format!(
        "{}{}",
        truncate_to_width(label, max_width - marker_w),
        marker
    )
}

fn build_titled_row_with_suffix(
    prefix: &'static str,
    title: &str,
    suffix: &str,
    row_style: Style,
    meta_style: Style,
    max_width: usize,
    direction: TextDirection,
) -> Line<'static> {
    if max_width == 0 {
        return align_picker_line(Line::default(), direction);
    }
    let prefix_w = UnicodeWidthStr::width(prefix);
    if direction.is_rtl() {
        if max_width <= prefix_w {
            return align_picker_line(
                Line::from(Span::styled(
                    truncate_from_left_to_width(prefix, max_width),
                    row_style,
                )),
                direction,
            );
        }
        let trimmed_suffix = suffix.trim_start();
        let rtl_suffix = if trimmed_suffix.is_empty() {
            String::new()
        } else {
            format!("{trimmed_suffix} ")
        };
        let rtl_suffix_w = UnicodeWidthStr::width(rtl_suffix.as_str());
        let spans = if !rtl_suffix.is_empty() && max_width > prefix_w + rtl_suffix_w + 1 {
            let title_budget = max_width - prefix_w - rtl_suffix_w;
            let title_text = truncate_to_width(title, title_budget);
            vec![
                Span::styled(rtl_suffix, meta_style),
                Span::styled(title_text, row_style),
                Span::styled(prefix, row_style),
            ]
        } else {
            let title_budget = max_width - prefix_w;
            let title_text = truncate_to_width(title, title_budget);
            let title_w = UnicodeWidthStr::width(title_text.as_str());
            let remaining = title_budget.saturating_sub(title_w);
            let mut spans = Vec::with_capacity(3);
            if !trimmed_suffix.is_empty() && remaining >= 2 {
                spans.push(Span::styled(
                    format!("{} ", truncate_to_width(trimmed_suffix, remaining - 1)),
                    meta_style,
                ));
            }
            spans.push(Span::styled(title_text, row_style));
            spans.push(Span::styled(prefix, row_style));
            spans
        };
        return align_picker_line(Line::from(spans), direction);
    }

    let suffix_w = UnicodeWidthStr::width(suffix);
    let spans = if !suffix.is_empty() && max_width > prefix_w + suffix_w + 1 {
        let title_budget = max_width - prefix_w - suffix_w;
        let title_text = truncate_to_width(title, title_budget);
        vec![
            Span::styled(prefix, row_style),
            Span::styled(title_text, row_style),
            Span::styled(suffix.to_string(), meta_style),
        ]
    } else {
        vec![
            Span::styled(prefix, row_style),
            Span::styled(title.to_string(), row_style),
            Span::styled(suffix.to_string(), meta_style),
        ]
    };
    align_picker_line(truncate_styled_line_to_width(spans, max_width), direction)
}

pub(in crate::ui) fn suggestions_use_inline_picker(app: &TuiViewModel<'_>) -> bool {
    matches!(
        app.input_suggestion_kind,
        Some(InputSuggestionKind::Slash | InputSuggestionKind::FileReference)
    )
}

fn inline_suggestion_detail_line(detail: String) -> String {
    detail.trim_start().to_string()
}

pub(in crate::ui) fn build_suggestion_lines(
    app: &TuiViewModel<'_>,
    max_items: usize,
    max_width: usize,
) -> Vec<Line<'static>> {
    let default_style = subtle_aux_text_style();
    let selected_style = inline_picker_text_style(true);

    let dir = app.direction;
    match app.input_suggestion_kind {
        Some(InputSuggestionKind::Slash) => {}
        Some(InputSuggestionKind::FileReference) if app.input_suggestion_loading => {
            return vec![align_picker_line(
                Line::from(Span::styled(
                    t!("tui.file_reference.indexing").into_owned(),
                    default_style,
                )),
                dir,
            )];
        }
        Some(InputSuggestionKind::FileReference) => {}
        None => {
            return vec![align_picker_line(
                Line::from(Span::styled(
                    t!("ui.suggestion.hint.trigger").into_owned(),
                    default_style,
                )),
                dir,
            )];
        }
    }

    if app.slash_suggestions.is_empty() {
        let message = match app.input_suggestion_kind {
            Some(InputSuggestionKind::Slash) => t!("ui.suggestion.empty.slash").into_owned(),
            Some(InputSuggestionKind::FileReference) => {
                t!("ui.suggestion.empty.file_reference").into_owned()
            }
            None => t!("ui.suggestion.empty.generic").into_owned(),
        };
        return vec![align_picker_line(
            Line::from(Span::styled(message, default_style)),
            dir,
        )];
    }

    if matches!(
        app.input_suggestion_kind,
        Some(InputSuggestionKind::FileReference)
    ) {
        return build_file_reference_suggestion_lines(
            app,
            max_items,
            max_width,
            default_style,
            selected_style,
        );
    }

    let selected = app.selected_suggestion;
    let total = app.slash_suggestions.len();
    let (start, end) = inline_picker_bounds(total, selected, max_items);
    let visible_commands = &app.slash_suggestions[start..end];
    let command_column_width = visible_commands
        .iter()
        .map(|suggestion| {
            UnicodeWidthStr::width(
                format!(
                    "{}{}",
                    picker_selection_prefix_for_dir(true, dir),
                    suggestion.label
                )
                .as_str(),
            )
        })
        .max()
        .unwrap_or(0);
    let description_gap = if max_width >= 40 {
        4
    } else if max_width >= 24 {
        3
    } else {
        2
    };

    let mut lines = Vec::new();
    for (idx, suggestion) in app
        .slash_suggestions
        .iter()
        .enumerate()
        .take(end)
        .skip(start)
    {
        let is_selected = idx == selected;
        let command_style = inline_picker_text_style(is_selected);
        let summary_style = inline_picker_meta_style(is_selected);
        let marker = picker_selection_prefix_for_dir(is_selected, dir);
        let command_text = if dir.is_rtl() {
            format!("{}{}", suggestion.label, marker)
        } else {
            format!("{}{}", marker, suggestion.label)
        };
        let summary = suggestion_summary(suggestion);

        if summary.is_empty() || max_width == 0 {
            let truncated = if dir.is_rtl() {
                format_rtl_marked_label(&suggestion.label, marker, max_width)
            } else {
                truncate_to_width(&command_text, max_width)
            };
            lines.push(align_picker_line(
                Line::from(Span::styled(truncated, command_style)),
                dir,
            ));
            continue;
        }

        let command_width = UnicodeWidthStr::width(command_text.as_str());
        let summary_width = max_width.saturating_sub(command_column_width + description_gap);
        if summary_width == 0 {
            let truncated = if dir.is_rtl() {
                format_rtl_marked_label(&suggestion.label, marker, max_width)
            } else {
                truncate_to_width(&command_text, max_width)
            };
            lines.push(align_picker_line(
                Line::from(Span::styled(truncated, command_style)),
                dir,
            ));
            continue;
        }

        let spacing = command_column_width
            .saturating_sub(command_width)
            .saturating_add(description_gap);
        let summary_text = truncate_to_width(&summary, summary_width);

        let spans = if dir.is_rtl() {
            vec![
                Span::styled(summary_text, summary_style),
                Span::styled(" ".repeat(spacing), summary_style),
                Span::styled(command_text, command_style),
            ]
        } else {
            vec![
                Span::styled(command_text, command_style),
                Span::styled(" ".repeat(spacing), summary_style),
                Span::styled(summary_text, summary_style),
            ]
        };
        lines.push(align_picker_line(
            truncate_styled_line_to_width(spans, max_width),
            dir,
        ));
    }

    if total > max_items {
        lines.push(build_picker_footer_line(
            selected,
            total,
            &[],
            max_width,
            dir,
        ));
    }

    if total == 1 {
        let details = suggestion_usage_lines(&app.slash_suggestions[selected]);
        if !details.is_empty() {
            lines.push(Line::from(Span::styled("", default_style)));
            for detail in details {
                lines.push(align_picker_line(
                    Line::from(Span::styled(
                        inline_suggestion_detail_line(detail),
                        default_style,
                    )),
                    dir,
                ));
            }
        }
    }

    lines
}

pub(in crate::ui) fn build_file_reference_suggestion_lines(
    app: &TuiViewModel<'_>,
    max_items: usize,
    max_width: usize,
    default_style: Style,
    selected_style: Style,
) -> Vec<Line<'static>> {
    let dir = app.direction;
    let selected = app.selected_suggestion;
    let total = app.slash_suggestions.len();
    let (start, end) = inline_picker_bounds(total, selected, max_items);

    let mut lines = Vec::new();
    for (idx, path) in app
        .slash_suggestions
        .iter()
        .enumerate()
        .take(end)
        .skip(start)
    {
        let is_selected = idx == selected;
        let style = if is_selected {
            selected_style
        } else {
            default_style
        };
        let prefix = picker_selection_prefix_for_dir(is_selected, dir);
        let prefix_w = UnicodeWidthStr::width(prefix);
        // File paths always stay LTR and truncate from the left to keep the filename visible.
        let label = if max_width > prefix_w {
            truncate_from_left_to_width(&path.label, max_width - prefix_w)
        } else {
            String::new()
        };
        let spans = if dir.is_rtl() {
            vec![Span::styled(label, style), Span::styled(prefix, style)]
        } else {
            vec![Span::styled(prefix, style), Span::styled(label, style)]
        };
        lines.push(align_picker_line(
            truncate_styled_line_to_width(spans, max_width),
            dir,
        ));
    }

    if total > 0 {
        lines.push(build_picker_footer_line(
            selected,
            total,
            &[],
            max_width,
            dir,
        ));
    }

    lines
}

pub(in crate::ui) fn input_suggestion_title(app: &TuiViewModel<'_>) -> String {
    match app.input_suggestion_kind {
        Some(InputSuggestionKind::Slash) => t!("ui.suggestion.title.slash").into_owned(),
        Some(InputSuggestionKind::FileReference) => {
            t!("ui.suggestion.title.file_reference").into_owned()
        }
        None => t!("ui.suggestion.title.generic").into_owned(),
    }
}

pub(in crate::ui) fn suggestion_summary(suggestion: &InputSuggestion) -> String {
    if !suggestion.summary.is_empty() {
        return suggestion.summary.clone();
    }

    match suggestion.label.as_str() {
        "/help" => t!("ui.suggestion.summary.help").into_owned(),
        "/clear" => t!("ui.suggestion.summary.clear").into_owned(),
        "/new" => t!("ui.suggestion.summary.new").into_owned(),
        "/quit" | "/exit" => crate::locale::product_text("ui.suggestion.summary.quit").into_owned(),
        "/continue" => t!("ui.suggestion.summary.continue").into_owned(),
        "/loop" => t!("ui.suggestion.summary.loop").into_owned(),
        "/model" => t!("ui.suggestion.summary.model").into_owned(),
        "/compact" => t!("ui.suggestion.summary.compact").into_owned(),
        "/session" => t!("ui.suggestion.summary.sessions").into_owned(),
        "/rewind" => t!("ui.suggestion.summary.rewind").into_owned(),
        "/fork" => t!("ui.suggestion.summary.fork").into_owned(),
        "/subagent" => t!("ui.suggestion.summary.subagents").into_owned(),
        "/image" => t!("ui.suggestion.summary.image").into_owned(),
        "/mcp" => t!("ui.suggestion.summary.mcp").into_owned(),
        "/hook" => t!("ui.suggestion.summary.hooks").into_owned(),
        "/rule" => t!("ui.suggestion.summary.rules").into_owned(),
        "/skill" => t!("ui.suggestion.summary.skills").into_owned(),
        "/extension" => t!("ui.suggestion.summary.extensions").into_owned(),
        "/automation" => t!("ui.suggestion.summary.automation").into_owned(),
        "/task" => t!("ui.suggestion.summary.task").into_owned(),
        "/git" => t!("ui.suggestion.summary.git").into_owned(),
        "/log" => t!("ui.suggestion.summary.log").into_owned(),
        "/language" => t!("ui.suggestion.summary.language").into_owned(),
        "/approval" => t!("ui.suggestion.summary.approval").into_owned(),
        "/remote" => t!("ui.suggestion.summary.remote").into_owned(),
        "/tui" => t!("ui.suggestion.summary.tui").into_owned(),
        "/mode" => t!("ui.suggestion.summary.mode").into_owned(),
        "/agent" => t!("ui.suggestion.summary.agent").into_owned(),
        "/plan" => t!("ui.suggestion.summary.plan").into_owned(),
        "/ask" => t!("ui.suggestion.summary.ask").into_owned(),
        "/debug" => t!("ui.suggestion.summary.debug").into_owned(),
        "/start-implementing" => t!("ui.suggestion.summary.start_implementing").into_owned(),
        _ => String::new(),
    }
}

pub(in crate::ui) fn suggestion_usage_lines(suggestion: &InputSuggestion) -> Vec<String> {
    if !suggestion.details.is_empty() {
        let mut lines = vec![t!("ui.suggestion.usage.heading").into_owned()];
        lines.extend(
            suggestion
                .details
                .iter()
                .map(|detail| format!("    {}", detail)),
        );
        return lines;
    }

    match suggestion.label.as_str() {
        "/continue" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /continue".to_string(),
            t!("ui.suggestion.usage.continue_note").into_owned(),
        ],
        "/loop" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /loop".to_string(),
            "    /loop on".to_string(),
            "    /loop off".to_string(),
            "    /loop status".to_string(),
            t!("ui.suggestion.usage.loop_note").into_owned(),
        ],
        "/model" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /model list".to_string(),
            "    /model use <name>".to_string(),
            t!("ui.suggestion.usage.model.add_form").into_owned(),
            t!("ui.suggestion.usage.model.add_cli").into_owned(),
            "    /model remove <name>".to_string(),
        ],
        "/session" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /session".to_string(),
            "    /session load [id|title]".to_string(),
        ],
        "/rewind" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /rewind".to_string(),
            "    /rewind <index> [new_message]".to_string(),
            t!("ui.suggestion.usage.rewind.note").into_owned(),
        ],
        "/fork" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /fork".to_string(),
            t!("ui.suggestion.usage.fork.note").into_owned(),
        ],
        "/subagent" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /subagent".to_string(),
            "    /subagent list".to_string(),
            "    /subagent open <session_id>".to_string(),
            "    /subagent close".to_string(),
            t!("ui.suggestion.usage.subagents.note").into_owned(),
        ],
        "/image" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /image <path> [prompt]".to_string(),
            "    /image pick".to_string(),
            "    /image clear".to_string(),
        ],
        "/mcp" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /mcp".to_string(),
            "    /mcp list".to_string(),
            "    /mcp add".to_string(),
            "    /mcp inspect [server]".to_string(),
            "    /mcp tools [server]".to_string(),
            "    /mcp resources [server]".to_string(),
            "    /mcp prompts [server]".to_string(),
            "    /<server>_<prompt> [args_json | user_message]".to_string(),
            t!("ui.suggestion.usage.note").into_owned(),
            t!("ui.suggestion.usage.mcp_note").into_owned(),
        ],
        "/hook" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /hook".to_string(),
            "    /hook list".to_string(),
            "    /hook add".to_string(),
            t!("ui.suggestion.usage.note").into_owned(),
            t!("ui.suggestion.usage.hooks_note").into_owned(),
        ],
        "/rule" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /rule".to_string(),
        ],
        "/skill" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /skill".to_string(),
        ],
        "/extension" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /extension".to_string(),
            "    /extension marketplace".to_string(),
            "    /extension list".to_string(),
            "    /extension import <zip>".to_string(),
            "    /extension remove <id>".to_string(),
        ],
        "/automation" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /automation".to_string(),
            "    /automation list".to_string(),
            "    /automation run <id|title>".to_string(),
            "    /automation toggle <id|title> [on|off]".to_string(),
        ],
        "/task" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /task".to_string(),
            "    /task list".to_string(),
            "    /task run <key|label>".to_string(),
        ],
        "/git" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /git".to_string(),
            "    /git status".to_string(),
            "    /git worktrees".to_string(),
        ],
        "/log" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /log".to_string(),
            "    /log export".to_string(),
            "    /log session export".to_string(),
        ],
        "/language" => {
            let mut lines = vec![
                t!("ui.suggestion.usage.heading").into_owned(),
                "    /language".to_string(),
            ];
            lines.extend(
                crate::locale::supported_ui_locales()
                    .iter()
                    .map(|locale| format!("    /language {locale}")),
            );
            lines
        }
        "/approval" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /approval".to_string(),
            "    /approval default".to_string(),
            "    /approval bypass-approval".to_string(),
        ],
        "/remote" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /remote enable|disable|status|config|pair|list|rename|revoke".to_string(),
        ],
        "/tui" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /tui".to_string(),
            "    /tui inline".to_string(),
            "    /tui fullscreen".to_string(),
        ],
        "/mode" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /mode".to_string(),
            "    /mode agent".to_string(),
            "    /mode plan".to_string(),
            "    /mode ask".to_string(),
            "    /mode debug".to_string(),
            t!("ui.suggestion.usage.mode_note").into_owned(),
        ],
        "/start-implementing" => vec![
            t!("ui.suggestion.usage.heading").into_owned(),
            "    /start-implementing".to_string(),
            crate::locale::product_text("ui.suggestion.usage.start_implementing_note").into_owned(),
        ],
        _ => Vec::new(),
    }
}

pub(in crate::ui) fn build_model_picker_lines(
    app: &TuiViewModel<'_>,
    max_items: usize,
    max_width: usize,
) -> Vec<Line<'static>> {
    let models = &app.model_picker_items;
    if models.is_empty() {
        return vec![Line::from(t!("ui.picker.models.empty").into_owned())];
    }

    let selected = app.model_picker_index.min(models.len().saturating_sub(1));
    let total = models.len();
    let (start, end) = inline_picker_bounds(total, selected, max_items);

    let mut lines = Vec::new();
    for (idx, model) in models.iter().enumerate().take(end).skip(start) {
        let is_selected = idx == selected;
        let is_active = model.provider_id == app.config.active_model.provider_id
            && model.name == app.config.active_model.name;

        let mut tags = Vec::new();
        if model.instance_status == "unavailable" {
            tags.push(t!("tui.model_picker.status.unavailable").into_owned());
        }
        if model.profile_source == "unknown" {
            tags.push(t!("tui.model_picker.status.unknown").into_owned());
        }

        let mut knobs = Vec::new();
        if let Some(effort) = model.effort.as_deref() {
            knobs.push(format!("effort:{effort}"));
        }
        if let Some(thinking) = model.thinking_enabled {
            knobs.push(format!("thinking:{}", if thinking { "on" } else { "off" }));
        }
        if let Some(tier) = model.service_tier.as_deref() {
            knobs.push(format!("tier:{tier}"));
        }
        if let Some(mode) = model.mode.as_deref() {
            knobs.push(format!("mode:{mode}"));
        }

        let active_suffix = if is_active {
            t!("ui.picker.models.current_suffix").into_owned()
        } else {
            String::new()
        };
        let row_style = inline_picker_text_style(is_selected);
        let meta_style = inline_picker_meta_style(is_selected);
        let mut meta_parts = Vec::new();
        if model.display_title != model.name {
            meta_parts.push(format!("{} · {}", model.provider_label, model.name));
        } else {
            meta_parts.push(model.provider_label.clone());
        }
        if !knobs.is_empty() {
            meta_parts.push(knobs.join(", "));
        }
        let mut meta_suffix = format!(" ({})", meta_parts.join(" | "));
        if !tags.is_empty() {
            meta_suffix.push(' ');
            meta_suffix.push_str(&tags.join(" "));
        }

        let dir = app.direction;
        let prefix = picker_selection_prefix_for_dir(is_selected, dir);
        let prefix_w = UnicodeWidthStr::width(prefix);
        if dir.is_rtl() {
            if max_width == 0 {
                lines.push(align_picker_line(Line::default(), dir));
                continue;
            }
            if max_width <= prefix_w {
                lines.push(align_picker_line(
                    Line::from(Span::styled(
                        truncate_from_left_to_width(prefix, max_width),
                        row_style,
                    )),
                    dir,
                ));
                continue;
            }
            let trimmed_active = active_suffix.trim_start();
            let rtl_active = if trimmed_active.is_empty() {
                String::new()
            } else {
                format!("{trimmed_active} ")
            };
            let rtl_active_w = UnicodeWidthStr::width(rtl_active.as_str());
            let trimmed_meta = meta_suffix.trim_start();
            let mut spans = Vec::with_capacity(4);
            if !rtl_active.is_empty() && max_width > prefix_w + rtl_active_w + 1 {
                let title_budget = max_width - prefix_w - rtl_active_w;
                let title_text = truncate_to_width(&model.display_title, title_budget);
                let title_w = UnicodeWidthStr::width(title_text.as_str());
                let remaining = title_budget.saturating_sub(title_w);
                spans.push(Span::styled(rtl_active, meta_style));
                if !trimmed_meta.is_empty() && remaining >= 2 {
                    spans.push(Span::styled(
                        format!("{} ", truncate_to_width(trimmed_meta, remaining - 1)),
                        meta_style,
                    ));
                }
                spans.push(Span::styled(title_text, row_style));
                spans.push(Span::styled(prefix, row_style));
            } else {
                let title_budget = max_width - prefix_w;
                let title_text = truncate_to_width(&model.display_title, title_budget);
                let title_w = UnicodeWidthStr::width(title_text.as_str());
                let remaining = title_budget.saturating_sub(title_w);
                if !trimmed_active.is_empty() && remaining >= 2 {
                    spans.push(Span::styled(
                        format!("{} ", truncate_to_width(trimmed_active, remaining - 1)),
                        meta_style,
                    ));
                } else if !trimmed_meta.is_empty() && remaining >= 2 {
                    spans.push(Span::styled(
                        format!("{} ", truncate_to_width(trimmed_meta, remaining - 1)),
                        meta_style,
                    ));
                }
                spans.push(Span::styled(title_text, row_style));
                spans.push(Span::styled(prefix, row_style));
            }
            lines.push(align_picker_line(Line::from(spans), dir));
            continue;
        }

        let title_w = UnicodeWidthStr::width(model.display_title.as_str());
        let active_w = UnicodeWidthStr::width(active_suffix.as_str());
        let meta_w = UnicodeWidthStr::width(meta_suffix.as_str());
        let rendered_meta =
            if !active_suffix.is_empty() && prefix_w + title_w + meta_w + active_w > max_width {
                let remaining = max_width.saturating_sub(prefix_w + title_w + active_w);
                if remaining >= 2 {
                    truncate_to_width(&meta_suffix, remaining)
                } else {
                    String::new()
                }
            } else {
                meta_suffix
            };

        let spans = vec![
            Span::styled(prefix, row_style),
            Span::styled(model.display_title.clone(), row_style),
            Span::styled(rendered_meta, meta_style),
            Span::styled(active_suffix, meta_style),
        ];
        lines.push(align_picker_line(
            truncate_styled_line_to_width(spans, max_width),
            dir,
        ));
    }

    let selected_model = &models[selected];
    let mut knob_hints = Vec::new();
    if !selected_model.supported_efforts.is_empty() {
        knob_hints.push(t!("ui.picker.models.hint_effort").into_owned());
    }
    if selected_model.thinking_switchable {
        knob_hints.push(t!("ui.picker.models.hint_thinking").into_owned());
    }
    if !selected_model.supported_service_tiers.is_empty() {
        knob_hints.push(t!("ui.picker.models.hint_tier").into_owned());
    }
    if !selected_model.supported_modes.is_empty() {
        knob_hints.push(t!("ui.picker.models.hint_mode").into_owned());
    }
    lines.push(build_picker_footer_line(
        selected,
        total,
        &knob_hints,
        max_width,
        app.direction,
    ));

    if let Some(error) = selected_model
        .knobs_error
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let err_text = if app.direction.is_rtl() {
            format!("{error}  ")
        } else {
            format!("  {error}")
        };
        lines.push(align_picker_line(
            Line::from(Span::styled(
                truncate_to_width(&err_text, max_width),
                Style::default().fg(Color::Red),
            )),
            app.direction,
        ));
    }

    lines
}

pub(in crate::ui) fn build_thread_picker_lines(
    app: &TuiViewModel<'_>,
    max_items: usize,
    max_width: usize,
) -> Vec<Line<'static>> {
    if app.thread_picker_sessions.is_empty() {
        return vec![Line::from(t!("ui.picker.sessions.empty").into_owned())];
    }

    let selected = app
        .thread_picker_index
        .min(app.thread_picker_sessions.len().saturating_sub(1));
    let total = app.thread_picker_sessions.len();
    let (start, end) = inline_picker_bounds(total, selected, max_items);

    let mut lines = Vec::new();
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let locale = crate::locale::resolve_ui_locale(&app.config);
    let relative_time = crate::relative_time::RelativeTimeEngine::new(&locale);
    for (idx, session) in app
        .thread_picker_sessions
        .iter()
        .enumerate()
        .take(end)
        .skip(start)
    {
        let is_selected = idx == selected;
        let row_style = inline_picker_text_style(is_selected);
        let meta_style = inline_picker_meta_style(is_selected);
        let relative = format!(
            " {}",
            relative_time.format(session.modified_at_unix_ms, now_ms)
        );
        lines.push(build_titled_row_with_suffix(
            picker_selection_prefix_for_dir(is_selected, app.direction),
            &session.display_name,
            &relative,
            row_style,
            meta_style,
            max_width,
            app.direction,
        ));
    }

    lines.push(build_picker_footer_line(
        selected,
        total,
        &[],
        max_width,
        app.direction,
    ));
    lines
}

pub(in crate::ui) fn build_subagent_picker_lines(
    app: &TuiViewModel<'_>,
    max_items: usize,
    max_width: usize,
) -> Vec<Line<'static>> {
    if app.subagent_sessions.is_empty() {
        return vec![align_picker_line(
            Line::from(t!("ui.picker.subagents.empty").into_owned()),
            app.direction,
        )];
    }

    let selected = app
        .subagent_picker_index
        .min(app.subagent_sessions.len().saturating_sub(1));
    let total = app.subagent_sessions.len();
    let (start, end) = inline_picker_bounds(total, selected, max_items);

    let mut lines = Vec::new();
    for (idx, item) in app
        .subagent_sessions
        .iter()
        .enumerate()
        .take(end)
        .skip(start)
    {
        let is_selected = idx == selected;
        let (status_label, _) = subagent_status_badge(item.status, false);
        let row_style = inline_picker_text_style(is_selected);
        let meta_style = inline_picker_meta_style(is_selected);
        let badge = format!("  [{status_label}]");
        lines.push(build_titled_row_with_suffix(
            picker_selection_prefix_for_dir(is_selected, app.direction),
            &item.title,
            &badge,
            row_style,
            meta_style,
            max_width,
            app.direction,
        ));
    }

    lines.push(build_picker_footer_line(
        selected,
        total,
        &[],
        max_width,
        app.direction,
    ));
    lines
}

pub(crate) fn approval_level_label(level: crate::ports::ApprovalLevel) -> String {
    match level {
        crate::ports::ApprovalLevel::BypassApproval => t!("ui.footer.approval.bypass").into_owned(),
        crate::ports::ApprovalLevel::Default => t!("ui.footer.approval.default").into_owned(),
    }
}

/// Footer accent for approval levels (TUI palette; loosely aligned with Desktop).
pub(in crate::ui) fn approval_level_accent_color(
    level: crate::ports::ApprovalLevel,
) -> Option<Color> {
    match level {
        crate::ports::ApprovalLevel::BypassApproval => Some(Color::Yellow),
        crate::ports::ApprovalLevel::Default => None,
    }
}

pub(crate) fn tui_mode_label(mode: crate::ports::TuiMode) -> String {
    match mode {
        crate::ports::TuiMode::Fullscreen => t!("ui.picker.tui.fullscreen").into_owned(),
        crate::ports::TuiMode::Inline => t!("ui.picker.tui.inline").into_owned(),
    }
}

pub(crate) fn input_mode_label(mode: crate::view::MainInputMode) -> String {
    match mode {
        crate::view::MainInputMode::Agent => t!("ui.footer.mode.agent").into_owned(),
        crate::view::MainInputMode::Plan => t!("ui.footer.mode.plan").into_owned(),
        crate::view::MainInputMode::Ask => t!("ui.footer.mode.ask").into_owned(),
        crate::view::MainInputMode::Debug => t!("ui.footer.mode.debug").into_owned(),
    }
}

pub(in crate::ui) fn build_approval_picker_lines(
    app: &TuiViewModel<'_>,
    max_items: usize,
    max_width: usize,
) -> Vec<Line<'static>> {
    let options = crate::ports::ApprovalLevel::ALL;
    let selected = app
        .approval_picker_index
        .min(options.len().saturating_sub(1));
    let total = options.len();
    let (start, end) = inline_picker_bounds(total, selected, max_items);

    let mut lines = Vec::new();
    for (idx, level) in options.iter().copied().enumerate().take(end).skip(start) {
        let is_selected = idx == selected;
        let row_style = inline_picker_text_style(is_selected);
        let meta_style = inline_picker_meta_style(is_selected);
        let active_suffix = if level == app.approval_level {
            t!("ui.picker.languages.current_suffix").into_owned()
        } else {
            String::new()
        };
        lines.push(build_titled_row_with_suffix(
            picker_selection_prefix_for_dir(is_selected, app.direction),
            &approval_level_label(level),
            &active_suffix,
            row_style,
            meta_style,
            max_width,
            app.direction,
        ));
    }

    lines.push(build_picker_footer_line(
        selected,
        total,
        &[],
        max_width,
        app.direction,
    ));
    lines
}

pub(in crate::ui) fn build_tui_picker_lines(
    app: &TuiViewModel<'_>,
    max_items: usize,
    max_width: usize,
) -> Vec<Line<'static>> {
    let options = crate::ports::TuiMode::ALL;
    let selected = app.tui_picker_index.min(options.len().saturating_sub(1));
    let total = options.len();
    let (start, end) = inline_picker_bounds(total, selected, max_items);
    let current_mode = if app.inline_mode {
        crate::ports::TuiMode::Inline
    } else {
        crate::ports::TuiMode::Fullscreen
    };

    let mut lines = Vec::new();
    for (idx, mode) in options.iter().copied().enumerate().take(end).skip(start) {
        let is_selected = idx == selected;
        let row_style = inline_picker_text_style(is_selected);
        let meta_style = inline_picker_meta_style(is_selected);
        let active_suffix = if mode == current_mode {
            t!("ui.picker.languages.current_suffix").into_owned()
        } else {
            String::new()
        };
        lines.push(build_titled_row_with_suffix(
            picker_selection_prefix_for_dir(is_selected, app.direction),
            &tui_mode_label(mode),
            &active_suffix,
            row_style,
            meta_style,
            max_width,
            app.direction,
        ));
    }

    lines.push(build_picker_footer_line(
        selected,
        total,
        &[],
        max_width,
        app.direction,
    ));
    lines
}

pub(in crate::ui) fn build_mode_picker_lines(
    app: &TuiViewModel<'_>,
    max_items: usize,
    max_width: usize,
) -> Vec<Line<'static>> {
    let options = crate::view::MainInputMode::ALL;
    let selected = app.mode_picker_index.min(options.len().saturating_sub(1));
    let total = options.len();
    let (start, end) = inline_picker_bounds(total, selected, max_items);

    let mut lines = Vec::new();
    for (idx, mode) in options.iter().copied().enumerate().take(end).skip(start) {
        let is_selected = idx == selected;
        let row_style = inline_picker_text_style(is_selected);
        let meta_style = inline_picker_meta_style(is_selected);
        let active_suffix = if mode == app.input_mode {
            t!("ui.picker.languages.current_suffix").into_owned()
        } else {
            String::new()
        };
        lines.push(build_titled_row_with_suffix(
            picker_selection_prefix_for_dir(is_selected, app.direction),
            &input_mode_label(mode),
            &active_suffix,
            row_style,
            meta_style,
            max_width,
            app.direction,
        ));
    }

    lines.push(build_picker_footer_line(
        selected,
        total,
        &[],
        max_width,
        app.direction,
    ));
    lines
}

pub(in crate::ui) fn build_language_picker_lines(
    app: &TuiViewModel<'_>,
    max_items: usize,
    max_width: usize,
) -> Vec<Line<'static>> {
    let dir = app.direction;
    let locales = crate::locale::supported_ui_locales();
    let selected = app
        .language_picker_index
        .min(locales.len().saturating_sub(1));
    let total = locales.len();
    let (start, end) = inline_picker_bounds(total, selected, max_items);

    let current_locale = rust_i18n::locale().to_string();
    let mut lines = Vec::new();
    for (idx, locale_code) in locales.iter().enumerate().take(end).skip(start) {
        let is_selected = idx == selected;
        let is_active = *locale_code == current_locale.as_str();
        let active_suffix = if is_active {
            t!("ui.picker.languages.current_suffix").into_owned()
        } else {
            String::new()
        };
        let row_style = inline_picker_text_style(is_selected);
        let meta_style = inline_picker_meta_style(is_selected);
        let prefix = picker_selection_prefix_for_dir(is_selected, dir);
        let display_name = crate::locale::language_display_name(locale_code);
        if dir.is_rtl() {
            let prefix_w = UnicodeWidthStr::width(prefix);
            if max_width == 0 {
                lines.push(align_picker_line(Line::default(), dir));
                continue;
            }
            if max_width <= prefix_w {
                lines.push(align_picker_line(
                    Line::from(Span::styled(
                        truncate_from_left_to_width(prefix, max_width),
                        row_style,
                    )),
                    dir,
                ));
                continue;
            }
            let title_budget = max_width - prefix_w;
            let title_text = truncate_to_width(&display_name, title_budget);
            let title_w = UnicodeWidthStr::width(title_text.as_str());
            let remaining = title_budget.saturating_sub(title_w);
            let trimmed_active = active_suffix.trim_start();
            let meta_core = if trimmed_active.is_empty() {
                format!("({locale_code})")
            } else {
                format!("{trimmed_active} ({locale_code})")
            };
            let mut spans = Vec::with_capacity(3);
            if remaining >= 2 {
                spans.push(Span::styled(
                    format!("{} ", truncate_to_width(&meta_core, remaining - 1)),
                    meta_style,
                ));
            }
            spans.push(Span::styled(title_text, row_style));
            spans.push(Span::styled(prefix, row_style));
            lines.push(align_picker_line(Line::from(spans), dir));
            continue;
        }

        let spans = vec![
            Span::styled(prefix, row_style),
            Span::styled(display_name, row_style),
            Span::styled(format!(" ({locale_code}){active_suffix}"), meta_style),
        ];
        lines.push(align_picker_line(
            truncate_styled_line_to_width(spans, max_width),
            dir,
        ));
    }

    lines.push(build_picker_footer_line(
        selected,
        total,
        &[],
        max_width,
        dir,
    ));
    lines
}

pub(in crate::ui) fn build_image_picker_lines(
    app: &TuiViewModel<'_>,
    max_items: usize,
    max_width: usize,
) -> Vec<Line<'static>> {
    let dir = app.direction;
    if app.image_picker_files.is_empty() {
        return vec![align_picker_line(
            Line::from(t!("ui.picker.images.empty").into_owned()),
            dir,
        )];
    }

    let selected = app
        .image_picker_index
        .min(app.image_picker_files.len().saturating_sub(1));
    let total = app.image_picker_files.len();
    let (start, end) = inline_picker_bounds(total, selected, max_items);

    let mut lines = Vec::new();
    for (idx, name) in app
        .image_picker_files
        .iter()
        .enumerate()
        .take(end)
        .skip(start)
    {
        let is_selected = idx == selected;
        let row_style = inline_picker_text_style(is_selected);
        let prefix = picker_selection_prefix_for_dir(is_selected, dir);
        let prefix_w = UnicodeWidthStr::width(prefix);
        let label = if max_width > prefix_w {
            truncate_from_left_to_width(name, max_width - prefix_w)
        } else {
            String::new()
        };
        let spans = if dir.is_rtl() {
            vec![
                Span::styled(label, row_style),
                Span::styled(prefix, row_style),
            ]
        } else {
            vec![
                Span::styled(prefix, row_style),
                Span::styled(label, row_style),
            ]
        };
        lines.push(align_picker_line(
            truncate_styled_line_to_width(spans, max_width),
            dir,
        ));
    }

    lines.push(build_picker_footer_line(
        selected,
        total,
        &[],
        max_width,
        dir,
    ));
    lines
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        ports::{ApprovalLevel, SubagentSessionStatus},
        view::{InputSuggestion, ModelPickerItemView, SubagentSessionSummaryView},
    };
    use ratatui::{Terminal, backend::TestBackend};
    use std::borrow::Cow;

    fn line_plain_text(line: &Line<'_>) -> String {
        line.spans
            .iter()
            .map(|span| span.content.as_ref())
            .collect()
    }

    fn base_view_model<'a>(config: &'a crate::model_registry::AppConfig) -> TuiViewModel<'a> {
        TuiViewModel {
            input: Cow::Borrowed(""),
            input_cursor: 0,
            input_mode: MainInputMode::Agent,
            shell_mode_active: false,
            pending_image_paths: Cow::Borrowed(&[]),
            pending_mcp_resources: Cow::Borrowed(&[]),
            loop_enabled: false,
            approval_level: ApprovalLevel::Default,
            history_truncated_before: 0,
            messages: Cow::Borrowed(&[]),
            assistant_aux_by_message: Cow::Owned(std::collections::HashMap::new()),
            config: Cow::Borrowed(config),
            show_aux_details: false,
            input_suggestion_kind: None,
            input_suggestion_loading: false,
            slash_suggestions: Cow::Borrowed(&[]),
            selected_suggestion: 0,
            rewind_picker: None,
            fork_picker: None,
            model_picker_active: false,
            model_picker_index: 0,
            model_picker_items: Cow::Borrowed(&[]),
            language_picker_active: false,
            language_picker_index: 0,
            approval_picker_active: false,
            approval_picker_index: 0,
            tui_picker_active: false,
            tui_picker_index: 0,
            mode_picker_active: false,
            mode_picker_index: 0,
            thread_picker_active: false,
            thread_picker_index: 0,
            thread_picker_sessions: Cow::Borrowed(&[]),
            subagent_picker_active: false,
            subagent_picker_index: 0,
            subagent_sessions: Vec::new(),
            subagent_view: None,
            subagent_history_offset_from_bottom: 0,
            pending_subagent_approval: None,
            subagent_approval_input: None,
            image_picker_active: false,
            image_picker_index: 0,
            image_picker_files: Cow::Borrowed(&[]),
            marketplace_view: None,
            bottom_form: None,
            history_offset_from_bottom: 0,
            pending_response_active: false,
            move_background_hint_visible: false,
            pending_assistant_msg_index: None,
            pending_aux: None,
            thinking_spinner_index: 0,
            persisted_standalone_pending_aux: None,
            persisted_standalone_pending_aux_anchor: None,
            cli_ui_hooks: Cow::Borrowed(&[]),
            todo_strip: None,
            conversation_sel_anchor: None,
            conversation_sel_head: None,
            inline_mode: true,
            committed_history_messages: 0,
            committed_trailing_standalone_aux: false,
            context_usage: None,
            daemon_reconnecting: false,
            direction: crate::locale::TextDirection::Ltr,
        }
    }

    #[test]
    fn model_picker_truncates_rows_shows_knob_hints_and_surfaces_knobs_error() {
        rust_i18n::set_locale("en-US");
        let mut config = crate::model_registry::AppConfig::default();
        config.active_model.provider_id = "provider-a".to_string();
        config.active_model.name = "model-1".to_string();

        let models: Vec<ModelPickerItemView> = (1..=6)
            .map(|i| ModelPickerItemView {
                provider_id: "provider-a".to_string(),
                provider_label: "Provider Workspace Long Name".to_string(),
                name: format!("model-{i}"),
                display_title: format!("Very Long Model Display Title Number {i}"),
                instance_status: "ready".to_string(),
                unavailable_reason: None,
                profile_source: "catalog".to_string(),
                effort: Some("high".to_string()),
                supported_efforts: vec!["low".to_string(), "high".to_string()],
                thinking_enabled: Some(true),
                thinking_switchable: true,
                thinking_default_on: true,
                service_tier: Some("fast".to_string()),
                supported_service_tiers: vec!["fast".to_string()],
                mode: Some("balanced".to_string()),
                supported_modes: vec!["balanced".to_string()],
                knobs_error: (i == 5).then(|| "Invalid effort knob for profile".to_string()),
            })
            .collect();

        let mut app = base_view_model(&config);
        app.model_picker_active = true;
        app.model_picker_items = Cow::Borrowed(&models);
        app.model_picker_index = 4; // 5th item (1-based 5/6)

        let width = 44usize;
        let lines = build_model_picker_lines(&app, 5, width);
        assert_eq!(lines.len(), 7, "5 items + 1 hint + 1 knobs_error = 7 rows");
        for line in &lines {
            let text = line_plain_text(line);
            assert!(
                UnicodeWidthStr::width(text.as_str()) <= width,
                "row exceeded max_width {width}: {text:?}"
            );
        }

        // Render into a 7-row inline picker and confirm the selected item and error stay visible
        let mut terminal = Terminal::new(TestBackend::new((width + 1) as u16, 7)).unwrap();
        terminal
            .draw(|frame| {
                draw_inline_picker(frame, Rect::new(0, 0, (width + 1) as u16, 7), lines.clone());
            })
            .unwrap();
        let buffer = terminal.backend().buffer();
        let screen: String = (0..7)
            .map(|y| {
                (0..(width + 1) as u16)
                    .map(|x| buffer[(x, y)].symbol())
                    .collect::<String>()
            })
            .collect::<Vec<_>>()
            .join("\n");
        assert!(
            screen.contains("❯ "),
            "selected marker pushed off-screen: {screen}"
        );
        assert!(screen.contains("5/6"), "index/total hint missing: {screen}");
        assert!(
            screen.contains("←/→ Effort") && screen.contains("t Thinking"),
            "model knob hints missing: {screen}"
        );
        assert!(
            screen.contains("Invalid effort knob"),
            "knobs_error must be surfaced: {screen}"
        );
    }

    #[test]
    fn approval_and_tui_pickers_show_current_suffix_and_counts() {
        rust_i18n::set_locale("en-US");
        let config = crate::model_registry::AppConfig::default();
        let mut app = base_view_model(&config);
        app.approval_level = ApprovalLevel::BypassApproval;
        app.inline_mode = true;

        let approval_lines = build_approval_picker_lines(&app, 5, 60);
        let approval_text: Vec<String> = approval_lines.iter().map(line_plain_text).collect();
        assert!(
            approval_text.iter().any(|l| l.contains("(current)")),
            "approval picker should mark current level: {approval_text:?}"
        );
        assert!(
            approval_text.last().unwrap().contains("1/2"),
            "approval picker should show index/total: {approval_text:?}"
        );

        let tui_lines = build_tui_picker_lines(&app, 5, 60);
        let tui_text: Vec<String> = tui_lines.iter().map(line_plain_text).collect();
        assert!(
            tui_text
                .iter()
                .any(|l| l.contains("Inline") && l.contains("(current)")),
            "tui picker should mark current mode: {tui_text:?}"
        );
        assert!(
            tui_text.last().unwrap().contains("1/2"),
            "tui picker should show index/total: {tui_text:?}"
        );
    }

    #[test]
    fn file_reference_and_subagent_pickers_truncate_within_max_width() {
        rust_i18n::set_locale("en-US");
        let config = crate::model_registry::AppConfig::default();
        let mut app = base_view_model(&config);
        let suggestions = vec![
            InputSuggestion::simple(
                "packages/very/deeply/nested/workspace/directory/target_component.ts".to_string(),
            ),
            InputSuggestion::simple("apps/cli/src/ui/pickers.rs".to_string()),
        ];
        app.input_suggestion_kind = Some(InputSuggestionKind::FileReference);
        app.slash_suggestions = Cow::Borrowed(&suggestions);
        app.selected_suggestion = 0;

        let file_lines = build_suggestion_lines(&app, 10, 32);
        for line in &file_lines {
            let text = line_plain_text(line);
            assert!(
                UnicodeWidthStr::width(text.as_str()) <= 32,
                "file suggestion exceeded width: {text:?}"
            );
        }
        assert!(
            line_plain_text(&file_lines[0]).contains("target_component.ts"),
            "left truncation should keep filename visible: {:?}",
            line_plain_text(&file_lines[0])
        );
        assert!(line_plain_text(file_lines.last().unwrap()).contains("1/2"));

        app.subagent_sessions = vec![SubagentSessionSummaryView {
            session_id: "sub-1".to_string(),
            title: "Extremely long subagent task title that would otherwise wrap across rows"
                .to_string(),
            status: SubagentSessionStatus::Running,
            latest_message: None,
        }];
        let sub_lines = build_subagent_picker_lines(&app, 5, 36);
        for line in &sub_lines {
            let text = line_plain_text(line);
            assert!(
                UnicodeWidthStr::width(text.as_str()) <= 36,
                "subagent row exceeded width: {text:?}"
            );
        }
        assert!(
            line_plain_text(&sub_lines[0]).contains("[Running]"),
            "status badge should stay visible on truncated row: {:?}",
            line_plain_text(&sub_lines[0])
        );
    }

    #[test]
    fn rtl_inline_picker_mirrors_selection_marker_and_keeps_file_paths_ltr() {
        rust_i18n::set_locale("en-US");
        let config = crate::model_registry::AppConfig::default();
        let mut app = base_view_model(&config);
        app.direction = TextDirection::Rtl;
        app.approval_level = ApprovalLevel::BypassApproval;

        let approval_lines = build_approval_picker_lines(&app, 5, 60);
        let first_row = line_plain_text(&approval_lines[0]);
        assert!(
            first_row.ends_with(" ❮"),
            "selected RTL picker row must place ❮ on trailing right edge: {first_row:?}"
        );
        assert_eq!(approval_lines[0].alignment, Some(Alignment::Right));

        let mut terminal = Terminal::new(TestBackend::new(60, 8)).unwrap();
        terminal
            .draw(|frame| {
                draw_inline_picker_with_dir(
                    frame,
                    Rect::new(0, 0, 60, 8),
                    approval_lines.clone(),
                    TextDirection::Rtl,
                );
            })
            .unwrap();
        let buf = terminal.backend().buffer();
        let row0: String = (0..60).map(|x| buf[(x, 0)].symbol()).collect();
        let marker_x = row0
            .char_indices()
            .find(|&(_, c)| c == '❮')
            .map(|(byte_i, _)| row0[..byte_i].chars().count())
            .expect("RTL picker should render ❮ marker");
        assert!(
            marker_x >= 50,
            "RTL picker marker ❮ should sit near physical right edge (x={marker_x}): {row0:?}"
        );

        // File-reference rows keep LTR path truncation on the left while mirroring selection marker.
        let suggestions = vec![InputSuggestion::simple(
            "packages/very/deeply/nested/workspace/directory/target_component.ts".to_string(),
        )];
        app.input_suggestion_kind = Some(InputSuggestionKind::FileReference);
        app.slash_suggestions = Cow::Borrowed(&suggestions);
        app.selected_suggestion = 0;
        let file_lines = build_suggestion_lines(&app, 10, 34);
        let file_row = line_plain_text(&file_lines[0]);
        assert!(
            file_row.contains("target_component.ts") && file_row.ends_with(" ❮"),
            "RTL file suggestion must keep filename via left truncation and trailing ❮: {file_row:?}"
        );
    }

    #[test]
    fn rtl_picker_rows_preserve_marker_and_primary_title_under_narrow_widths() {
        rust_i18n::set_locale("en-US");
        let config = crate::model_registry::AppConfig::default();
        let mut app = base_view_model(&config);
        app.direction = TextDirection::Rtl;

        // 1. Non-active model row with long metadata at 42 cols preserves title and trailing ` ❮`.
        let models = vec![ModelPickerItemView {
            provider_id: "p1".to_string(),
            provider_label: "Very Long Provider Name".to_string(),
            name: "very-long-internal-model-identifier-v99".to_string(),
            display_title: "Primary Model".to_string(),
            effort: Some("high".to_string()),
            supported_efforts: vec!["high".to_string()],
            thinking_enabled: Some(true),
            thinking_switchable: true,
            ..Default::default()
        }];
        app.model_picker_items = Cow::Borrowed(&models);
        app.model_picker_index = 0;
        let model_lines = build_model_picker_lines(&app, 5, 42);
        let model_row = line_plain_text(&model_lines[0]);
        assert!(
            UnicodeWidthStr::width(model_row.as_str()) <= 42,
            "RTL model row exceeded width 42: {model_row:?}"
        );
        assert!(
            model_row.contains("Primary Model") && model_row.ends_with(" ❮"),
            "RTL non-active model row must preserve primary title and trailing ❮: {model_row:?}"
        );

        // 2. Language picker at narrow width preserves display name and trailing ` ❮`.
        app.language_picker_index = 0;
        let lang_lines = build_language_picker_lines(&app, 5, 18);
        let lang_row = line_plain_text(&lang_lines[0]);
        assert!(
            UnicodeWidthStr::width(lang_row.as_str()) <= 18,
            "RTL language row exceeded width 18: {lang_row:?}"
        );
        assert!(
            lang_row.ends_with(" ❮") && lang_row.contains("English"),
            "RTL language row must preserve language name and trailing ❮: {lang_row:?}"
        );

        // 3. `build_titled_row_with_suffix` with no leading space in suffix & narrow width.
        let titled = build_titled_row_with_suffix(
            " ❮",
            "Very Long Session Title",
            "(active)",
            inline_picker_text_style(true),
            inline_picker_meta_style(true),
            20,
            TextDirection::Rtl,
        );
        let titled_plain = line_plain_text(&titled);
        assert!(
            UnicodeWidthStr::width(titled_plain.as_str()) <= 20,
            "RTL titled row exceeded width 20: {titled_plain:?}"
        );
        assert!(
            titled_plain.ends_with(" ❮"),
            "RTL titled row must preserve trailing ❮ even when suffix lacks leading space: {titled_plain:?}"
        );

        // 4. Narrow RTL slash suggestion (no summary) preserves trailing ` ❮`.
        let slash = vec![InputSuggestion::simple(
            "/very-long-slash-command-name".to_string(),
        )];
        app.input_suggestion_kind = Some(InputSuggestionKind::Slash);
        app.slash_suggestions = Cow::Borrowed(&slash);
        app.selected_suggestion = 0;
        let slash_lines = build_suggestion_lines(&app, 5, 16);
        let slash_row = line_plain_text(&slash_lines[0]);
        assert!(
            UnicodeWidthStr::width(slash_row.as_str()) <= 16,
            "RTL slash row exceeded width 16: {slash_row:?}"
        );
        assert!(
            slash_row.ends_with(" ❮"),
            "RTL slash suggestion must preserve trailing ❮ when truncated: {slash_row:?}"
        );
    }
}
