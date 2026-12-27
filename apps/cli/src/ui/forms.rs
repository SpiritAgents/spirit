use super::*;
use crate::{bidi, locale::TextDirection};
use ratatui::layout::Alignment;
use rust_i18n::t;
use unicode_segmentation::UnicodeSegmentation;

/// Zero-allocation equivalent of `bidi::wrap_graphemes_to_width(line, max_width).len()`.
fn count_wrap_graphemes_to_width(line: &str, max_width: usize) -> usize {
    let width = max_width.max(1);
    if line.is_empty() {
        return 1;
    }
    if line.bytes().all(|b| (0x20..=0x7e).contains(&b)) {
        return line.len() / width + 1;
    }
    let mut rows = 1usize;
    let mut col = 0usize;
    for g in line.graphemes(true) {
        let g_width = UnicodeWidthStr::width(g);
        if g_width > width {
            continue;
        }
        if g_width > 0 && col > 0 && col + g_width > width {
            rows += 1;
            col = 0;
        }
        if g_width > 0 {
            col += g_width;
        }
    }
    if col == width {
        rows += 1;
    }
    rows
}

fn count_bottom_form_footer_lines(text: &str, max_width: usize) -> usize {
    text.split('\n')
        .map(|logical| count_wrap_graphemes_to_width(logical, max_width))
        .sum::<usize>()
        .max(1)
}

fn solve_effective_scroll_from_heights(
    initial_scroll: usize,
    selected: usize,
    visible_height: usize,
    heights: &[u16],
) -> usize {
    let Some(&selected_height) = heights.last() else {
        return selected;
    };
    let mut used_height = usize::from(selected_height);
    if used_height > visible_height {
        return selected;
    }
    let mut best_scroll = selected;
    for offset in (0..heights.len() - 1).rev() {
        let needed = usize::from(heights[offset]) + 1;
        if used_height + needed > visible_height {
            break;
        }
        used_height += needed;
        best_scroll = initial_scroll + offset;
    }
    best_scroll
}

pub(in crate::ui) struct BottomFormRenderResult {
    pub(in crate::ui) cursor: Option<(u16, u16)>,
    pub(in crate::ui) scroll_offset: Option<usize>,
}

struct RulesBottomFormLayout {
    content_lines: Vec<Line<'static>>,
    field_ranges: Vec<Option<(usize, usize)>>,
    footer_lines: Vec<Line<'static>>,
}

pub(in crate::ui) fn bottom_form_content_width(panel_width: u16) -> usize {
    panel_width.saturating_sub(2).saturating_sub(4).max(1) as usize
}

pub(in crate::ui) fn bottom_form_text_inner_width(panel_width: u16) -> usize {
    bottom_form_content_width(panel_width)
        .saturating_sub(2)
        .max(1)
}

pub(in crate::ui) fn bottom_form_text_visual_line_count(
    value: &str,
    placeholder: &str,
    text_inner_w: usize,
) -> usize {
    let text = if value.is_empty() { placeholder } else { value };
    text.split('\n')
        .map(|raw_logical| {
            let logical = raw_logical.strip_suffix('\r').unwrap_or(raw_logical);
            count_wrap_graphemes_to_width(logical, text_inner_w)
        })
        .sum::<usize>()
        .max(1)
}

pub(in crate::ui) fn bottom_form_text_field_body_outer_height(
    value: &str,
    placeholder: &str,
    text_inner_w: usize,
) -> u16 {
    bottom_form_text_visual_line_count(value, placeholder, text_inner_w)
        .max(1)
        .saturating_add(2) as u16
}

pub(in crate::ui) fn bottom_form_text_field_outer_height(
    label: &str,
    help: &str,
    value: &str,
    placeholder: &str,
    field_width: usize,
    text_inner_w: usize,
) -> u16 {
    let label_height = if label.trim().is_empty() {
        0
    } else {
        count_bottom_form_footer_lines(label, field_width) as u16
    };
    let help_height = if help.trim().is_empty() {
        0
    } else {
        count_bottom_form_footer_lines(help, field_width) as u16
    };

    label_height
        .saturating_add(bottom_form_text_field_body_outer_height(
            value,
            placeholder,
            text_inner_w,
        ))
        .saturating_add(help_height)
}

fn display_text_value<'a>(value: &'a str, secret: bool) -> std::borrow::Cow<'a, str> {
    if !secret || value.is_empty() {
        return std::borrow::Cow::Borrowed(value);
    }
    let masked: String = value
        .chars()
        .map(|ch| if ch == '\n' { '\n' } else { '•' })
        .collect();
    std::borrow::Cow::Owned(masked)
}

pub(in crate::ui) fn bottom_form_field_outer_height(
    field: &BottomFormFieldView,
    field_width: usize,
    text_inner_w: usize,
) -> u16 {
    match &field.editor {
        BottomFormFieldEditorView::Section { text } => {
            count_bottom_form_footer_lines(text, field_width) as u16
        }
        BottomFormFieldEditorView::Text {
            value,
            placeholder,
            secret,
            ..
        } => {
            let display_value = display_text_value(value, *secret);
            bottom_form_text_field_outer_height(
                &field.label,
                &field.help,
                &display_value,
                placeholder,
                field_width,
                text_inner_w,
            )
        }
        BottomFormFieldEditorView::Choice { .. } => 3,
        BottomFormFieldEditorView::Checkbox { .. } => {
            let help_lines = if field.help.trim().is_empty() {
                0
            } else {
                count_bottom_form_footer_lines(&field.help, text_inner_w)
            };
            (1 + help_lines).max(1) as u16 + 2
        }
        BottomFormFieldEditorView::AskQuestion { .. } => 3,
    }
}

pub(in crate::ui) fn bottom_form_block_height(form: &BottomFormView, panel_width: u16) -> u16 {
    if matches!(
        form.kind,
        BottomFormKind::Rules | BottomFormKind::Skills | BottomFormKind::Extensions
    ) {
        return rules_bottom_form_block_height(form, panel_width);
    }
    if matches!(form.kind, BottomFormKind::AskQuestions { .. }) {
        return ask_questions_block_height(form, panel_width);
    }
    if matches!(form.kind, BottomFormKind::WorkspaceCapabilityTrust { .. }) {
        return workspace_trust_block_height(form, panel_width);
    }

    let text_inner_w = bottom_form_text_inner_width(panel_width);
    let content_w = bottom_form_content_width(panel_width);
    let fields_height = form
        .fields
        .iter()
        .map(|field| {
            u32::from(bottom_form_field_outer_height(
                field,
                content_w,
                text_inner_w,
            ))
        })
        .sum::<u32>();
    let field_gaps = form.fields.len().saturating_sub(1) as u32;
    let error_height = form
        .error_message
        .as_deref()
        .map(str::trim)
        .filter(|msg| !msg.is_empty())
        .map(|msg| bottom_form_footer_height(msg, content_w) as u32)
        .unwrap_or(0);
    let footer_gap = if form.fields.is_empty() { 0 } else { 1 };
    let footer_height = bottom_form_footer_height(&form.footer_hint, content_w) as u32;

    fields_height
        .saturating_add(field_gaps)
        .saturating_add(footer_gap)
        .saturating_add(error_height)
        .saturating_add(footer_height)
        .saturating_add(4) as u16
}

pub(in crate::ui) fn bottom_form_display_height(
    form: &BottomFormView,
    panel_width: u16,
    panel_height: u16,
    input_height: u16,
) -> u16 {
    let full_height = bottom_form_block_height(form, panel_width);
    let available = panel_height.saturating_sub(input_height).max(3);
    if matches!(form.kind, BottomFormKind::ProviderAuth { .. }) {
        return full_height.min(available);
    }
    let ratio_cap = panel_height.saturating_mul(3) / 5;
    let capped = available.min(ratio_cap.max(3));
    full_height.min(capped.max(3))
}

#[cfg(test)]
pub(in crate::ui) fn generic_bottom_form_selection_visible(
    form: &BottomFormView,
    scroll_offset: usize,
    field_width: usize,
    text_inner_w: usize,
    visible_height: usize,
) -> bool {
    let mut used_height = 0usize;
    for index in scroll_offset..form.fields.len() {
        let field_height =
            bottom_form_field_outer_height(&form.fields[index], field_width, text_inner_w) as usize;
        let needed_height = field_height + usize::from(index > scroll_offset);
        if used_height + needed_height > visible_height {
            return false;
        }
        used_height += needed_height;
        if index == form.selected_field {
            return true;
        }
    }
    false
}

pub(in crate::ui) fn generic_bottom_form_effective_scroll(
    form: &BottomFormView,
    field_width: usize,
    text_inner_w: usize,
    visible_height: usize,
) -> usize {
    if form.fields.is_empty() || visible_height == 0 {
        return 0;
    }

    let mut effective_scroll = form.scroll_offset.min(form.fields.len().saturating_sub(1));
    if form.selected_field < effective_scroll {
        effective_scroll = form.selected_field;
    }
    if effective_scroll >= form.selected_field {
        return effective_scroll;
    }
    if form.selected_field >= form.fields.len() {
        return form.selected_field;
    }

    let heights: Vec<u16> = form.fields[effective_scroll..=form.selected_field]
        .iter()
        .map(|field| bottom_form_field_outer_height(field, field_width, text_inner_w))
        .collect();
    solve_effective_scroll_from_heights(
        effective_scroll,
        form.selected_field,
        visible_height,
        &heights,
    )
}

/// Allocates a `Rect` for each visible field between `fields_limit_y` and the footer; when space is tight it **still draws** the visible part of the field
/// (`height = min(natural height, remaining height)`), avoiding leaving the whole form blank.
pub(in crate::ui) fn generic_bottom_form_visible_field_areas(
    form: &BottomFormView,
    content_area: Rect,
    fields_limit_y: u16,
    text_inner_w: usize,
    effective_scroll: usize,
) -> Vec<(usize, Rect)> {
    let mut areas = Vec::new();
    let mut field_y = content_area.y;

    for (index, field) in form.fields.iter().enumerate().skip(effective_scroll) {
        if field_y > content_area.y {
            let available_before_gap = fields_limit_y.saturating_sub(field_y);
            if available_before_gap <= 1 {
                break;
            }
            field_y = field_y.saturating_add(1);
        }

        let remaining_height = fields_limit_y.saturating_sub(field_y);
        if remaining_height == 0 {
            break;
        }

        let field_height =
            bottom_form_field_outer_height(field, content_area.width as usize, text_inner_w);
        let render_height = field_height.min(remaining_height);
        areas.push((
            index,
            Rect {
                x: content_area.x,
                y: field_y,
                width: content_area.width,
                height: render_height,
            },
        ));

        field_y = field_y.saturating_add(render_height);
        if render_height < field_height {
            break;
        }
    }

    areas
}

pub(in crate::ui) fn rules_bottom_form_block_height(
    form: &BottomFormView,
    panel_width: u16,
) -> u16 {
    let layout = build_rules_bottom_form_layout(form, bottom_form_content_width(panel_width));
    let content_height = layout.content_lines.len().max(1) as u16;
    let footer_height = layout.footer_lines.len().max(1) as u16;
    let footer_gap = if layout.content_lines.is_empty() {
        0
    } else {
        1
    };

    content_height
        .saturating_add(footer_height)
        .saturating_add(footer_gap)
        .saturating_add(4)
}

pub(in crate::ui) fn ask_questions_block_height(form: &BottomFormView, panel_width: u16) -> u16 {
    let Some(question) = ask_questions_form::current_question(form) else {
        return 8;
    };

    let content_w = bottom_form_content_width(panel_width);
    let title_text = ask_questions_title_text(form);
    let meta_height = 1u16;
    let title_height = count_bottom_form_footer_lines(&title_text, content_w) as u16;
    let row_heights = (0..ask_questions_form::question_row_count(question))
        .map(|row| ask_questions_row_block_height(question, row, content_w))
        .sum::<u16>();
    let row_gaps = ask_questions_form::question_row_count(question).saturating_sub(1) as u16;
    let rows_gap = if ask_questions_form::question_row_count(question) > 0 {
        1
    } else {
        0
    };
    let validation_gap = if ask_questions_form::validation_message(form).is_some() {
        1
    } else {
        0
    };
    let validation_height = if ask_questions_form::validation_message(form).is_some() {
        1
    } else {
        0
    };
    let tabs_gap = 1u16;
    let tabs_height = 1u16;

    meta_height
        .saturating_add(title_height)
        .saturating_add(rows_gap)
        .saturating_add(row_heights)
        .saturating_add(row_gaps)
        .saturating_add(validation_gap)
        .saturating_add(validation_height)
        .saturating_add(tabs_gap)
        .saturating_add(tabs_height)
        .saturating_add(4)
}

pub(in crate::ui) fn ask_questions_title_text(form: &BottomFormView) -> String {
    form.fields
        .get(form.selected_field.min(form.fields.len().saturating_sub(1)))
        .map(|field| field.label.clone())
        .unwrap_or_default()
}

pub(in crate::ui) fn ask_questions_row_block_height(
    question: &AskQuestionsQuestionView,
    row_index: usize,
    field_width: usize,
) -> u16 {
    let inner_width = field_width.saturating_sub(2).max(1);
    if row_index >= question.options.len() {
        return bottom_form_text_field_outer_height(
            &question.custom_input.label,
            "",
            &question.custom_input.value,
            &question.custom_input.placeholder,
            field_width,
            inner_width,
        );
    }

    if let Some(option) = question.options.get(row_index) {
        let summary_lines = option
            .summary
            .as_ref()
            .map(|summary| count_bottom_form_footer_lines(summary, inner_width))
            .unwrap_or(0);
        return (1 + summary_lines).max(1) as u16 + 2;
    }

    0
}

#[cfg(test)]
pub(in crate::ui) fn ask_questions_selection_visible(
    question: &AskQuestionsQuestionView,
    scroll_offset: usize,
    field_width: usize,
    visible_height: usize,
) -> bool {
    let mut used_height = 0usize;
    for row_index in scroll_offset..ask_questions_form::question_row_count(question) {
        let row_height = ask_questions_row_block_height(question, row_index, field_width) as usize;
        let needed = row_height + usize::from(row_index > scroll_offset);
        if used_height + needed > visible_height {
            return false;
        }
        used_height += needed;
        if row_index == question.selected_row {
            return true;
        }
    }
    false
}

pub(in crate::ui) fn ask_questions_effective_scroll(
    form: &BottomFormView,
    question: &AskQuestionsQuestionView,
    field_width: usize,
    visible_height: usize,
) -> usize {
    if visible_height == 0 {
        return 0;
    }

    let row_count = ask_questions_form::question_row_count(question);
    if row_count == 0 {
        return 0;
    }

    let mut effective_scroll = form.scroll_offset.min(row_count.saturating_sub(1));
    if ask_questions_form::submit_selected(form) {
        return effective_scroll;
    }

    if question.selected_row < effective_scroll {
        effective_scroll = question.selected_row;
    }
    if effective_scroll >= question.selected_row {
        return effective_scroll;
    }
    if question.selected_row >= row_count {
        return question.selected_row;
    }

    let heights: Vec<u16> = (effective_scroll..=question.selected_row)
        .map(|row| ask_questions_row_block_height(question, row, field_width))
        .collect();
    solve_effective_scroll_from_heights(
        effective_scroll,
        question.selected_row,
        visible_height,
        &heights,
    )
}

pub(in crate::ui) fn ask_questions_visible_row_areas(
    question: &AskQuestionsQuestionView,
    content_area: Rect,
    limit_y: u16,
    effective_scroll: usize,
) -> Vec<(usize, Rect)> {
    let mut areas = Vec::new();
    let mut row_y = content_area.y;

    for row_index in effective_scroll..ask_questions_form::question_row_count(question) {
        if row_y > content_area.y {
            let available_before_gap = limit_y.saturating_sub(row_y);
            if available_before_gap <= 1 {
                break;
            }
            row_y = row_y.saturating_add(1);
        }

        let remaining_height = limit_y.saturating_sub(row_y);
        if remaining_height == 0 {
            break;
        }

        let natural_height =
            ask_questions_row_block_height(question, row_index, content_area.width as usize);
        let render_height = natural_height.min(remaining_height);
        areas.push((
            row_index,
            Rect {
                x: content_area.x,
                y: row_y,
                width: content_area.width,
                height: render_height,
            },
        ));
        row_y = row_y.saturating_add(render_height);
        if render_height < natural_height {
            break;
        }
    }

    areas
}

pub(in crate::ui) fn draw_ask_questions_form(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    form: &BottomFormView,
    direction: TextDirection,
) -> BottomFormRenderResult {
    let alignment = bidi::text_direction_to_alignment(direction);
    let outer_border_style = patch_style_border(
        subtle_aux_text_style(),
        cli_ui_border_color(CliUiHookSlot::QuestionsPanel)
            .or(cli_ui_accent_color(CliUiHookSlot::QuestionsPanel)),
    );
    let outer_title_style = patch_style_foreground(
        subtle_aux_text_style(),
        cli_ui_foreground_color(CliUiHookSlot::QuestionsPanel),
    );
    let title = truncate_to_width(&form.title, area.width.saturating_sub(4) as usize);
    let outer_block = Block::default()
        .borders(Borders::ALL)
        .border_style(outer_border_style)
        .title(Line::from(Span::styled(title, outer_title_style)))
        .title_alignment(alignment);
    let inner_area = outer_block.inner(area);
    frame.render_widget(outer_block, area);

    let content_area = inset_rect(inner_area, 2, 1);
    if content_area.width < 3 || content_area.height == 0 {
        return BottomFormRenderResult {
            cursor: None,
            scroll_offset: Some(0),
        };
    }

    let Some(question) = ask_questions_form::current_question(form) else {
        return BottomFormRenderResult {
            cursor: None,
            scroll_offset: Some(0),
        };
    };

    let selected_question_index = form.selected_field.min(form.fields.len().saturating_sub(1));
    let answered_count = ask_questions_form::answered_question_count(form);
    let meta_text = t!(
        "form.ask_questions.meta",
        current = selected_question_index + 1,
        total = form.fields.len(),
        answered = answered_count
    )
    .into_owned();
    frame.render_widget(
        Paragraph::new(Line::from(Span::styled(meta_text, subtle_aux_text_style())))
            .alignment(alignment),
        Rect {
            x: content_area.x,
            y: content_area.y,
            width: content_area.width,
            height: 1,
        },
    );

    let validation_height = if ask_questions_form::validation_message(form).is_some() {
        1
    } else {
        0
    };
    let tabs_y = content_area
        .y
        .saturating_add(content_area.height.saturating_sub(1));
    let validation_y = tabs_y.saturating_sub(validation_height);
    let title_y = content_area.y.saturating_add(1);
    let has_rows = ask_questions_form::question_row_count(question) > 0;
    let available_above_footer = validation_y.saturating_sub(title_y);
    let max_title_height = if has_rows && available_above_footer > 4 {
        available_above_footer.saturating_sub(4)
    } else {
        available_above_footer
    };

    let title_style = patch_style_foreground(
        primary_text_style().add_modifier(Modifier::BOLD),
        cli_ui_foreground_color(CliUiHookSlot::QuestionsPanel),
    );
    let mut title_lines = build_bottom_form_footer_lines(
        ask_questions_title_text(form).as_str(),
        content_area.width as usize,
    )
    .into_iter()
    .map(|line| {
        let text = line
            .spans
            .into_iter()
            .map(|span| span.content.into_owned())
            .collect::<String>();
        Line::from(Span::styled(text, title_style))
    })
    .collect::<Vec<_>>();
    let title_height = (title_lines.len().max(1) as u16).min(max_title_height);
    if title_height > 0 {
        if title_lines.len() > title_height as usize {
            title_lines.truncate(title_height as usize);
            if let Some(last_line) = title_lines.last_mut() {
                let text = last_line
                    .spans
                    .iter()
                    .map(|span| span.content.as_ref())
                    .collect::<String>();
                let truncated = truncate_to_width(&format!("{text}…"), content_area.width as usize);
                *last_line = Line::from(Span::styled(truncated, title_style));
            }
        }
        frame.render_widget(
            Paragraph::new(title_lines).alignment(alignment),
            Rect {
                x: content_area.x,
                y: title_y,
                width: content_area.width,
                height: title_height,
            },
        );
    }

    let rows_start_y = title_y.saturating_add(title_height);
    let rows_start_y = if has_rows {
        rows_start_y.saturating_add(1)
    } else {
        rows_start_y
    };
    let rows_limit_y = validation_y;
    let visible_height = rows_limit_y.saturating_sub(rows_start_y) as usize;
    let effective_scroll =
        ask_questions_effective_scroll(form, question, content_area.width as usize, visible_height);

    let mut cursor = None;
    if visible_height > 0 {
        let rows_area = Rect {
            x: content_area.x,
            y: rows_start_y,
            width: content_area.width,
            height: rows_limit_y.saturating_sub(rows_start_y),
        };
        for (row_index, row_area) in
            ask_questions_visible_row_areas(question, rows_area, rows_limit_y, effective_scroll)
        {
            let row_selected =
                !ask_questions_form::submit_selected(form) && row_index == question.selected_row;
            let row_cursor = if let Some(option) = question.options.get(row_index) {
                draw_ask_questions_option_row_with_dir(
                    frame,
                    row_area,
                    question,
                    option,
                    row_selected,
                    direction,
                )
            } else {
                draw_bottom_form_text_field_with_dir(
                    frame,
                    row_area,
                    DrawBottomFormTextFieldParams {
                        label: &question.custom_input.label,
                        help: "",
                        value: &question.custom_input.value,
                        placeholder: &question.custom_input.placeholder,
                        cursor_chars: question.custom_input.cursor,
                        is_selected: row_selected,
                        disabled: false,
                        secret: false,
                    },
                    direction,
                )
            };
            if row_selected {
                cursor = row_cursor;
            }
        }
    }

    if let Some(message) = ask_questions_form::validation_message(form)
        && validation_y > content_area.y
    {
        frame.render_widget(
            Paragraph::new(Line::from(Span::styled(
                truncate_to_width(message, content_area.width as usize),
                Style::default().fg(Color::Red),
            )))
            .alignment(alignment),
            Rect {
                x: content_area.x,
                y: validation_y,
                width: content_area.width,
                height: 1,
            },
        );
    }

    if content_area.height >= 2 {
        frame.render_widget(
            Paragraph::new(build_ask_questions_tab_line_with_dir(
                form,
                content_area.width as usize,
                direction,
            )),
            Rect {
                x: content_area.x,
                y: tabs_y,
                width: content_area.width,
                height: 1,
            },
        );
    }

    BottomFormRenderResult {
        cursor,
        scroll_offset: Some(effective_scroll),
    }
}

pub(in crate::ui) fn workspace_trust_block_height(form: &BottomFormView, panel_width: u16) -> u16 {
    let content_w = bottom_form_content_width(panel_width);
    let mut body_lines = 0u32;
    for field in &form.fields {
        match &field.editor {
            BottomFormFieldEditorView::Section { text } => {
                let section_lines = count_bottom_form_footer_lines(text, content_w) as u32;
                let label_lines = if field.label.trim().is_empty() { 0 } else { 1 };
                body_lines = body_lines.saturating_add(section_lines + label_lines);
            }
            _ => body_lines = body_lines.saturating_add(1),
        }
    }
    let options_height = workspace_trust_form::OPTION_COUNT as u32;
    let footer_height = bottom_form_footer_height(&form.footer_hint, content_w) as u32;
    body_lines
        .saturating_add(1) // gap before options
        .saturating_add(options_height)
        .saturating_add(1) // gap before footer
        .saturating_add(footer_height)
        .saturating_add(4) as u16
}

pub(in crate::ui) fn draw_workspace_trust_form(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    form: &BottomFormView,
    direction: TextDirection,
) -> BottomFormRenderResult {
    let alignment = bidi::text_direction_to_alignment(direction);
    let outer_border_style = subtle_aux_text_style();
    let outer_title_style = subtle_aux_text_style();
    let title = truncate_to_width(&form.title, area.width.saturating_sub(4) as usize);
    let outer_block = Block::default()
        .borders(Borders::ALL)
        .border_style(outer_border_style)
        .title(Line::from(Span::styled(title, outer_title_style)))
        .title_alignment(alignment);
    let inner_area = outer_block.inner(area);
    frame.render_widget(outer_block, area);

    let content_area = inset_rect(inner_area, 2, 1);
    if content_area.width < 3 || content_area.height == 0 {
        return BottomFormRenderResult {
            cursor: None,
            scroll_offset: Some(form.scroll_offset),
        };
    }

    let footer_lines =
        build_bottom_form_footer_lines(&form.footer_hint, content_area.width as usize);
    let footer_height = footer_lines.len().max(1) as u16;
    let options_height = workspace_trust_form::OPTION_COUNT as u16;
    let options_y = content_area.y.saturating_add(
        content_area
            .height
            .saturating_sub(footer_height + 1 + options_height),
    );
    let info_height = options_y.saturating_sub(content_area.y);

    let hash_changed = matches!(
        &form.kind,
        BottomFormKind::WorkspaceCapabilityTrust {
            hash_changed: true,
            ..
        }
    );
    let mut cursor_y = content_area.y;
    let mut drawn_info_height = 0u16;
    for (field_index, field) in form.fields.iter().enumerate() {
        if drawn_info_height >= info_height {
            break;
        }
        if !field.label.trim().is_empty() && drawn_info_height < info_height {
            frame.render_widget(
                Paragraph::new(Line::from(Span::styled(
                    truncate_to_width(&field.label, content_area.width as usize),
                    primary_text_style().add_modifier(Modifier::BOLD),
                )))
                .alignment(alignment),
                Rect {
                    x: content_area.x,
                    y: cursor_y,
                    width: content_area.width,
                    height: 1,
                },
            );
            cursor_y = cursor_y.saturating_add(1);
            drawn_info_height = drawn_info_height.saturating_add(1);
        }
        if let BottomFormFieldEditorView::Section { text } = &field.editor {
            let remaining = info_height.saturating_sub(drawn_info_height);
            if remaining == 0 {
                break;
            }
            let lines = build_bottom_form_footer_lines(text, content_area.width as usize);
            let height = (lines.len().max(1) as u16).min(remaining);
            // new_form inserts the hash-changed banner as field index 1 when present.
            let is_banner = hash_changed && field_index == 1;
            let style = if is_banner {
                Style::default().fg(Color::Yellow)
            } else {
                subtle_aux_text_style()
            };
            let rendered = lines
                .into_iter()
                .take(height as usize)
                .map(|line| {
                    let content = line
                        .spans
                        .into_iter()
                        .map(|span| span.content.into_owned())
                        .collect::<String>();
                    Line::from(Span::styled(content, style))
                })
                .collect::<Vec<_>>();
            frame.render_widget(
                Paragraph::new(rendered).alignment(alignment),
                Rect {
                    x: content_area.x,
                    y: cursor_y,
                    width: content_area.width,
                    height,
                },
            );
            cursor_y = cursor_y.saturating_add(height);
            drawn_info_height = drawn_info_height.saturating_add(height);
        }
    }

    let selected = workspace_trust_form::selected_row(form);
    for index in 0..workspace_trust_form::OPTION_COUNT {
        let row_y = options_y.saturating_add(index as u16);
        if row_y >= content_area.y.saturating_add(content_area.height) {
            break;
        }
        let selected_row = index == selected;
        let label = workspace_trust_form::option_label(index);
        let prefix = picker_selection_prefix_for_dir(selected_row, direction);
        let max_w = content_area.width as usize;
        let row_text = if direction.is_rtl() {
            let prefix_w = UnicodeWidthStr::width(prefix);
            if max_w == 0 {
                String::new()
            } else if max_w <= prefix_w {
                truncate_from_left_to_width(prefix, max_w)
            } else {
                format!("{}{prefix}", truncate_to_width(&label, max_w - prefix_w))
            }
        } else {
            truncate_to_width(&format!("{prefix}{label}"), max_w)
        };
        let row_style = if selected_row {
            primary_text_style().add_modifier(Modifier::BOLD)
        } else {
            subtle_aux_text_style()
        };
        frame.render_widget(
            Paragraph::new(Line::from(Span::styled(row_text, row_style))).alignment(alignment),
            Rect {
                x: content_area.x,
                y: row_y,
                width: content_area.width,
                height: 1,
            },
        );
    }

    let footer_y = content_area
        .y
        .saturating_add(content_area.height.saturating_sub(footer_height));
    frame.render_widget(
        Paragraph::new(footer_lines).alignment(alignment),
        Rect {
            x: content_area.x,
            y: footer_y,
            width: content_area.width,
            height: footer_height,
        },
    );

    BottomFormRenderResult {
        cursor: None,
        scroll_offset: Some(form.scroll_offset),
    }
}

pub(in crate::ui) fn draw_ask_questions_option_row_with_dir(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    question: &AskQuestionsQuestionView,
    option: &AskQuestionsOptionView,
    is_selected_row: bool,
    direction: TextDirection,
) -> Option<(u16, u16)> {
    let alignment = bidi::text_direction_to_alignment(direction);
    let border_style = if option.selected || is_selected_row {
        input_block_border_style(false, false)
    } else {
        subtle_aux_text_style()
    };
    let label_style = if option.selected {
        input_text_style(false, false)
    } else if is_selected_row {
        conversation_body_text_style()
    } else {
        subtle_aux_text_style()
    };
    let block = Block::default()
        .borders(Borders::ALL)
        .border_style(border_style);
    let inner = block.inner(area);
    frame.render_widget(block, area);

    let marker = if question.allow_multiple {
        if option.selected { "[x]" } else { "[ ]" }
    } else if option.selected {
        "(x)"
    } else {
        "( )"
    };
    let row_text = if direction.is_rtl() {
        format!("{} {}", option.label, marker)
    } else {
        format!("{} {}", marker, option.label)
    };
    let mut lines = vec![Line::from(Span::styled(row_text, label_style))];
    if let Some(summary) = option
        .summary
        .as_ref()
        .filter(|value| !value.trim().is_empty())
    {
        lines.extend(build_bottom_form_footer_lines(
            summary,
            inner.width as usize,
        ));
    }
    let max_lines = usize::from(inner.height);
    if lines.len() > max_lines {
        lines.truncate(max_lines);
    }
    frame.render_widget(Paragraph::new(lines).alignment(alignment), inner);

    if is_selected_row {
        if direction.is_rtl() {
            Some((inner.x + inner.width.saturating_sub(2), inner.y))
        } else {
            Some((inner.x + 1, inner.y))
        }
    } else {
        None
    }
}

#[cfg(test)]
pub(in crate::ui) fn build_ask_questions_tab_line(
    form: &BottomFormView,
    max_width: usize,
) -> Line<'static> {
    build_ask_questions_tab_line_with_dir(form, max_width, TextDirection::Ltr)
}

pub(in crate::ui) fn build_ask_questions_tab_line_with_dir(
    form: &BottomFormView,
    max_width: usize,
    direction: TextDirection,
) -> Line<'static> {
    let selected_question = form.selected_field.min(form.fields.len().saturating_sub(1));
    let submit_is_selected = ask_questions_form::submit_selected(form);
    let submit_text = format!(" {} ", t!("form.ask_questions.submit_tab"));
    let submit_width = UnicodeWidthStr::width(submit_text.as_str());
    let submit_style = if submit_is_selected {
        conversation_body_text_style()
    } else if ask_questions_form::answered_question_count(form) == form.fields.len() {
        input_text_style(false, false)
    } else {
        subtle_aux_text_style()
    };

    struct QuestionTab {
        text: String,
        width: usize,
        style: Style,
    }

    let tabs: Vec<QuestionTab> = form
        .fields
        .iter()
        .enumerate()
        .map(|(index, field)| {
            let answered = match &field.editor {
                BottomFormFieldEditorView::AskQuestion { question } => {
                    ask_questions_form::question_answered(question)
                }
                _ => false,
            };
            let short_label = truncate_to_width(&field.label, 14);
            let text = format!(" {}:{} ", index + 1, short_label);
            let width = UnicodeWidthStr::width(text.as_str());
            let style = if !submit_is_selected && index == selected_question {
                if answered {
                    input_text_style(false, false)
                } else {
                    conversation_body_text_style()
                }
            } else if answered {
                input_text_style(false, false)
            } else {
                subtle_aux_text_style()
            };
            QuestionTab { text, width, style }
        })
        .collect();

    let mut tab_spans = Vec::new();
    let mut used_width = 0usize;
    let tabs_budget = max_width.saturating_sub(submit_width + 1);

    if !tabs.is_empty() && tabs_budget > 0 {
        let total_tabs_width: usize = tabs.iter().map(|t| t.width).sum();
        if total_tabs_width <= tabs_budget {
            if direction.is_rtl() {
                for tab in tabs.iter().rev() {
                    tab_spans.push(Span::styled(tab.text.clone(), tab.style));
                    used_width += tab.width;
                }
            } else {
                for tab in &tabs {
                    tab_spans.push(Span::styled(tab.text.clone(), tab.style));
                    used_width += tab.width;
                }
            }
        } else {
            let anchor = if submit_is_selected {
                tabs.len() - 1
            } else {
                selected_question
            };
            let window_width = |start: usize, end: usize| -> usize {
                let w: usize = tabs[start..=end].iter().map(|t| t.width).sum();
                let left_ind = if start > 0 { 2 } else { 0 };
                let right_ind = if end + 1 < tabs.len() { 2 } else { 0 };
                w + left_ind + right_ind
            };

            if window_width(anchor, anchor) <= tabs_budget {
                let mut start = anchor;
                let mut end = anchor;
                loop {
                    let mut grew = false;
                    if end + 1 < tabs.len() && window_width(start, end + 1) <= tabs_budget {
                        end += 1;
                        grew = true;
                    }
                    if start > 0 && window_width(start - 1, end) <= tabs_budget {
                        start -= 1;
                        grew = true;
                    }
                    if !grew {
                        break;
                    }
                }
                if direction.is_rtl() {
                    if end + 1 < tabs.len() {
                        tab_spans.push(Span::styled("‹ ", subtle_aux_text_style()));
                        used_width += 2;
                    }
                    for tab in tabs[start..=end].iter().rev() {
                        tab_spans.push(Span::styled(tab.text.clone(), tab.style));
                        used_width += tab.width;
                    }
                    if start > 0 {
                        tab_spans.push(Span::styled(" ›", subtle_aux_text_style()));
                        used_width += 2;
                    }
                } else {
                    if start > 0 {
                        tab_spans.push(Span::styled("‹ ", subtle_aux_text_style()));
                        used_width += 2;
                    }
                    for tab in &tabs[start..=end] {
                        tab_spans.push(Span::styled(tab.text.clone(), tab.style));
                        used_width += tab.width;
                    }
                    if end + 1 < tabs.len() {
                        tab_spans.push(Span::styled(" ›", subtle_aux_text_style()));
                        used_width += 2;
                    }
                }
            } else {
                let has_prev = anchor > 0 && tabs_budget >= 6;
                let has_next = anchor + 1 < tabs.len() && tabs_budget >= 6;
                let ind_w = usize::from(has_prev) * 2 + usize::from(has_next) * 2;
                let label_budget = tabs_budget.saturating_sub(ind_w);
                if direction.is_rtl() {
                    if has_next {
                        tab_spans.push(Span::styled("‹ ", subtle_aux_text_style()));
                        used_width += 2;
                    }
                    if label_budget > 0 {
                        let text = truncate_to_width(&tabs[anchor].text, label_budget);
                        used_width += UnicodeWidthStr::width(text.as_str());
                        tab_spans.push(Span::styled(text, tabs[anchor].style));
                    }
                    if has_prev {
                        tab_spans.push(Span::styled(" ›", subtle_aux_text_style()));
                        used_width += 2;
                    }
                } else {
                    if has_prev {
                        tab_spans.push(Span::styled("‹ ", subtle_aux_text_style()));
                        used_width += 2;
                    }
                    if label_budget > 0 {
                        let text = truncate_to_width(&tabs[anchor].text, label_budget);
                        used_width += UnicodeWidthStr::width(text.as_str());
                        tab_spans.push(Span::styled(text, tabs[anchor].style));
                    }
                    if has_next {
                        tab_spans.push(Span::styled(" ›", subtle_aux_text_style()));
                        used_width += 2;
                    }
                }
            }
        }
    }

    let remaining = max_width.saturating_sub(
        used_width + usize::from(!tab_spans.is_empty() && used_width + 1 < max_width),
    );
    let rendered_submit = if submit_width <= remaining || tab_spans.is_empty() {
        if max_width == 0 {
            String::new()
        } else if submit_width <= remaining {
            submit_text
        } else {
            truncate_to_width(&submit_text, remaining.max(1).min(max_width))
        }
    } else {
        String::new()
    };

    if direction.is_rtl() {
        let mut spans = Vec::with_capacity(tab_spans.len() + 2);
        if !rendered_submit.is_empty() {
            spans.push(Span::styled(rendered_submit, submit_style));
            if !tab_spans.is_empty() {
                spans.push(Span::styled(" ", subtle_aux_text_style()));
            }
        }
        spans.extend(tab_spans);
        Line::from(spans).alignment(Alignment::Right)
    } else {
        let mut spans = tab_spans;
        if !spans.is_empty() && !rendered_submit.is_empty() {
            spans.push(Span::styled(" ", subtle_aux_text_style()));
        }
        if !rendered_submit.is_empty() {
            spans.push(Span::styled(rendered_submit, submit_style));
        }
        Line::from(spans)
    }
}

/// Grapheme-wrapped visual rows for one logical line (no `\n`), aligned with `bidi::visual_line_cursor_stops`.
pub(in crate::ui) fn bottom_form_wrap_logical_line(line: &str, max_width: usize) -> Vec<String> {
    bidi::wrap_graphemes_to_width(line, max_width)
}

pub(in crate::ui) fn build_bottom_form_text_lines_with_dir(
    value: &str,
    placeholder: &str,
    max_width: usize,
    is_selected: bool,
    dir_mode: bidi::ParagraphDirectionMode,
) -> Vec<Line<'static>> {
    let (text, is_placeholder) = if value.is_empty() {
        (placeholder, true)
    } else {
        (value, false)
    };
    let style = if is_placeholder {
        subtle_aux_text_style()
    } else if is_selected {
        primary_text_style()
    } else {
        subtle_aux_text_style()
    };
    let placeholder_dir = match dir_mode {
        bidi::ParagraphDirectionMode::Forced(dir) | bidi::ParagraphDirectionMode::Auto(dir) => dir,
    };

    let mut lines: Vec<Line<'static>> = Vec::new();
    for raw_logical in text.split('\n') {
        let logical = raw_logical.strip_suffix('\r').unwrap_or(raw_logical);
        let para_dir = if is_placeholder {
            placeholder_dir
        } else {
            bidi::resolve_paragraph_direction(logical, dir_mode)
        };
        for v in bottom_form_wrap_logical_line(logical, max_width) {
            lines.push(bidi::format_line_for_direction(
                Line::from(Span::styled(v, style)),
                para_dir,
            ));
        }
    }
    if lines.is_empty() {
        lines.push(bidi::format_line_for_direction(
            Line::from(Span::styled(String::new(), style)),
            placeholder_dir,
        ));
    }
    lines
}

pub(in crate::ui) fn build_bottom_form_footer_lines(
    text: &str,
    max_width: usize,
) -> Vec<Line<'static>> {
    let style = subtle_aux_text_style();
    let mut lines: Vec<Line<'static>> = Vec::new();

    for logical in text.split('\n') {
        for visual in bottom_form_wrap_logical_line(logical, max_width) {
            lines.push(Line::from(Span::styled(visual, style)));
        }
    }

    if lines.is_empty() {
        lines.push(Line::from(Span::styled(String::new(), style)));
    }

    lines
}

pub(in crate::ui) fn bottom_form_footer_height(text: &str, max_width: usize) -> u16 {
    count_bottom_form_footer_lines(text, max_width) as u16
}

#[cfg(test)]
pub(in crate::ui) fn draw_bottom_form(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    form: &BottomFormView,
) -> BottomFormRenderResult {
    draw_bottom_form_with_dir(frame, area, form, TextDirection::Ltr)
}

pub(in crate::ui) fn draw_bottom_form_with_dir(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    form: &BottomFormView,
    direction: TextDirection,
) -> BottomFormRenderResult {
    if matches!(
        form.kind,
        BottomFormKind::Rules | BottomFormKind::Skills | BottomFormKind::Extensions
    ) {
        return draw_rules_bottom_form(frame, area, form, direction);
    }
    if matches!(form.kind, BottomFormKind::AskQuestions { .. }) {
        return draw_ask_questions_form(frame, area, form, direction);
    }
    if matches!(form.kind, BottomFormKind::WorkspaceCapabilityTrust { .. }) {
        return draw_workspace_trust_form(frame, area, form, direction);
    }

    let alignment = bidi::text_direction_to_alignment(direction);
    let outer_border_style = subtle_aux_text_style();
    let outer_title_style = subtle_aux_text_style();
    let title = truncate_to_width(&form.title, area.width.saturating_sub(4) as usize);
    let outer_block = Block::default()
        .borders(Borders::ALL)
        .border_style(outer_border_style)
        .title(Line::from(Span::styled(title, outer_title_style)))
        .title_alignment(alignment);
    let inner_area = outer_block.inner(area);
    frame.render_widget(outer_block, area);

    let content_area = inset_rect(inner_area, 2, 1);
    if content_area.width < 3 || content_area.height == 0 {
        return BottomFormRenderResult {
            cursor: None,
            scroll_offset: None,
        };
    }

    let text_inner_w = bottom_form_text_inner_width(area.width);
    let footer_lines =
        build_bottom_form_footer_lines(&form.footer_hint, content_area.width as usize);
    let footer_height = footer_lines.len().max(1) as u16;
    let error_lines: Vec<Line<'static>> = form
        .error_message
        .as_deref()
        .map(str::trim)
        .filter(|msg| !msg.is_empty())
        .map(|msg| {
            build_bottom_form_footer_lines(msg, content_area.width as usize)
                .into_iter()
                .map(|line| patch_line_foreground(line, Some(Color::Red)))
                .collect()
        })
        .unwrap_or_default();
    let footer_gap = if form.fields.is_empty() { 0 } else { 1 };
    let footer_y = content_area
        .y
        .saturating_add(content_area.height.saturating_sub(footer_height));
    let rendered_error_height =
        (error_lines.len() as u16).min(footer_y.saturating_sub(content_area.y));
    let error_y = footer_y.saturating_sub(rendered_error_height);
    let fields_limit_y = error_y.saturating_sub(footer_gap);
    let visible_height = fields_limit_y.saturating_sub(content_area.y) as usize;
    // The authorization instructions can include a URL taller than the terminal.
    // Scroll their wrapped rows independently while pinning the secret editor.
    let auth_form = matches!(form.kind, BottomFormKind::ProviderAuth { .. });
    let (effective_scroll, areas) = if auth_form && let Some(info) = form.fields.first() {
        let mut instructions = Rect {
            height: visible_height as u16,
            ..content_area
        };
        let mut areas = Vec::new();
        if let Some(editor) = form.fields.get(1) {
            let height =
                bottom_form_field_outer_height(editor, content_area.width as usize, text_inner_w)
                    .min(instructions.height.saturating_sub(2).max(4))
                    .min(instructions.height);
            instructions.height = instructions.height.saturating_sub(height + 1);
            areas.push((
                1,
                Rect {
                    y: fields_limit_y.saturating_sub(height),
                    height,
                    ..content_area
                },
            ));
        }
        let rows = bottom_form_field_outer_height(info, content_area.width as usize, text_inner_w);
        let scroll = form
            .scroll_offset
            .min(rows.saturating_sub(instructions.height) as usize);
        areas.push((0, instructions));
        (scroll, areas)
    } else {
        let scroll = generic_bottom_form_effective_scroll(
            form,
            content_area.width as usize,
            text_inner_w,
            visible_height,
        );
        (
            scroll,
            generic_bottom_form_visible_field_areas(
                form,
                content_area,
                fields_limit_y,
                text_inner_w,
                scroll,
            ),
        )
    };
    let mut cursor = None;
    for (index, field_area) in areas {
        let field = &form.fields[index];
        let field_cursor = match &field.editor {
            BottomFormFieldEditorView::Section { text } => {
                let offset = if auth_form { effective_scroll } else { 0 };
                draw_bottom_form_section_field(frame, field_area, text, direction, offset);
                None
            }
            BottomFormFieldEditorView::Text {
                value,
                placeholder,
                cursor,
                disabled,
                secret,
            } => draw_bottom_form_text_field_with_dir(
                frame,
                field_area,
                DrawBottomFormTextFieldParams {
                    label: &field.label,
                    help: &field.help,
                    value,
                    placeholder,
                    cursor_chars: *cursor,
                    is_selected: index == form.selected_field,
                    disabled: *disabled,
                    secret: *secret,
                },
                direction,
            ),
            BottomFormFieldEditorView::Choice { options, selected } => {
                draw_bottom_form_choice_field_with_dir(
                    frame,
                    field_area,
                    &field.label,
                    options,
                    *selected,
                    index == form.selected_field,
                    direction,
                )
            }
            BottomFormFieldEditorView::Checkbox {
                checked, disabled, ..
            } => draw_bottom_form_checkbox_field_with_dir(
                frame,
                field_area,
                &field.label,
                field.help.as_str(),
                *checked,
                *disabled,
                index == form.selected_field,
                direction,
            ),
            BottomFormFieldEditorView::AskQuestion { .. } => None,
        };

        if index == form.selected_field {
            cursor = field_cursor;
        }
    }

    if rendered_error_height > 0 {
        let error_area = Rect {
            x: content_area.x,
            y: error_y,
            width: content_area.width,
            height: rendered_error_height,
        };
        let visible_error_lines: Vec<Line<'static>> = error_lines
            .into_iter()
            .take(rendered_error_height as usize)
            .collect();
        frame.render_widget(
            Paragraph::new(visible_error_lines).alignment(alignment),
            error_area,
        );
    }

    let footer_area = Rect {
        x: content_area.x,
        y: footer_y,
        width: content_area.width,
        height: footer_height,
    };
    frame.render_widget(
        Paragraph::new(footer_lines).alignment(alignment),
        footer_area,
    );

    BottomFormRenderResult {
        cursor,
        scroll_offset: Some(effective_scroll),
    }
}

pub(in crate::ui) fn draw_rules_bottom_form(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    form: &BottomFormView,
    direction: TextDirection,
) -> BottomFormRenderResult {
    let alignment = bidi::text_direction_to_alignment(direction);
    let outer_border_style = patch_style_border(
        subtle_aux_text_style(),
        cli_ui_border_color(CliUiHookSlot::BottomForm)
            .or(cli_ui_accent_color(CliUiHookSlot::BottomForm)),
    );
    let outer_title_style = patch_style_foreground(
        subtle_aux_text_style(),
        cli_ui_foreground_color(CliUiHookSlot::BottomForm),
    );
    let title = truncate_to_width(&form.title, area.width.saturating_sub(4) as usize);
    let outer_block = Block::default()
        .borders(Borders::ALL)
        .border_style(outer_border_style)
        .title(Line::from(Span::styled(title, outer_title_style)))
        .title_alignment(alignment);
    let inner_area = outer_block.inner(area);
    frame.render_widget(outer_block, area);

    let content_area = inset_rect(inner_area, 2, 1);
    if content_area.width < 3 || content_area.height == 0 {
        return BottomFormRenderResult {
            cursor: None,
            scroll_offset: Some(0),
        };
    }

    let layout =
        build_rules_bottom_form_layout_with_dir(form, content_area.width as usize, direction);
    let footer_height = layout.footer_lines.len().max(1) as u16;
    let footer_gap = if layout.content_lines.is_empty() {
        0
    } else {
        1
    };
    let footer_y = content_area
        .y
        .saturating_add(content_area.height.saturating_sub(footer_height));
    let fields_limit_y = footer_y.saturating_sub(footer_gap);
    let visible_height = fields_limit_y.saturating_sub(content_area.y) as usize;

    if visible_height > 0 {
        let max_scroll = layout.content_lines.len().saturating_sub(visible_height);
        let mut effective_scroll = form.scroll_offset.min(max_scroll);

        if let Some(Some((selected_start, selected_end))) =
            layout.field_ranges.get(form.selected_field)
        {
            if *selected_start < effective_scroll {
                effective_scroll = *selected_start;
            } else if *selected_end >= effective_scroll.saturating_add(visible_height) {
                effective_scroll = selected_end
                    .saturating_add(1)
                    .saturating_sub(visible_height);
            }
        }

        let fields_area = Rect {
            x: content_area.x,
            y: content_area.y,
            width: content_area.width,
            height: fields_limit_y.saturating_sub(content_area.y),
        };
        let visible_lines = layout
            .content_lines
            .iter()
            .skip(effective_scroll)
            .take(visible_height)
            .cloned()
            .collect::<Vec<_>>();
        frame.render_widget(Paragraph::new(visible_lines), fields_area);

        let footer_area = Rect {
            x: content_area.x,
            y: footer_y,
            width: content_area.width,
            height: footer_height,
        };
        frame.render_widget(
            Paragraph::new(layout.footer_lines).alignment(alignment),
            footer_area,
        );

        return BottomFormRenderResult {
            cursor: None,
            scroll_offset: Some(effective_scroll),
        };
    }

    let footer_area = Rect {
        x: content_area.x,
        y: footer_y,
        width: content_area.width,
        height: footer_height,
    };
    frame.render_widget(
        Paragraph::new(layout.footer_lines).alignment(alignment),
        footer_area,
    );

    BottomFormRenderResult {
        cursor: None,
        scroll_offset: Some(0),
    }
}

fn build_rules_bottom_form_layout(
    form: &BottomFormView,
    max_width: usize,
) -> RulesBottomFormLayout {
    build_rules_bottom_form_layout_with_dir(form, max_width, TextDirection::Ltr)
}

fn build_rules_bottom_form_layout_with_dir(
    form: &BottomFormView,
    max_width: usize,
    direction: TextDirection,
) -> RulesBottomFormLayout {
    let mut content_lines = Vec::new();
    let mut field_ranges = vec![None; form.fields.len()];
    let checkbox_column_width = form
        .fields
        .iter()
        .filter_map(|field| match &field.editor {
            BottomFormFieldEditorView::Checkbox { checked, .. } => Some(UnicodeWidthStr::width(
                rules_checkbox_label_text_for_dir(&field.label, *checked, direction).as_str(),
            )),
            _ => None,
        })
        .max()
        .unwrap_or(0);

    for (index, field) in form.fields.iter().enumerate() {
        let start = content_lines.len();
        match &field.editor {
            BottomFormFieldEditorView::Section { text } => {
                let section_style = subtle_aux_text_style().add_modifier(Modifier::BOLD);
                for line in build_bottom_form_footer_lines(text, max_width) {
                    let text = line
                        .spans
                        .into_iter()
                        .map(|span| span.content.into_owned())
                        .collect::<String>();
                    let mut out_line = Line::from(Span::styled(text, section_style));
                    if direction.is_rtl() {
                        out_line = out_line.alignment(Alignment::Right);
                    }
                    content_lines.push(out_line);
                }
            }
            BottomFormFieldEditorView::Checkbox {
                checked,
                disabled,
                path,
                ..
            } => {
                content_lines.push(build_rules_checkbox_header_line_with_dir(
                    &field.label,
                    path.as_deref(),
                    *checked,
                    *disabled,
                    index == form.selected_field,
                    checkbox_column_width,
                    max_width,
                    direction,
                ));
                if !field.help.trim().is_empty() {
                    content_lines.extend(
                        build_bottom_form_footer_lines(&field.help, max_width)
                            .into_iter()
                            .map(|line| {
                                if direction.is_rtl() {
                                    line.alignment(Alignment::Right)
                                } else {
                                    line
                                }
                            }),
                    );
                }
            }
            BottomFormFieldEditorView::Text { .. }
            | BottomFormFieldEditorView::Choice { .. }
            | BottomFormFieldEditorView::AskQuestion { .. } => {}
        }

        if content_lines.len() > start {
            field_ranges[index] = Some((start, content_lines.len().saturating_sub(1)));
        }

        if index + 1 < form.fields.len() {
            content_lines.push(Line::from(Span::styled(
                String::new(),
                subtle_aux_text_style(),
            )));
        }
    }

    RulesBottomFormLayout {
        content_lines,
        field_ranges,
        footer_lines: build_bottom_form_footer_lines(&form.footer_hint, max_width),
    }
}

#[allow(clippy::too_many_arguments)]
pub(in crate::ui) fn build_rules_checkbox_header_line_with_dir(
    label: &str,
    path: Option<&str>,
    checked: bool,
    disabled: bool,
    is_selected: bool,
    checkbox_column_width: usize,
    max_width: usize,
    direction: TextDirection,
) -> Line<'static> {
    let label_style = if disabled {
        subtle_aux_text_style().add_modifier(Modifier::DIM)
    } else if is_selected {
        primary_text_style()
    } else {
        subtle_aux_text_style()
    };
    let path_style = if disabled {
        subtle_aux_text_style().add_modifier(Modifier::DIM)
    } else {
        subtle_aux_text_style()
    };
    let align = |line: Line<'static>| -> Line<'static> {
        if direction.is_rtl() {
            line.alignment(Alignment::Right)
        } else {
            line
        }
    };
    let primary_text = rules_checkbox_label_text_for_dir(label, checked, direction);

    let Some(path_text) = path.filter(|value| !value.is_empty()) else {
        return align(Line::from(Span::styled(primary_text, label_style)));
    };

    let primary_width = UnicodeWidthStr::width(primary_text.as_str());
    if max_width == 0 || primary_width >= max_width {
        return align(Line::from(Span::styled(
            truncate_to_width(&primary_text, max_width.max(1)),
            label_style,
        )));
    }

    let description_gap = if max_width >= 40 {
        4
    } else if max_width >= 24 {
        3
    } else {
        2
    };
    let base_column = checkbox_column_width.max(primary_width);
    let available_for_path = max_width.saturating_sub(base_column + description_gap);
    if available_for_path == 0 {
        return align(Line::from(Span::styled(primary_text, label_style)));
    }

    // Paths always stay LTR and truncate from the left to keep the filename visible.
    let rendered_path = truncate_from_left_to_width(path_text, available_for_path);
    let gap = base_column
        .saturating_sub(primary_width)
        .saturating_add(description_gap);

    if direction.is_rtl() {
        Line::from(vec![
            Span::styled(rendered_path, path_style),
            Span::styled(" ".repeat(gap), subtle_aux_text_style()),
            Span::styled(primary_text, label_style),
        ])
        .alignment(Alignment::Right)
    } else {
        Line::from(vec![
            Span::styled(primary_text, label_style),
            Span::styled(" ".repeat(gap), subtle_aux_text_style()),
            Span::styled(rendered_path, path_style),
        ])
    }
}

pub(in crate::ui) fn rules_checkbox_label_text_for_dir(
    label: &str,
    checked: bool,
    direction: TextDirection,
) -> String {
    let checkbox_text = if checked { "[x]" } else { "[ ]" };
    if direction.is_rtl() {
        format!("{label} {checkbox_text}")
    } else {
        format!("{checkbox_text} {label}")
    }
}

pub(in crate::ui) fn draw_bottom_form_section_field(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    text: &str,
    direction: TextDirection,
    offset: usize,
) {
    let lines = build_bottom_form_footer_lines(text, area.width as usize)
        .into_iter()
        .skip(offset)
        .map(|line| {
            patch_line_foreground(
                line,
                cli_ui_foreground_color(CliUiHookSlot::BottomFormSection),
            )
        })
        .collect::<Vec<_>>();
    let max_lines = usize::from(area.height);
    let lines: Vec<Line<'static>> = lines.into_iter().take(max_lines).collect();
    frame.render_widget(
        Paragraph::new(lines).alignment(bidi::text_direction_to_alignment(direction)),
        area,
    );
}

pub(in crate::ui) struct DrawBottomFormTextFieldParams<'a> {
    pub label: &'a str,
    pub help: &'a str,
    pub value: &'a str,
    pub placeholder: &'a str,
    pub cursor_chars: usize,
    pub is_selected: bool,
    pub disabled: bool,
    pub secret: bool,
}

#[cfg(test)]
pub(in crate::ui) fn draw_bottom_form_text_field(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    params: DrawBottomFormTextFieldParams<'_>,
) -> Option<(u16, u16)> {
    draw_bottom_form_text_field_with_dir(frame, area, params, TextDirection::Ltr)
}

pub(in crate::ui) fn draw_bottom_form_text_field_with_dir(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    params: DrawBottomFormTextFieldParams<'_>,
    direction: TextDirection,
) -> Option<(u16, u16)> {
    let alignment = bidi::text_direction_to_alignment(direction);
    let DrawBottomFormTextFieldParams {
        label,
        help,
        value,
        placeholder,
        cursor_chars,
        is_selected,
        disabled,
        secret,
    } = params;
    let display_value = display_text_value(value, secret);
    let field_dir_mode = if secret {
        bidi::ParagraphDirectionMode::Forced(TextDirection::Ltr)
    } else {
        bidi::ParagraphDirectionMode::Auto(direction)
    };
    // Remaining rows from `next_y` to the bottom of `area` must stay clear of the bottom footer (shortcut hints) and must not draw outside the area.
    let bottom_exclusive = area.y.saturating_add(area.height);
    let mut next_y = area.y;

    if !label.trim().is_empty() {
        let budget = bottom_exclusive.saturating_sub(next_y);
        if budget > 0 {
            let label_style = if is_selected {
                primary_text_style().add_modifier(Modifier::BOLD)
            } else {
                subtle_aux_text_style().add_modifier(Modifier::BOLD)
            };
            let label_lines = build_bottom_form_footer_lines(label, area.width as usize)
                .into_iter()
                .map(|line| {
                    let text = line
                        .spans
                        .into_iter()
                        .map(|span| span.content.into_owned())
                        .collect::<String>();
                    Line::from(Span::styled(text, label_style))
                })
                .collect::<Vec<_>>();
            let label_natural = label_lines.len().max(1) as u16;
            let label_height = label_natural.min(budget);
            let take_n = label_height as usize;
            let truncated: Vec<Line<'static>> = label_lines.into_iter().take(take_n).collect();
            frame.render_widget(
                Paragraph::new(truncated).alignment(alignment),
                Rect {
                    x: area.x,
                    y: next_y,
                    width: area.width,
                    height: label_height,
                },
            );
            next_y = next_y.saturating_add(label_height);
        }
    }

    let text_inner_w = area.width.saturating_sub(2).max(1) as usize;
    let body_natural =
        bottom_form_text_field_body_outer_height(&display_value, placeholder, text_inner_w);
    let body_height = body_natural.min(bottom_exclusive.saturating_sub(next_y));
    let cursor_position = if body_height > 0 {
        let body_area = Rect {
            x: area.x,
            y: next_y,
            width: area.width,
            height: body_height,
        };
        let border_style = if disabled {
            Style::default().fg(Color::DarkGray)
        } else {
            bottom_form_field_style(is_selected)
        };
        let block = Block::default()
            .borders(Borders::ALL)
            .border_style(border_style);
        let inner = block.inner(body_area);
        frame.render_widget(block, body_area);

        let lines: Vec<Line<'static>> = build_bottom_form_text_lines_with_dir(
            &display_value,
            placeholder,
            inner.width as usize,
            is_selected,
            field_dir_mode,
        );
        let max_inner_lines = usize::from(inner.height);
        let active_cursor = if is_selected && !disabled && inner.height > 0 && inner.width > 0 {
            Some(wrapped_text_cursor_position_with_dir(
                &display_value,
                cursor_chars,
                inner.width as usize,
                field_dir_mode,
            ))
        } else {
            None
        };
        let scroll_top = if let Some((cursor_row, _)) = active_cursor
            && max_inner_lines > 0
        {
            let max_scroll = lines.len().saturating_sub(max_inner_lines);
            cursor_row
                .saturating_add(1)
                .saturating_sub(max_inner_lines)
                .min(max_scroll)
        } else {
            0
        };
        let visible_lines: Vec<Line<'static>> = lines
            .into_iter()
            .skip(scroll_top)
            .take(max_inner_lines)
            .collect();
        frame.render_widget(Paragraph::new(visible_lines), inner);
        next_y = next_y.saturating_add(body_height);

        active_cursor.map(|(cursor_row, cursor_col)| {
            let visible_row = cursor_row
                .saturating_sub(scroll_top)
                .min(max_inner_lines.saturating_sub(1));
            let visible_col = cursor_col.min(inner.width.saturating_sub(1) as usize);
            (inner.x + visible_col as u16, inner.y + visible_row as u16)
        })
    } else {
        None
    };

    if !help.trim().is_empty() {
        let budget = bottom_exclusive.saturating_sub(next_y);
        if budget > 0 {
            let help_lines = build_bottom_form_footer_lines(help, area.width as usize);
            let help_natural = help_lines.len().max(1) as u16;
            let help_height = help_natural.min(budget);
            let truncated: Vec<Line<'static>> =
                help_lines.into_iter().take(help_height as usize).collect();
            frame.render_widget(
                Paragraph::new(truncated).alignment(alignment),
                Rect {
                    x: area.x,
                    y: next_y,
                    width: area.width,
                    height: help_height,
                },
            );
        }
    }

    cursor_position
}

#[cfg(test)]
pub(in crate::ui) fn draw_bottom_form_choice_field(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    label: &str,
    options: &[String],
    selected: usize,
    is_selected: bool,
) -> Option<(u16, u16)> {
    draw_bottom_form_choice_field_with_dir(
        frame,
        area,
        label,
        options,
        selected,
        is_selected,
        TextDirection::Ltr,
    )
}

pub(in crate::ui) fn draw_bottom_form_choice_field_with_dir(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    label: &str,
    options: &[String],
    selected: usize,
    is_selected: bool,
    direction: TextDirection,
) -> Option<(u16, u16)> {
    let is_rtl = direction.is_rtl();
    let alignment = bidi::text_direction_to_alignment(direction);
    let block = Block::default()
        .borders(Borders::ALL)
        .border_style(bottom_form_field_style(is_selected));
    let inner = block.inner(area);
    frame.render_widget(block, area);

    if options.is_empty() {
        let label_prefix = if is_rtl {
            format!("  {}", label)
        } else {
            format!("{}  ", label)
        };
        frame.render_widget(
            Paragraph::new(Line::from(Span::styled(
                label_prefix,
                subtle_aux_text_style(),
            )))
            .alignment(alignment),
            inner,
        );
        return None;
    }

    let label_text = if is_rtl {
        format!("  {}", label)
    } else {
        format!("{}  ", label)
    };
    let label_width = UnicodeWidthStr::width(label_text.as_str());
    let options_viewport_width = (inner.width as usize).saturating_sub(label_width);
    let safe_selected = selected.min(options.len().saturating_sub(1));

    const OPTION_GAP: &str = "   ";
    let gap_width = UnicodeWidthStr::width(OPTION_GAP);
    let mut option_runs = Vec::with_capacity(options.len() * 2);
    let mut option_segments: Vec<(usize, usize)> = vec![(0, 0); options.len()];
    let mut cursor = 0usize;

    let visual_indices: Vec<usize> = if is_rtl {
        (0..options.len()).rev().collect()
    } else {
        (0..options.len()).collect()
    };

    for (visual_pos, index) in visual_indices.into_iter().enumerate() {
        if visual_pos > 0 {
            option_runs.push((OPTION_GAP.to_string(), subtle_aux_text_style()));
            cursor = cursor.saturating_add(gap_width);
        }

        let option = &options[index];
        let option_style = if is_selected && index == safe_selected {
            primary_text_style()
        } else {
            subtle_aux_text_style()
        };
        let width = UnicodeWidthStr::width(option.as_str());
        option_segments[index] = (cursor, width);
        option_runs.push((option.clone(), option_style));
        cursor = cursor.saturating_add(width);
    }

    let total_options_width = cursor;
    let (selected_start, selected_width) = option_segments[safe_selected];
    let scroll_start = horizontal_viewport_scroll_start(
        total_options_width,
        selected_start,
        selected_width,
        options_viewport_width,
    );
    let visible_option_spans =
        slice_styled_runs_from_display_column(&option_runs, scroll_start, options_viewport_width);

    if is_rtl {
        let visible_options_width: usize = visible_option_spans
            .iter()
            .map(|s| UnicodeWidthStr::width(s.content.as_ref()))
            .sum();
        let mut spans = visible_option_spans;
        spans.push(Span::styled(label_text, subtle_aux_text_style()));
        frame.render_widget(
            Paragraph::new(Line::from(spans).alignment(Alignment::Right)),
            inner,
        );

        if is_selected {
            let total_line_w = visible_options_width.saturating_add(label_width);
            let align_offset = (inner.width as usize).saturating_sub(total_line_w);
            let cursor_col =
                align_offset.saturating_add(selected_start.saturating_sub(scroll_start));
            Some((
                inner.x + cursor_col.min(inner.width.saturating_sub(1) as usize) as u16,
                inner.y,
            ))
        } else {
            None
        }
    } else {
        let mut spans = vec![Span::styled(label_text, subtle_aux_text_style())];
        spans.extend(visible_option_spans);
        frame.render_widget(Paragraph::new(Line::from(spans)), inner);

        if is_selected {
            let cursor_col =
                label_width.saturating_add(selected_start.saturating_sub(scroll_start));
            Some((
                inner.x + cursor_col.min(inner.width.saturating_sub(1) as usize) as u16,
                inner.y,
            ))
        } else {
            None
        }
    }
}

#[cfg(test)]
pub(in crate::ui) fn draw_bottom_form_checkbox_field(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    label: &str,
    help: &str,
    checked: bool,
    disabled: bool,
    is_selected: bool,
) -> Option<(u16, u16)> {
    draw_bottom_form_checkbox_field_with_dir(
        frame,
        area,
        label,
        help,
        checked,
        disabled,
        is_selected,
        TextDirection::Ltr,
    )
}

#[allow(clippy::too_many_arguments)]
pub(in crate::ui) fn draw_bottom_form_checkbox_field_with_dir(
    frame: &mut ratatui::Frame<'_>,
    area: Rect,
    label: &str,
    help: &str,
    checked: bool,
    disabled: bool,
    is_selected: bool,
    direction: TextDirection,
) -> Option<(u16, u16)> {
    let alignment = bidi::text_direction_to_alignment(direction);
    let block = Block::default()
        .borders(Borders::ALL)
        .border_style(bottom_form_field_style(is_selected));
    let inner = block.inner(area);
    frame.render_widget(block, area);

    let checkbox_text = if checked { "[x]" } else { "[ ]" };
    let checkbox_style = if disabled {
        subtle_aux_text_style().add_modifier(Modifier::DIM)
    } else if is_selected {
        primary_text_style()
    } else {
        subtle_aux_text_style()
    };
    let row_text = if direction.is_rtl() {
        format!("{label} {checkbox_text}")
    } else {
        format!("{checkbox_text} {label}")
    };
    let mut lines = vec![Line::from(Span::styled(row_text, checkbox_style))];
    if !help.trim().is_empty() {
        lines.extend(build_bottom_form_footer_lines(help, inner.width as usize));
    }
    let max_lines = usize::from(inner.height);
    if lines.len() > max_lines {
        lines.truncate(max_lines);
    }
    frame.render_widget(Paragraph::new(lines).alignment(alignment), inner);

    if is_selected && !disabled {
        if direction.is_rtl() {
            Some((inner.x + inner.width.saturating_sub(2), inner.y))
        } else {
            Some((inner.x + 1, inner.y))
        }
    } else {
        None
    }
}

pub(in crate::ui) fn bottom_form_field_style(is_selected: bool) -> Style {
    if is_selected {
        primary_text_style()
    } else {
        subtle_aux_text_style()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::view::{
        BottomFormFieldEditorView, BottomFormFieldView, BottomFormKind, BottomFormView,
    };
    use ratatui::{Terminal, backend::TestBackend};

    fn render_buffer_text(terminal: &Terminal<TestBackend>) -> String {
        let buf = terminal.backend().buffer();
        let mut lines = Vec::new();
        for y in 0..buf.area.height {
            let mut row = String::new();
            for x in 0..buf.area.width {
                row.push_str(buf[(x, y)].symbol());
            }
            lines.push(row.trim_end().to_string());
        }
        lines.join("\n")
    }

    fn sample_multi_field_form(selected_field: usize) -> BottomFormView {
        BottomFormView {
            kind: BottomFormKind::McpAdd,
            title: "Add MCP Server".to_string(),
            fields: vec![
                BottomFormFieldView {
                    label: "Server Name".to_string(),
                    help: "Unique identifier".to_string(),
                    editor: BottomFormFieldEditorView::Text {
                        value: "demo-server".to_string(),
                        cursor: 4,
                        placeholder: "my-server".to_string(),
                        disabled: false,
                        secret: false,
                    },
                },
                BottomFormFieldView {
                    label: "Transport".to_string(),
                    help: String::new(),
                    editor: BottomFormFieldEditorView::Choice {
                        options: vec!["stdio".to_string(), "http".to_string(), "sse".to_string()],
                        selected: 1,
                    },
                },
                BottomFormFieldView {
                    label: "Enabled".to_string(),
                    help: "Start automatically".to_string(),
                    editor: BottomFormFieldEditorView::Checkbox {
                        id: "enabled".to_string(),
                        checked: true,
                        disabled: false,
                        path: None,
                    },
                },
            ],
            selected_field,
            footer_hint: "Enter to save · Esc to cancel".to_string(),
            scroll_offset: 0,
            error_message: None,
        }
    }

    #[test]
    fn long_authorization_link_scrolls_without_displacing_the_masked_code() {
        use crate::{host_protocol::ProviderAuthorizationStep, shell::bottom_form};
        let url = format!(
            "https://studio.invalid/authorize?state={}&end=1",
            "a".repeat(1800)
        );
        let mut form = bottom_form::new_provider_auth_form(
            "session".into(),
            "Studio".into(),
            Some(&ProviderAuthorizationStep::AuthorizationCode {
                url: url.clone(),
                message: None,
            }),
        );
        bottom_form::insert_text(&mut form, "private-code");
        let mut terminal = Terminal::new(TestBackend::new(80, 24)).unwrap();
        for (offset, expected) in [(0, "https://studio.invalid"), (usize::MAX, "end=1")] {
            form.scroll_offset = offset;
            terminal
                .draw(|frame| {
                    let height = bottom_form_display_height(&form, 80, 24, 4);
                    let result =
                        draw_bottom_form(frame, Rect::new(0, 24 - height, 80, height), &form);
                    assert!(result.cursor.is_some());
                })
                .unwrap();
            let text = render_buffer_text(&terminal);
            assert!(text.contains(expected), "{text}");
            assert!(text.contains("••••") && !text.contains("private-code"));
        }
        assert!(
            matches!(&form.kind, BottomFormKind::ProviderAuth { url: Some(original), .. } if original == &url)
        );
    }

    #[test]
    fn width_helpers_clamp_safely_on_narrow_panels() {
        assert_eq!(bottom_form_content_width(0), 1);
        assert_eq!(bottom_form_text_inner_width(0), 1);
    }

    #[test]
    fn display_height_respects_ratio_cap_and_three_row_minimum() {
        let form = sample_multi_field_form(0);
        let full = bottom_form_block_height(&form, 60);
        assert!(full > 10);

        let capped = bottom_form_display_height(&form, 60, 20, 4);
        assert!(capped <= 12);
        assert!(capped >= 3);

        assert_eq!(bottom_form_display_height(&form, 60, 4, 3), 3);
    }

    #[test]
    fn choice_field_handles_empty_options_and_scrolls_selected_option_into_view() {
        let mut terminal = Terminal::new(TestBackend::new(30, 5)).unwrap();
        let mut empty_cursor = None;
        terminal
            .draw(|frame| {
                empty_cursor = draw_bottom_form_choice_field(
                    frame,
                    Rect::new(0, 0, 30, 3),
                    "Mode",
                    &[],
                    0,
                    true,
                );
            })
            .unwrap();
        assert_eq!(empty_cursor, None);

        let options = vec![
            "alpha-option".to_string(),
            "beta-option".to_string(),
            "gamma-selected".to_string(),
        ];
        let mut selected_cursor = None;
        terminal
            .draw(|frame| {
                selected_cursor = draw_bottom_form_choice_field(
                    frame,
                    Rect::new(0, 0, 30, 3),
                    "Pick",
                    &options,
                    2,
                    true,
                );
            })
            .unwrap();
        assert!(selected_cursor.is_some());
        let rendered = render_buffer_text(&terminal);
        assert!(rendered.contains("gamma-selected"));
    }

    #[test]
    fn disabled_checkbox_suppresses_the_cursor() {
        let mut terminal = Terminal::new(TestBackend::new(40, 5)).unwrap();
        let mut enabled_cursor = None;
        terminal
            .draw(|frame| {
                enabled_cursor = draw_bottom_form_checkbox_field(
                    frame,
                    Rect::new(0, 0, 40, 4),
                    "Enable Feature",
                    "Turns on extra diagnostics",
                    true,
                    false,
                    true,
                );
            })
            .unwrap();
        assert!(enabled_cursor.is_some());

        let mut disabled_cursor = None;
        terminal
            .draw(|frame| {
                disabled_cursor = draw_bottom_form_checkbox_field(
                    frame,
                    Rect::new(0, 0, 40, 4),
                    "Locked Option",
                    "",
                    false,
                    true,
                    true,
                );
            })
            .unwrap();
        assert_eq!(disabled_cursor, None);
    }

    #[test]
    fn draw_bottom_form_rules_kind_computes_scroll_offset_for_bottom_selection() {
        rust_i18n::set_locale("en-US");
        let fields = (0..12)
            .map(|idx| BottomFormFieldView {
                label: format!("Rule {idx}"),
                help: format!("Rule help {idx}"),
                editor: BottomFormFieldEditorView::Checkbox {
                    id: format!("rule-{idx}"),
                    checked: idx % 2 == 0,
                    disabled: false,
                    path: Some(format!("/repo/.spirit/rules/r{idx}.md")),
                },
            })
            .collect();
        let form = BottomFormView {
            kind: BottomFormKind::Rules,
            title: "Rules".to_string(),
            fields,
            selected_field: 11,
            footer_hint: "Space toggle · Enter save".to_string(),
            scroll_offset: 0,
            error_message: None,
        };
        let mut terminal = Terminal::new(TestBackend::new(60, 12)).unwrap();
        let mut result = BottomFormRenderResult {
            cursor: None,
            scroll_offset: None,
        };
        terminal
            .draw(|frame| {
                result = draw_bottom_form(frame, Rect::new(0, 0, 60, 12), &form);
            })
            .unwrap();
        assert!(result.scroll_offset.unwrap_or(0) > 0);
        assert!(render_buffer_text(&terminal).contains("Rule 11"));
    }

    #[test]
    fn ask_questions_tab_line_windows_around_selected_question_on_overflow() {
        use crate::ask_questions::{
            AskQuestionsOptionSpec, AskQuestionsQuestionSpec, AskQuestionsRequest,
        };

        let questions = (1..=6)
            .map(|i| AskQuestionsQuestionSpec {
                id: format!("q{i}"),
                title: format!("Topic {i}"),
                allow_multiple: false,
                allow_custom_text: None,
                options: vec![AskQuestionsOptionSpec {
                    id: "opt".to_string(),
                    label: "Choice".to_string(),
                    summary: None,
                }],
            })
            .collect();
        let mut form = ask_questions_form::new_form(
            Some("req-1".to_string()),
            "call-1",
            "ask_questions",
            AskQuestionsRequest {
                title: Some("Questions".to_string()),
                questions,
            },
        );

        form.selected_field = 4;
        let line = build_ask_questions_tab_line(&form, 34);
        let rendered: String = line
            .spans
            .iter()
            .map(|span| span.content.as_ref())
            .collect();
        assert!(
            UnicodeWidthStr::width(rendered.as_str()) <= 34,
            "tab line exceeded max_width: {rendered:?}"
        );
        assert!(
            rendered.contains("5:Topic 5"),
            "active tab must remain visible: {rendered:?}"
        );
        assert!(
            rendered.contains('‹'),
            "left overflow indicator expected: {rendered:?}"
        );
    }

    #[test]
    fn draw_ask_questions_form_clamps_long_title_so_validation_and_tabs_never_overlap() {
        use crate::ask_questions::{
            AskQuestionsOptionSpec, AskQuestionsQuestionSpec, AskQuestionsRequest,
        };

        let long_title = "Very long question title ".repeat(12);
        let mut form = ask_questions_form::new_form(
            Some("req-2".to_string()),
            "call-2",
            "ask_questions",
            AskQuestionsRequest {
                title: Some("Header".to_string()),
                questions: vec![AskQuestionsQuestionSpec {
                    id: "q1".to_string(),
                    title: long_title,
                    allow_multiple: false,
                    allow_custom_text: None,
                    options: vec![AskQuestionsOptionSpec {
                        id: "opt1".to_string(),
                        label: "First Option".to_string(),
                        summary: None,
                    }],
                }],
            },
        );
        if let BottomFormKind::AskQuestions {
            validation_message, ..
        } = &mut form.kind
        {
            *validation_message = Some("VALIDATION_MARKER".to_string());
        }

        let mut terminal = Terminal::new(TestBackend::new(40, 10)).unwrap();
        terminal
            .draw(|frame| {
                draw_bottom_form(frame, Rect::new(0, 0, 40, 10), &form);
            })
            .unwrap();

        let rendered = render_buffer_text(&terminal);
        assert!(
            rendered.contains("VALIDATION_MARKER"),
            "validation row must remain visible: {rendered}"
        );
        assert!(
            rendered.contains("1:Very long"),
            "tab row must remain visible: {rendered}"
        );
        let last_line = rendered.lines().last().unwrap_or("");
        assert!(
            last_line.contains('└') && last_line.contains('┘'),
            "bottom border should stay intact: {last_line:?}"
        );
    }

    #[test]
    fn secret_text_field_masks_value_and_keeps_placeholder_visible_when_empty() {
        let mut terminal = Terminal::new(TestBackend::new(40, 6)).unwrap();
        let mut secret_cursor = None;
        terminal
            .draw(|frame| {
                secret_cursor = draw_bottom_form_text_field(
                    frame,
                    Rect::new(0, 0, 40, 5),
                    DrawBottomFormTextFieldParams {
                        label: "API Key",
                        help: "",
                        value: "sk-live-secret-9999",
                        placeholder: "Enter API key",
                        cursor_chars: 19,
                        is_selected: true,
                        disabled: false,
                        secret: true,
                    },
                );
            })
            .unwrap();
        let rendered = render_buffer_text(&terminal);
        assert!(
            !rendered.contains("sk-live"),
            "secret value leaked in plaintext: {rendered}"
        );
        assert!(
            rendered.contains(&"•".repeat(19)),
            "expected 19 mask bullets: {rendered}"
        );
        assert_eq!(secret_cursor, Some((20, 2)));

        let mut empty_terminal = Terminal::new(TestBackend::new(40, 6)).unwrap();
        empty_terminal
            .draw(|frame| {
                draw_bottom_form_text_field(
                    frame,
                    Rect::new(0, 0, 40, 5),
                    DrawBottomFormTextFieldParams {
                        label: "API Key",
                        help: "",
                        value: "",
                        placeholder: "Enter API key",
                        cursor_chars: 0,
                        is_selected: true,
                        disabled: false,
                        secret: true,
                    },
                );
            })
            .unwrap();
        assert!(render_buffer_text(&empty_terminal).contains("Enter API key"));
    }

    #[test]
    fn overflowing_text_field_scrolls_vertically_to_keep_cursor_visible() {
        let value = "line 1\nline 2\nline 3\nline 4\nline 5";
        let cursor_at_end = value.chars().count();
        let mut terminal = Terminal::new(TestBackend::new(30, 5)).unwrap();
        let mut cursor = None;
        terminal
            .draw(|frame| {
                // Label takes 1 row, remaining 4 rows give a bordered box with inner height = 2.
                cursor = draw_bottom_form_text_field(
                    frame,
                    Rect::new(0, 0, 30, 5),
                    DrawBottomFormTextFieldParams {
                        label: "Prompt",
                        help: "",
                        value,
                        placeholder: "",
                        cursor_chars: cursor_at_end,
                        is_selected: true,
                        disabled: false,
                        secret: false,
                    },
                );
            })
            .unwrap();

        let rendered = render_buffer_text(&terminal);
        assert!(
            rendered.contains("line 4") && rendered.contains("line 5"),
            "overflowing field should scroll to show cursor lines: {rendered}"
        );
        assert!(
            !rendered.contains("line 1"),
            "top lines should scroll out of view when cursor is at bottom: {rendered}"
        );
        assert_eq!(
            cursor,
            Some((7, 3)),
            "cursor must stay inside visible inner rows (y=2..=3): {cursor:?}"
        );
    }

    #[test]
    fn draw_bottom_form_renders_inline_validation_errors() {
        rust_i18n::set_locale("en-US");
        let mut form = sample_multi_field_form(0);
        form.error_message = Some("Server name is required.".to_string());
        let mut terminal = Terminal::new(TestBackend::new(64, 24)).unwrap();
        terminal
            .draw(|frame| {
                draw_bottom_form(frame, Rect::new(0, 0, 64, 24), &form);
            })
            .unwrap();

        let rendered = render_buffer_text(&terminal);
        assert!(
            rendered.contains("Server name is required."),
            "inline validation error must render inside form: {rendered}"
        );
    }

    #[test]
    fn rtl_bottom_form_mirrors_title_checkbox_choice_and_text_cursor() {
        rust_i18n::set_locale("en-US");
        let form = BottomFormView {
            kind: BottomFormKind::McpAdd,
            title: "FormTitle".to_string(),
            fields: vec![
                BottomFormFieldView {
                    label: "Name".to_string(),
                    help: String::new(),
                    editor: BottomFormFieldEditorView::Text {
                        value: "مرحبا".to_string(),
                        cursor: 5,
                        placeholder: String::new(),
                        disabled: false,
                        secret: false,
                    },
                },
                BottomFormFieldView {
                    label: "Mode".to_string(),
                    help: String::new(),
                    editor: BottomFormFieldEditorView::Choice {
                        options: vec!["First".to_string(), "Second".to_string()],
                        selected: 0,
                    },
                },
                BottomFormFieldView {
                    label: "Enable".to_string(),
                    help: String::new(),
                    editor: BottomFormFieldEditorView::Checkbox {
                        id: "enable".to_string(),
                        checked: true,
                        disabled: false,
                        path: None,
                    },
                },
            ],
            selected_field: 0,
            scroll_offset: 0,
            footer_hint: "Enter Submit".to_string(),
            error_message: None,
        };

        let mut terminal = Terminal::new(TestBackend::new(64, 24)).unwrap();
        let mut render_result = None;
        terminal
            .draw(|frame| {
                render_result = Some(draw_bottom_form_with_dir(
                    frame,
                    Rect::new(0, 0, 64, 24),
                    &form,
                    TextDirection::Rtl,
                ));
            })
            .unwrap();
        let rendered = render_buffer_text(&terminal);
        let rows: Vec<&str> = rendered.lines().collect();

        let title_pos = rows[0].find("FormTitle").expect("title on top border");
        assert!(
            title_pos > 32,
            "RTL form title should be right-aligned (pos={title_pos}): {:?}",
            rows[0]
        );

        let choice_row = rows
            .iter()
            .find(|r| r.contains("First") && r.contains("Second"))
            .expect("choice row");
        assert!(
            choice_row.find("Second").unwrap() < choice_row.find("First").unwrap(),
            "RTL choice options should render R->L: {choice_row:?}"
        );

        let checkbox_row = rows
            .iter()
            .find(|r| r.contains("[x]") && r.contains("Enable"))
            .expect("checkbox row");
        assert!(
            checkbox_row.find("Enable").unwrap() < checkbox_row.find("[x]").unwrap(),
            "RTL checkbox should place [x] on trailing right side: {checkbox_row:?}"
        );

        // RTL text cursor at end of 5-char Arabic word sits 5 cells left of right inner edge (not near left edge).
        let cursor = render_result.unwrap().cursor.expect("text cursor");
        assert!(
            cursor.0 > 40,
            "RTL text field cursor should stay on right half (x={}):\n{rendered}",
            cursor.0
        );

        let mut secret_terminal = Terminal::new(TestBackend::new(40, 5)).unwrap();
        let mut secret_cursor = None;
        secret_terminal
            .draw(|frame| {
                secret_cursor = draw_bottom_form_text_field_with_dir(
                    frame,
                    Rect::new(0, 0, 40, 5),
                    DrawBottomFormTextFieldParams {
                        label: "Key",
                        help: "",
                        value: "abcd",
                        placeholder: "",
                        cursor_chars: 4,
                        is_selected: true,
                        disabled: false,
                        secret: true,
                    },
                    TextDirection::Rtl,
                );
            })
            .unwrap();
        assert_eq!(
            secret_cursor.map(|(x, _)| x),
            Some(5),
            "secret field must stay LTR with cursor at x=5: {secret_cursor:?}"
        );
    }

    #[test]
    fn rtl_rules_and_ask_questions_forms_mirror_columns_and_tab_bar() {
        rust_i18n::set_locale("en-US");
        let rules_form = BottomFormView {
            kind: BottomFormKind::Rules,
            title: "Rules".to_string(),
            fields: vec![BottomFormFieldView {
                label: "workspace-rule".to_string(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Checkbox {
                    id: "rule-1".to_string(),
                    checked: true,
                    disabled: false,
                    path: Some("src/rules/demo.md".to_string()),
                },
            }],
            selected_field: 0,
            scroll_offset: 0,
            footer_hint: "Space Toggle".to_string(),
            error_message: None,
        };
        let layout = build_rules_bottom_form_layout_with_dir(&rules_form, 60, TextDirection::Rtl);
        let row_plain: String = layout.content_lines[0]
            .spans
            .iter()
            .map(|s| s.content.as_ref())
            .collect();
        let path_pos = row_plain.find("src/rules/demo.md").expect("LTR path hint");
        let checkbox_pos = row_plain.find("[x]").expect("checkbox");
        assert!(
            path_pos < checkbox_pos,
            "RTL rules row should put LTR path on physical left and checkbox+label on right: {row_plain:?}"
        );

        let aq_form = crate::shell::ask_questions::new_form(
            Some("req-rtl".to_string()),
            "tc-rtl",
            "ask_questions",
            crate::ask_questions::AskQuestionsRequest {
                title: Some("Questions".to_string()),
                questions: vec![
                    crate::ask_questions::AskQuestionsQuestionSpec {
                        id: "q1".to_string(),
                        title: "TabOne".to_string(),
                        allow_multiple: false,
                        allow_custom_text: None,
                        options: vec![],
                    },
                    crate::ask_questions::AskQuestionsQuestionSpec {
                        id: "q2".to_string(),
                        title: "TabTwo".to_string(),
                        allow_multiple: false,
                        allow_custom_text: None,
                        options: vec![],
                    },
                ],
            },
        );
        let tab_line = build_ask_questions_tab_line_with_dir(&aq_form, 60, TextDirection::Rtl);
        assert_eq!(tab_line.alignment, Some(Alignment::Right));
        let tab_plain: String = tab_line.spans.iter().map(|s| s.content.as_ref()).collect();
        let pos_submit = tab_plain.find("Submit").expect("Submit tab");
        let pos_two = tab_plain.find("2:TabTwo").expect("second tab");
        let pos_one = tab_plain.find("1:TabOne").expect("first tab");
        assert!(
            pos_submit < pos_two && pos_two < pos_one,
            "RTL AskQuestions tabs must order [Submit] [2:TabTwo] [1:TabOne] left-to-right: {tab_plain:?}"
        );

        // Overflowing RTL tabs place `‹` on the left when more tabs exist after the selected tab.
        let narrow_tab_line =
            build_ask_questions_tab_line_with_dir(&aq_form, 24, TextDirection::Rtl);
        let narrow_plain: String = narrow_tab_line
            .spans
            .iter()
            .map(|s| s.content.as_ref())
            .collect();
        assert!(
            narrow_plain.contains("‹ ") && narrow_plain.contains("1:TabOne"),
            "narrow RTL AskQuestions tab bar should show ‹ overflow indicator for next tab: {narrow_plain:?}"
        );
    }

    #[test]
    fn count_wrap_graphemes_matches_bidi_wrap_len() {
        let samples = [
            "",
            "a",
            "abcd",
            "abcde",
            "abcdefgh",
            "中文测试内容",
            "e\u{0301}x\u{0301}y",
            "你A你B",
            "line with spaces and punctuation!",
        ];
        for sample in samples {
            for width in 1..=12 {
                assert_eq!(
                    count_wrap_graphemes_to_width(sample, width),
                    bidi::wrap_graphemes_to_width(sample, width).len(),
                    "mismatch for sample={sample:?} width={width}"
                );
            }
        }
    }

    #[test]
    fn linear_scroll_solvers_match_quadratic_selection_visible_oracle() {
        fn generic_oracle(
            form: &BottomFormView,
            field_width: usize,
            text_inner_w: usize,
            visible_height: usize,
        ) -> usize {
            if form.fields.is_empty() || visible_height == 0 {
                return 0;
            }
            let mut s = form.scroll_offset.min(form.fields.len().saturating_sub(1));
            if form.selected_field < s {
                s = form.selected_field;
            }
            while s < form.selected_field
                && !generic_bottom_form_selection_visible(
                    form,
                    s,
                    field_width,
                    text_inner_w,
                    visible_height,
                )
            {
                s += 1;
            }
            s
        }

        fn ask_oracle(
            form: &BottomFormView,
            question: &AskQuestionsQuestionView,
            field_width: usize,
            visible_height: usize,
        ) -> usize {
            if visible_height == 0 {
                return 0;
            }
            let row_count = ask_questions_form::question_row_count(question);
            if row_count == 0 {
                return 0;
            }
            let mut s = form.scroll_offset.min(row_count.saturating_sub(1));
            if ask_questions_form::submit_selected(form) {
                return s;
            }
            if question.selected_row < s {
                s = question.selected_row;
            }
            while s < question.selected_row
                && !ask_questions_selection_visible(question, s, field_width, visible_height)
            {
                s += 1;
            }
            s
        }

        let fields: Vec<BottomFormFieldView> = (0..18)
            .map(|i| match i % 4 {
                0 => BottomFormFieldView {
                    label: format!("Text field {i}"),
                    help: if i % 8 == 0 {
                        format!("Help line for {i} that wraps cleanly")
                    } else {
                        String::new()
                    },
                    editor: BottomFormFieldEditorView::Text {
                        value: format!("line1_{i}\nline2_{i}"),
                        placeholder: "placeholder".to_string(),
                        cursor: 0,
                        disabled: false,
                        secret: i == 12,
                    },
                },
                1 => BottomFormFieldView {
                    label: format!("Section {i}"),
                    help: String::new(),
                    editor: BottomFormFieldEditorView::Section {
                        text: format!("Section description {i} with enough text to wrap"),
                    },
                },
                2 => BottomFormFieldView {
                    label: format!("Choice {i}"),
                    help: String::new(),
                    editor: BottomFormFieldEditorView::Choice {
                        options: vec!["A".to_string(), "B".to_string()],
                        selected: 0,
                    },
                },
                _ => BottomFormFieldView {
                    label: format!("Check {i}"),
                    help: format!("Checkbox help {i}"),
                    editor: BottomFormFieldEditorView::Checkbox {
                        id: format!("chk-{i}"),
                        checked: false,
                        disabled: false,
                        path: None,
                    },
                },
            })
            .collect();

        for scroll_offset in [0, 3, 10, 17, 25] {
            for selected_field in [0, 2, 7, 17, 20] {
                for visible_height in [0, 2, 5, 10, 25, 100] {
                    let form = BottomFormView {
                        kind: BottomFormKind::McpAdd,
                        title: "Form".to_string(),
                        fields: fields.clone(),
                        selected_field,
                        scroll_offset,
                        footer_hint: String::new(),
                        error_message: None,
                    };
                    assert_eq!(
                        generic_bottom_form_effective_scroll(&form, 24, 22, visible_height),
                        generic_oracle(&form, 24, 22, visible_height),
                        "generic mismatch scroll={scroll_offset} sel={selected_field} h={visible_height}"
                    );
                }
            }
        }

        let base_question = AskQuestionsQuestionView {
            id: "q1".to_string(),
            allow_multiple: false,
            allow_custom_text: true,
            options: (0..15)
                .map(|i| AskQuestionsOptionView {
                    id: format!("o-{i}"),
                    label: format!("Opt {i}"),
                    summary: (i % 2 == 0).then(|| format!("Summary {i} that wraps over two rows")),
                    selected: false,
                })
                .collect(),
            selected_row: 0,
            custom_input: crate::view::AskQuestionsInputFieldView {
                label: "Custom".to_string(),
                placeholder: "Type".to_string(),
                value: "line 1\nline 2".to_string(),
                cursor: 0,
            },
        };
        for scroll_offset in [0, 4, 15, 20] {
            for selected_row in [0, 5, 14, 15, 18] {
                for visible_height in [0, 2, 6, 12, 50] {
                    let mut q = base_question.clone();
                    q.selected_row = selected_row;
                    let form = BottomFormView {
                        kind: BottomFormKind::AskQuestions {
                            request_id: None,
                            tool_call_id: "tc-1".to_string(),
                            tool_name: "ask_questions".to_string(),
                            request: crate::ask_questions::AskQuestionsRequest {
                                title: None,
                                questions: vec![],
                            },
                            submit_selected: false,
                            validation_message: None,
                        },
                        title: "Ask".to_string(),
                        fields: vec![BottomFormFieldView {
                            label: "Q".to_string(),
                            help: String::new(),
                            editor: BottomFormFieldEditorView::AskQuestion {
                                question: q.clone(),
                            },
                        }],
                        selected_field: 0,
                        scroll_offset,
                        footer_hint: String::new(),
                        error_message: None,
                    };
                    assert_eq!(
                        ask_questions_effective_scroll(&form, &q, 24, visible_height),
                        ask_oracle(&form, &q, 24, visible_height),
                        "ask mismatch scroll={scroll_offset} sel={selected_row} h={visible_height}"
                    );
                }
            }
        }
    }
}
