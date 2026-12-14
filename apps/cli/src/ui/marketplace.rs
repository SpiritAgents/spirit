use super::*;
use crate::{
    bidi,
    locale::TextDirection,
    word_wrap::{LineComposer, WordWrapper},
};
use ratatui::layout::Alignment;

/// Row count of `lines` rendered with `Wrap { trim: true }` at `width`,
/// measured with the vendored WordWrapper — the repo's authoritative wrapping
/// pipeline. ratatui's `Paragraph::line_count` stays unstable-gated upstream
/// (ratatui#293); see SPIRIT-8 for adopting it once stabilized.
fn wrapped_line_count(lines: &[Line<'static>], width: u16) -> usize {
    let mut count = 0;
    for line in lines {
        let graphemes = line.styled_graphemes(Style::default()).collect::<Vec<_>>();
        let mut composer = WordWrapper::new(std::iter::once(graphemes.into_iter()), width, true);
        while composer.next_line().is_some() {
            count += 1;
        }
    }
    count
}

pub(in crate::ui) fn draw_marketplace_view(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    view: &MarketplaceViewModel,
    direction: TextDirection,
) {
    frame.render_widget(Clear, area);
    match view.step {
        crate::view::MarketplaceFlowStep::CatalogPicker => {
            draw_marketplace_catalog_picker(frame, area, view, direction);
        }
        _ => draw_marketplace_detail_page(frame, area, view, direction),
    }
}

pub(in crate::ui) fn marketplace_panel_height(
    view: &MarketplaceViewModel,
    panel_height: u16,
    panel_width: u16,
    input_height: u16,
) -> u16 {
    let available = panel_height.saturating_sub(input_height).max(8);
    match view.step {
        crate::view::MarketplaceFlowStep::CatalogPicker => {
            let half = available.saturating_add(1) / 2;
            available.min(half.max(8))
        }
        _ => {
            // The detail page hugs its content: wrap-aware overview height
            // plus a one-row gap and the borderless actions form, capped by
            // the available space.
            let content_width = inline_picker_area(Rect::new(0, 0, panel_width, 1)).width;
            let overview_lines = view
                .detail
                .as_ref()
                .map(|detail| {
                    wrapped_line_count(
                        &build_marketplace_overview_lines(
                            detail,
                            Style::default(),
                            Style::default(),
                        ),
                        content_width,
                    )
                })
                .unwrap_or(1);
            let needed = (overview_lines as u16)
                .saturating_add(1)
                .saturating_add(marketplace_detail_actions_height(view, content_width));
            available.min(needed)
        }
    }
}

/// Height of the detail page's borderless actions form: header rows (search /
/// error) plus the rendered item lines.
fn marketplace_detail_actions_height(view: &MarketplaceViewModel, width: u16) -> u16 {
    let header = slash_flow_header_height(&view.slash, view.error.as_deref());
    let items = build_slash_flow_lines(
        &view.slash,
        width.saturating_sub(1) as usize,
        view.slash.compact_items,
        TextDirection::Ltr,
    )
    .len() as u16;
    header + items
}

/// Catalog step: search line on top, the borderless source bar below it, then
/// the filtered list (matching the Desktop "search above, source bar below" order).
pub(in crate::ui) fn draw_marketplace_catalog_picker(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    view: &MarketplaceViewModel,
    direction: TextDirection,
) {
    // The source bar hides when no source tab is visible (all sources empty).
    let source_bar_height: u16 = if view.sources.is_empty() { 0 } else { 1 };
    let chunks = Layout::default()
        .direction(Direction::Vertical)
        .constraints([Constraint::Length(source_bar_height), Constraint::Min(1)])
        .split(area);

    if source_bar_height > 0 {
        // Same inset as the list body below, so the bar starts where the "❯" indicator does.
        draw_marketplace_source_bar(
            frame,
            inline_picker_area_for_dir(chunks[0], direction),
            view,
            direction,
        );
    }

    // The slash-flow body renders a plain Paragraph with no scrolling, so the
    // catalog windows its items first — same inline_picker_bounds semantics as
    // the session / slash pickers — to keep the selection visible. Catalog
    // rows are uniform three-line cards (label + summary + blank separator;
    // compact mode skips details).
    let header_height = slash_flow_header_height(&view.slash, view.error.as_deref());
    let body_height = inline_picker_area_for_dir(chunks[1], direction)
        .height
        .saturating_sub(header_height);
    let max_items = (usize::from(body_height) / 3).max(1);
    let (start, end) =
        inline_picker_bounds(view.slash.items.len(), view.slash.selected_index, max_items);
    let mut windowed = view.slash.clone();
    windowed.items = view.slash.items[start..end].to_vec();
    windowed.selected_index = view.slash.selected_index - start;
    draw_slash_flow_body(
        frame,
        inline_picker_area_for_dir(chunks[1], direction),
        &windowed,
        view.error.as_deref(),
        direction,
    );
}

/// Horizontal source bar without a border; the active source is highlighted.
/// Left/Right switches sources while the list keeps focus.
fn draw_marketplace_source_bar(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    view: &MarketplaceViewModel,
    direction: TextDirection,
) {
    let label = t!("tui.marketplace.source_bar_label").into_owned();
    let mut spans = Vec::new();
    if direction.is_rtl() {
        for (index, source) in view.sources.iter().enumerate().rev() {
            let active = index == view.active_source_index;
            spans.push(Span::styled(
                source.label.clone(),
                if active {
                    inline_picker_text_style(true)
                } else {
                    subtle_aux_text_style()
                },
            ));
            spans.push(Span::raw("  "));
        }
        spans.push(Span::styled(label, subtle_aux_text_style()));
        frame.render_widget(
            Paragraph::new(Line::from(spans).alignment(Alignment::Right)),
            area,
        );
    } else {
        spans.push(Span::styled(label, subtle_aux_text_style()));
        for (index, source) in view.sources.iter().enumerate() {
            let active = index == view.active_source_index;
            spans.push(Span::raw("  "));
            spans.push(Span::styled(
                source.label.clone(),
                if active {
                    inline_picker_text_style(true)
                } else {
                    subtle_aux_text_style()
                },
            ));
        }
        frame.render_widget(Paragraph::new(Line::from(spans)), area);
    }
}

/// Borderless detail page, matching the catalog's minimal style: overview on
/// top, a one-row gap, then the actions form. The gap keeps the actionable
/// form visually separate from the read-only info above.
pub(in crate::ui) fn draw_marketplace_detail_page(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    view: &MarketplaceViewModel,
    direction: TextDirection,
) {
    let content = inline_picker_area_for_dir(area, direction);
    let chunks = Layout::default()
        .direction(Direction::Vertical)
        .constraints([
            Constraint::Min(1),
            Constraint::Length(1),
            Constraint::Length(marketplace_detail_actions_height(view, content.width)),
        ])
        .split(content);

    render_marketplace_overview(
        frame,
        chunks[0],
        view,
        primary_text_style(),
        subtle_aux_text_style(),
        direction,
    );
    draw_slash_flow_body(
        frame,
        chunks[2],
        &view.slash,
        view.error.as_deref(),
        direction,
    );
}

/// Overview content lines of the detail page. Shared by the renderer and the
/// panel-height measurement so the two never drift.
fn build_marketplace_overview_lines(
    detail: &crate::view::MarketplaceDetailView,
    title_style: Style,
    subtle_style: Style,
) -> Vec<Line<'static>> {
    let mut lines = vec![Line::from(vec![
        Span::styled(detail.display_name.clone(), title_style),
        Span::raw("  "),
        Span::styled(format!("@{}", detail.version), subtle_style),
        Span::raw("  "),
        Span::styled(
            detail
                .installed_version
                .as_ref()
                .map(|installed| {
                    t!("tui.marketplace.installed_version", version = installed).into_owned()
                })
                .unwrap_or_else(|| t!("tui.marketplace.not_installed").into_owned()),
            primary_text_style(),
        ),
    ])];

    if !detail.description.trim().is_empty() {
        let mut description = String::new();
        if let Some(author) = detail.author.as_deref() {
            description.push_str(author);
            description.push_str(" · ");
        }
        description.push_str(&detail.description);
        lines.push(Line::from(Span::styled(description, subtle_style)));
    }

    if let Some(email) = detail
        .email
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        lines.push(Line::from(Span::styled(
            format!("email: {}", email),
            subtle_style,
        )));
    }

    if !detail.supported_hosts.is_empty() || !detail.requested_capabilities.is_empty() {
        let mut capability_spans = vec![Span::styled(
            t!("tui.marketplace.detail_capabilities_label").into_owned(),
            subtle_style,
        )];
        capability_spans.push(Span::styled(
            detail.supported_hosts.join(", "),
            conversation_body_text_style(),
        ));
        if !detail.requested_capabilities.is_empty() {
            capability_spans.push(Span::raw("  ·  "));
            capability_spans.push(Span::styled(
                detail.requested_capabilities.join(", "),
                conversation_body_text_style(),
            ));
        }
        lines.push(Line::from(capability_spans));
    }

    lines
}

pub(in crate::ui) fn render_marketplace_overview(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    view: &MarketplaceViewModel,
    title_style: Style,
    subtle_style: Style,
    direction: TextDirection,
) {
    let alignment = crate::bidi::text_direction_to_alignment(direction);
    let Some(detail) = view.detail.as_ref() else {
        frame.render_widget(
            Paragraph::new(t!("tui.marketplace.detail_not_found").into_owned())
                .alignment(alignment)
                .wrap(Wrap { trim: true }),
            area,
        );
        return;
    };

    let lines = build_marketplace_overview_lines(detail, title_style, subtle_style);
    frame.render_widget(
        Paragraph::new(lines)
            .alignment(alignment)
            .wrap(Wrap { trim: true }),
        area,
    );
}

/// Header rows of a slash flow body: the search line (plus its blank spacer)
/// and/or the error line.
fn slash_flow_header_height(flow: &crate::view::SlashFlowView, error: Option<&str>) -> u16 {
    if flow.search.is_some() {
        if error.is_some() { 3 } else { 2 }
    } else if error.is_some() {
        1
    } else {
        0
    }
}

pub(in crate::ui) fn draw_slash_flow_body(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    flow: &crate::view::SlashFlowView,
    error: Option<&str>,
    direction: TextDirection,
) {
    let is_rtl = direction.is_rtl();
    let subtle_style = subtle_aux_text_style();
    let title_style = primary_text_style();
    let header_height = slash_flow_header_height(flow, error);
    let chunks = Layout::default()
        .direction(Direction::Vertical)
        .constraints([Constraint::Length(header_height), Constraint::Min(1)])
        .split(area);

    if header_height > 0 {
        let mut header_lines = Vec::new();
        if let Some(search) = flow.search.as_ref() {
            let raw_label = t!("tui.marketplace.search_label").into_owned();
            let rendered_label = if is_rtl {
                format!(" {}", raw_label.trim_end())
            } else {
                raw_label.clone()
            };
            let max_line_width = chunks[0].width as usize;
            let label_width = UnicodeWidthStr::width(rendered_label.as_str());
            let value_budget = max_line_width.saturating_sub(label_width);
            let is_empty = search.value.is_empty();
            let displayed_value = if is_empty {
                truncate_to_width(&search.placeholder, value_budget)
            } else {
                truncate_from_left_to_width(&search.value, value_budget)
            };
            let value_style = if is_empty {
                subtle_style.add_modifier(Modifier::DIM)
            } else {
                title_style
            };
            let value_dir = bidi::detect_paragraph_direction(&displayed_value, direction);
            let value_spans = bidi::reorder_spans_for_display(
                vec![Span::styled(displayed_value.clone(), value_style)],
                value_dir,
                bidi::bidi_display_mode(),
            );
            if is_rtl {
                let mut spans = value_spans;
                spans.push(Span::styled(" ", subtle_style));
                let label_core = raw_label.trim_end().to_string();
                let label_dir = bidi::detect_paragraph_direction(&label_core, direction);
                spans.extend(bidi::reorder_spans_for_display(
                    vec![Span::styled(label_core, subtle_style)],
                    label_dir,
                    bidi::bidi_display_mode(),
                ));
                header_lines.push(Line::from(spans).alignment(Alignment::Right));
            } else {
                let mut spans = vec![Span::styled(rendered_label, subtle_style)];
                spans.extend(value_spans);
                header_lines.push(Line::from(spans));
            }
            header_lines.push(Line::from(""));
            if chunks[0].width > 0 && chunks[0].height > 0 {
                let cursor_x = if is_rtl {
                    let value_w = if is_empty {
                        0
                    } else {
                        UnicodeWidthStr::width(displayed_value.as_str())
                    };
                    let right_edge = chunks[0]
                        .x
                        .saturating_add(chunks[0].width.saturating_sub(1));
                    let from_right = label_width
                        .saturating_add(value_w)
                        .min(usize::from(u16::MAX)) as u16;
                    right_edge.saturating_sub(from_right).max(chunks[0].x)
                } else {
                    let cursor_offset = if is_empty {
                        label_width
                    } else {
                        label_width.saturating_add(UnicodeWidthStr::width(displayed_value.as_str()))
                    };
                    let max_x = chunks[0]
                        .x
                        .saturating_add(chunks[0].width.saturating_sub(1));
                    chunks[0]
                        .x
                        .saturating_add(cursor_offset.min(usize::from(u16::MAX)) as u16)
                        .min(max_x)
                };
                frame.set_cursor_position((cursor_x, chunks[0].y));
            }
        }
        if let Some(error) = error {
            let mut line = Line::from(Span::styled(
                truncate_to_width(error, chunks[0].width.saturating_sub(1) as usize),
                Style::default().fg(Color::Red),
            ));
            if is_rtl {
                line = line.alignment(Alignment::Right);
            }
            header_lines.push(line);
        }
        frame.render_widget(Paragraph::new(header_lines), chunks[0]);
    }

    let body_lines = build_slash_flow_lines(
        flow,
        chunks[1].width.saturating_sub(1) as usize,
        flow.compact_items,
        direction,
    );
    frame.render_widget(
        Paragraph::new(body_lines).wrap(Wrap { trim: false }),
        chunks[1],
    );
}

pub(in crate::ui) fn build_slash_flow_lines(
    flow: &crate::view::SlashFlowView,
    width: usize,
    compact_items: bool,
    direction: TextDirection,
) -> Vec<Line<'static>> {
    let is_rtl = direction.is_rtl();
    let align_line = |line: Line<'static>| -> Line<'static> {
        if is_rtl {
            line.alignment(Alignment::Right)
        } else {
            line
        }
    };

    if flow.items.is_empty() {
        return vec![align_line(Line::from(Span::styled(
            flow.empty_text.clone(),
            subtle_aux_text_style(),
        )))];
    }

    flow.items
        .iter()
        .enumerate()
        .flat_map(|(index, item)| {
            let is_selected = index == flow.selected_index;
            let label_style = if item.disabled {
                Style::default().fg(Color::Rgb(125, 125, 125))
            } else if is_selected {
                inline_picker_text_style(true)
            } else if item.muted {
                Style::default().fg(Color::Rgb(155, 155, 155))
            } else {
                inline_picker_text_style(false)
            };
            let marker = picker_selection_prefix_for_dir(is_selected, direction);
            let title_text = truncate_to_width(&item.label, width.saturating_sub(2));
            let title_line = if is_rtl {
                Line::from(vec![
                    Span::styled(title_text, label_style),
                    Span::styled(marker, label_style),
                ])
                .alignment(Alignment::Right)
            } else {
                Line::from(vec![
                    Span::styled(marker, label_style),
                    Span::styled(title_text, label_style),
                ])
            };
            let mut lines = vec![title_line];

            if !item.summary.trim().is_empty() {
                let summary_indent = "  ";
                let summary_width = width.saturating_sub(summary_indent.len());
                let summary_text = truncate_to_width(&item.summary, summary_width);
                let formatted = if is_rtl {
                    format!("{summary_text}{summary_indent}")
                } else {
                    format!("{summary_indent}{summary_text}")
                };
                lines.push(align_line(Line::from(Span::styled(
                    formatted,
                    if item.disabled {
                        Style::default().fg(Color::Rgb(115, 115, 115))
                    } else {
                        inline_picker_meta_style(is_selected)
                    },
                ))));
            }

            if !compact_items {
                for detail in &item.details {
                    if detail.trim().is_empty() {
                        continue;
                    }
                    let detail_text = truncate_to_width(detail, width.saturating_sub(2));
                    let formatted = if is_rtl {
                        format!("{detail_text}  ")
                    } else {
                        format!("  {detail_text}")
                    };
                    lines.push(align_line(Line::from(Span::styled(
                        formatted,
                        Style::default().fg(Color::Rgb(145, 145, 145)),
                    ))));
                }
            }

            // Multi-row items (summary / details) read as cards: separate them
            // with a blank row. Single-line action rows pack tight.
            if lines.len() > 1 {
                lines.push(Line::from(""));
            }
            lines
        })
        .collect()
}
