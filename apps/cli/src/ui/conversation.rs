use super::*;
use crate::subagent_display::{
    has_active_subagent_tool_in_messages,
    parse_pending_subagent_status_text as parse_subagent_status_text,
    strip_subagent_spinner_prefix,
};

const TOOL_CARD_RAIL_SYMBOL: &str = "▌ ";
const INNER_TOOL_CARD_GUTTER: &str = "  │ ";
const TOOL_IMAGE_MAX_ROWS: u16 = 12;
const TOOL_IMAGE_MEDIUM_ROWS: u16 = 8;
const TOOL_IMAGE_MIN_ROWS: u16 = 6;

// Rasterized from packages/brand/assets/glyph-{black,white}.svg (142x157) into 2x4 Braille dots.
#[rustfmt::skip]
pub(in crate::ui) const EMPTY_STATE_GLYPH_LINES: &[&str] = &[
    "⣷⣦⣤⣀",
    "⢸⣿⣿⣿⣿⣶⣤⣄⡀",
    "⢸⣿⣿⡿⠛⠛⠛⠉⠉⠁",
    "⠈⣿⡿⠁",
    " ⡟",
];

pub(in crate::ui) fn empty_state_glyph_size() -> (u16, u16) {
    let glyph_w = EMPTY_STATE_GLYPH_LINES
        .iter()
        .map(|line| UnicodeWidthStr::width(*line))
        .max()
        .unwrap_or(0) as u16;
    let title_w = UnicodeWidthStr::width(crate::product::NAME)
        .saturating_add(1)
        .saturating_add(UnicodeWidthStr::width(env!("CARGO_PKG_VERSION"))) as u16;
    let width = glyph_w.max(title_w);
    // 5 glyph rows + 1 blank spacer row + 1 title row
    let height = EMPTY_STATE_GLYPH_LINES.len() as u16 + 2;
    (width, height)
}

pub(in crate::ui) fn should_render_empty_state(app: &TuiViewModel) -> bool {
    app.messages.is_empty()
        && !app.pending_response_active
        && app.pending_aux.is_none()
        && app.persisted_standalone_pending_aux.is_none()
}

pub(in crate::ui) fn render_empty_state_glyph(frame: &mut ratatui::Frame<'_>, area: Rect) {
    let (block_w, block_h) = empty_state_glyph_size();
    if area.width < block_w || area.height < block_h {
        return;
    }
    let glyph_w = EMPTY_STATE_GLYPH_LINES
        .iter()
        .map(|line| UnicodeWidthStr::width(*line))
        .max()
        .unwrap_or(0) as u16;
    let title = crate::product::NAME;
    let version = env!("CARGO_PKG_VERSION");
    let title_w = UnicodeWidthStr::width(title)
        .saturating_add(1)
        .saturating_add(UnicodeWidthStr::width(version)) as u16;
    let glyph_pad = " ".repeat((block_w.saturating_sub(glyph_w) / 2) as usize);
    let title_pad = " ".repeat((block_w.saturating_sub(title_w) / 2) as usize);

    let x = area.x + (area.width - block_w) / 2;
    let y = area.y + (area.height - block_h) / 2;
    let target = Rect::new(x, y, block_w, block_h);
    let fg_style = Style::default().fg(Color::Reset);
    let title_style = fg_style.add_modifier(Modifier::BOLD);
    let version_style = subtle_aux_text_style();

    let mut lines: Vec<Line<'static>> = EMPTY_STATE_GLYPH_LINES
        .iter()
        .map(|row| Line::from(Span::styled(format!("{glyph_pad}{row}"), fg_style)))
        .collect();
    lines.push(Line::default());
    let mut title_spans = Vec::with_capacity(3);
    if !title_pad.is_empty() {
        title_spans.push(Span::raw(title_pad));
    }
    title_spans.push(Span::styled(title, title_style));
    title_spans.push(Span::styled(format!(" {version}"), version_style));
    lines.push(Line::from(title_spans));
    frame.render_widget(Paragraph::new(lines), target);
}

pub(in crate::ui) struct HistoryRenderResult {
    pub(in crate::ui) lines: Vec<Line<'static>>,
    pub(in crate::ui) message_ranges: Vec<ConversationMessageRenderRange>,
    pub(in crate::ui) image_blocks: Vec<HistoryImageRenderBlock>,
}

#[derive(Clone, Debug)]
pub(in crate::ui) struct HistoryImageRenderBlock {
    pub(in crate::ui) path: String,
    pub(in crate::ui) logical_top_line: usize,
    pub(in crate::ui) reserved_rows: u16,
    pub(in crate::ui) x_offset: u16,
}

#[derive(Clone, Debug)]
struct PendingHistoryImageRenderBlock {
    path: String,
    line_offset_in_block: usize,
    reserved_rows: u16,
    x_offset: u16,
}

struct RenderedHistoryBlock {
    message_id: Option<usize>,
    lines: Vec<Line<'static>>,
    pending_image_block: Option<PendingHistoryImageRenderBlock>,
    tool_call_id: Option<String>,
    parent_tool_call_id: Option<String>,
}

/// Inner tool cards arrive in event order, so a backgrounded execute's inner calls can land after
/// later messages; move each one directly after its parent execute and earlier siblings.
fn group_inner_blocks_under_parent(blocks: Vec<RenderedHistoryBlock>) -> Vec<RenderedHistoryBlock> {
    let mut grouped: Vec<RenderedHistoryBlock> = Vec::with_capacity(blocks.len());
    for block in blocks {
        let insert_at = block.parent_tool_call_id.as_deref().and_then(|parent| {
            let parent_idx = grouped
                .iter()
                .rposition(|entry| entry.tool_call_id.as_deref() == Some(parent))?;
            let mut idx = parent_idx + 1;
            while idx < grouped.len() && grouped[idx].parent_tool_call_id.as_deref() == Some(parent)
            {
                idx += 1;
            }
            Some(idx)
        });
        match insert_at {
            Some(idx) => grouped.insert(idx, block),
            None => grouped.push(block),
        }
    }
    grouped
}

fn shares_execute_group(prev: &RenderedHistoryBlock, next: &RenderedHistoryBlock) -> bool {
    let Some(next_parent) = next.parent_tool_call_id.as_deref() else {
        return false;
    };
    prev.tool_call_id.as_deref() == Some(next_parent)
        || prev.parent_tool_call_id.as_deref() == Some(next_parent)
}

pub(in crate::ui) fn conversation_norm_for_paint(
    app: &TuiViewModel,
    total_lines: usize,
) -> Option<NormRange> {
    let (Some(a), Some(b)) = (app.conversation_sel_anchor, app.conversation_sel_head) else {
        return None;
    };
    let max_line = total_lines.saturating_sub(1);
    let a = CellPointer {
        line: a.0.min(max_line),
        col: a.1,
    };
    let b = CellPointer {
        line: b.0.min(max_line),
        col: b.1,
    };
    Some(normalize_selection(a, b))
}

#[cfg(test)]
pub(in crate::ui) fn build_history_lines(
    app: &TuiViewModel,
    max_width: usize,
) -> Vec<Line<'static>> {
    build_history_render_result(app, max_width).lines
}

pub(in crate::ui) fn build_history_render_result(
    app: &TuiViewModel,
    max_width: usize,
) -> HistoryRenderResult {
    let (visible_messages, skipped, start_index) = visible_messages(app);
    let effective_standalone_pending_aux = effective_standalone_pending_aux(app);
    let render_standalone_pending_aux =
        should_render_standalone_pending_aux(app, start_index, visible_messages.len());
    let standalone_insert_before = standalone_pending_aux_insert_before_message_index(
        app,
        start_index,
        visible_messages.len(),
    );
    let standalone_block = if render_standalone_pending_aux {
        effective_standalone_pending_aux.map(|pending_aux| {
            let animate = app
                .pending_aux
                .as_ref()
                .is_some_and(|live| std::ptr::eq(live, pending_aux));
            render_standalone_pending_aux_lines(
                pending_aux,
                app.show_aux_details,
                app.thinking_spinner_index,
                animate,
            )
        })
    } else {
        None
    };
    let mut rendered_blocks: Vec<RenderedHistoryBlock> = Vec::new();
    let mut inserted_standalone_block = false;

    let mut lines = Vec::new();

    if skipped > 0 {
        lines.push(Line::from(vec![
            Span::styled("… ", Style::default().fg(Color::DarkGray)),
            Span::styled(
                t!("ui.history.skipped_messages", count = skipped).into_owned(),
                Style::default()
                    .fg(Color::DarkGray)
                    .add_modifier(Modifier::ITALIC),
            ),
        ]));
    }

    for (idx, msg) in visible_messages.iter().enumerate() {
        let global_idx = start_index + idx;
        if should_hide_pending_assistant_placeholder(
            app,
            msg,
            idx,
            global_idx,
            visible_messages.len(),
        ) {
            continue;
        }
        if !inserted_standalone_block
            && standalone_insert_before == Some(global_idx)
            && standalone_block.is_some()
        {
            rendered_blocks.push(RenderedHistoryBlock {
                message_id: None,
                lines: standalone_block.clone().unwrap_or_default(),
                pending_image_block: None,
                tool_call_id: None,
                parent_tool_call_id: None,
            });
            inserted_standalone_block = true;
        }
        let mut rendered = render_message_lines(app, msg, global_idx);
        let pending_image_block = if app.inline_mode {
            None
        } else {
            msg.tool_block.as_ref().and_then(|tool| {
                let nested = tool.parent_tool_call_id.is_some();
                let mut image_block = pending_image_block_for_tool(tool, max_width)?;
                image_block.line_offset_in_block = rendered.len();
                rendered.extend(render_tool_image_placeholder_lines(
                    image_block.reserved_rows,
                    nested,
                ));
                Some(image_block)
            })
        };
        if !rendered.is_empty() {
            rendered_blocks.push(RenderedHistoryBlock {
                message_id: Some(global_idx + 1),
                lines: rendered,
                pending_image_block,
                tool_call_id: msg
                    .tool_block
                    .as_ref()
                    .and_then(|tool| tool.tool_call_id.clone()),
                parent_tool_call_id: msg
                    .tool_block
                    .as_ref()
                    .and_then(|tool| tool.parent_tool_call_id.clone()),
            });
        }
    }

    if !inserted_standalone_block && let Some(standalone_block) = standalone_block {
        rendered_blocks.push(RenderedHistoryBlock {
            message_id: None,
            lines: standalone_block,
            pending_image_block: None,
            tool_call_id: None,
            parent_tool_call_id: None,
        });
    }
    let mut rendered_blocks = group_inner_blocks_under_parent(rendered_blocks);

    let mut message_ranges = Vec::new();
    let mut image_blocks = Vec::new();
    let rendered_count = rendered_blocks.len();
    for idx in 0..rendered_count {
        let same_group_with_next = idx + 1 < rendered_count
            && shares_execute_group(&rendered_blocks[idx], &rendered_blocks[idx + 1]);
        let start_line = lines.len();
        if let Some(image_block) = rendered_blocks[idx].pending_image_block.take() {
            image_blocks.push(HistoryImageRenderBlock {
                path: image_block.path,
                logical_top_line: start_line + image_block.line_offset_in_block,
                reserved_rows: image_block.reserved_rows,
                x_offset: image_block.x_offset,
            });
        }
        lines.extend(std::mem::take(&mut rendered_blocks[idx].lines));
        let end_line = lines.len().saturating_sub(1);
        if let Some(message_id) = rendered_blocks[idx].message_id
            && start_line <= end_line
        {
            message_ranges.push(ConversationMessageRenderRange {
                message_id,
                start_line,
                end_line,
            });
        }
        if idx + 1 < rendered_count && !same_group_with_next {
            lines.push(Line::from(""));
        }
    }

    HistoryRenderResult {
        lines,
        message_ranges,
        image_blocks,
    }
}

fn pending_image_block_for_tool(
    tool: &ToolUiBlock,
    max_width: usize,
) -> Option<PendingHistoryImageRenderBlock> {
    if tool.phase != ToolUiPhase::Succeeded {
        return None;
    }

    let path = tool
        .image_paths
        .iter()
        .find(|path| !path.trim().is_empty())?
        .clone();
    let nested = tool.parent_tool_call_id.is_some();
    let reserved_rows = tool_image_reserved_rows(max_width, nested)?;

    Some(PendingHistoryImageRenderBlock {
        path,
        line_offset_in_block: 0,
        reserved_rows,
        x_offset: tool_image_x_offset(nested),
    })
}

fn tool_image_reserved_rows(max_width: usize, nested: bool) -> Option<u16> {
    let available_width = max_width.saturating_sub(tool_image_x_offset(nested) as usize);
    if available_width < 16 {
        None
    } else if available_width < 24 {
        Some(TOOL_IMAGE_MIN_ROWS)
    } else if available_width < 40 {
        Some(TOOL_IMAGE_MEDIUM_ROWS)
    } else {
        Some(TOOL_IMAGE_MAX_ROWS)
    }
}

fn tool_image_x_offset(nested: bool) -> u16 {
    let base = UnicodeWidthStr::width(
        format!("{}{}", message_gutter_padding(), TOOL_CARD_RAIL_SYMBOL).as_str(),
    );
    let extra = if nested {
        UnicodeWidthStr::width(INNER_TOOL_CARD_GUTTER)
    } else {
        0
    };
    (base + extra) as u16
}

fn render_tool_image_placeholder_lines(rows: u16, nested: bool) -> Vec<Line<'static>> {
    let rail = patch_style_foreground(
        Style::default().fg(Color::Rgb(96, 110, 130)),
        cli_ui_border_color(CliUiHookSlot::MessageTool)
            .or(cli_ui_accent_color(CliUiHookSlot::MessageTool)),
    );
    let indent = message_gutter_padding();

    (0..rows)
        .map(|_| {
            let mut spans = Vec::with_capacity(4);
            if nested {
                spans.push(Span::raw("  "));
                spans.push(Span::styled("│ ", rail));
            }
            spans.push(Span::raw(indent));
            spans.push(Span::styled(TOOL_CARD_RAIL_SYMBOL, rail));
            Line::from(spans)
        })
        .collect()
}

pub(in crate::ui) fn should_prefer_persisted_subagent_status(app: &TuiViewModel) -> bool {
    let persisted_has_named_subagent_status = app
        .persisted_standalone_pending_aux
        .as_ref()
        .and_then(|aux| parse_pending_subagent_status_text(&aux.status_text))
        .is_some();
    let live_has_named_subagent_status = app
        .pending_aux_state()
        .and_then(|aux| parse_pending_subagent_status_text(&aux.status_text))
        .is_some();

    persisted_has_named_subagent_status && !live_has_named_subagent_status
}

pub(in crate::ui) fn effective_standalone_pending_aux(
    app: &TuiViewModel,
) -> Option<&PendingAssistantAux> {
    if should_prefer_persisted_subagent_status(app) {
        return app.persisted_standalone_pending_aux.as_ref();
    }

    app.pending_aux_state()
        .or(app.persisted_standalone_pending_aux.as_ref())
}

pub(in crate::ui) fn standalone_pending_aux_insert_before_message_index(
    app: &TuiViewModel,
    start_index: usize,
    visible_message_count: usize,
) -> Option<usize> {
    if !should_prefer_persisted_subagent_status(app) {
        return None;
    }

    if let Some(index) = app
        .persisted_standalone_pending_aux_anchor
        .or(app.pending_assistant_msg_index)
    {
        if index < start_index || index >= start_index.saturating_add(visible_message_count) {
            return None;
        }

        return Some(index);
    }

    if visible_message_count == 0 {
        return None;
    }

    Some(start_index + visible_message_count - 1)
}

pub(in crate::ui) fn should_render_standalone_pending_aux(
    app: &TuiViewModel,
    start_index: usize,
    visible_message_count: usize,
) -> bool {
    if effective_standalone_pending_aux(app).is_none() {
        return false;
    }

    if has_active_subagent_tool_in_messages(&app.messages) {
        return false;
    }

    if should_prefer_persisted_subagent_status(app) {
        return match app.persisted_standalone_pending_aux_anchor {
            Some(index) => {
                index >= start_index && index < start_index.saturating_add(visible_message_count)
            }
            None => true,
        };
    }

    if app.pending_aux_state().is_none() {
        return true;
    }

    match app.pending_assistant_msg_index {
        Some(index) => {
            index < start_index || index >= start_index.saturating_add(visible_message_count)
        }
        None => true,
    }
}

pub(in crate::ui) fn should_hide_pending_assistant_placeholder(
    app: &TuiViewModel,
    msg: &ThreadMessage,
    idx: usize,
    global_idx: usize,
    total: usize,
) -> bool {
    let has_finish_notice = app
        .assistant_aux_for_message(global_idx)
        .and_then(|aux| aux.finish_task_notice.as_deref())
        .is_some_and(|value| !value.trim().is_empty());
    app.pending_response_active
        && idx + 1 == total
        && msg.role == MessageRole::Agent
        && msg.tool_block.is_none()
        && msg.content.trim().is_empty()
        && app.pending_aux_state().is_none()
        && !has_finish_notice
}

pub(in crate::ui) fn user_message_prefix_text() -> &'static str {
    "❯\u{00a0}"
}

pub(in crate::ui) fn message_gutter_padding() -> &'static str {
    "  "
}

pub(in crate::ui) fn assistant_message_prefix_style() -> Style {
    patch_style_foreground(
        Style::default()
            .fg(Color::Cyan)
            .add_modifier(Modifier::BOLD),
        cli_ui_accent_color(CliUiHookSlot::MessageAssistant),
    )
}

const THINKING_SPINNER_FRAMES: [&str; 4] = ["|", "/", "-", "\\"];

pub(in crate::ui) fn thinking_spinner_frame(index: u8) -> &'static str {
    THINKING_SPINNER_FRAMES[index as usize % 4]
}

pub(in crate::ui) fn pending_aux_status_label(
    pending_aux: &PendingAssistantAux,
    spinner_index: u8,
    animate: bool,
) -> String {
    let stripped = strip_subagent_spinner_prefix(&pending_aux.status_text);
    let body = if stripped.is_empty() || stripped == "Thinking…" || stripped == "Compacting…" {
        match pending_aux.kind {
            AssistantAuxKind::Compacting => "Compacting…".to_string(),
            AssistantAuxKind::Thinking => "Thinking…".to_string(),
        }
    } else {
        stripped
    };
    if animate {
        format!("{} {body}", thinking_spinner_frame(spinner_index))
    } else {
        body
    }
}

pub(in crate::ui) fn pending_aux_status_style(kind: AssistantAuxKind) -> Style {
    let base = match kind {
        AssistantAuxKind::Thinking => Style::default()
            .fg(Color::Yellow)
            .add_modifier(Modifier::ITALIC),
        AssistantAuxKind::Compacting => {
            assistant_message_prefix_style().add_modifier(Modifier::ITALIC)
        }
    };

    patch_style_foreground(
        base,
        cli_ui_foreground_color(CliUiHookSlot::AssistantThinking),
    )
}

pub(in crate::ui) fn assistant_aux_title(kind: AssistantAuxKind) -> String {
    match kind {
        AssistantAuxKind::Thinking => t!("ui.aux.thinking").into_owned(),
        AssistantAuxKind::Compacting => t!("ui.aux.compacting").into_owned(),
    }
}

pub(in crate::ui) fn assistant_aux_title_style(kind: AssistantAuxKind) -> Style {
    let base = match kind {
        AssistantAuxKind::Thinking => Style::default().fg(Color::DarkGray),
        AssistantAuxKind::Compacting => subtle_aux_text_style(),
    };

    patch_style_foreground(
        base,
        cli_ui_foreground_color(CliUiHookSlot::AssistantThinking),
    )
}

pub(in crate::ui) fn assistant_aux_body_style(kind: AssistantAuxKind) -> Style {
    let base = match kind {
        AssistantAuxKind::Thinking => Style::default().fg(Color::DarkGray),
        AssistantAuxKind::Compacting => subtle_aux_text_style(),
    };

    patch_style_foreground(
        base,
        cli_ui_foreground_color(CliUiHookSlot::AssistantThinking),
    )
}

pub(in crate::ui) fn render_aux_text_lines(
    push_message_line: &mut impl FnMut(Vec<Span<'static>>),
    kind: AssistantAuxKind,
    text: &str,
) {
    for segment in text.lines() {
        push_message_line(vec![Span::styled(
            segment.to_string(),
            assistant_aux_body_style(kind),
        )]);
    }
}

pub(in crate::ui) fn render_pending_aux_lines(
    push_message_line: &mut impl FnMut(Vec<Span<'static>>),
    pending_aux: &PendingAssistantAux,
    detail_text: Option<&str>,
    spinner_index: u8,
    animate: bool,
) {
    push_message_line(vec![Span::styled(
        pending_aux_status_label(pending_aux, spinner_index, animate),
        pending_aux_status_style(pending_aux.kind),
    )]);

    if let Some(detail_text) = detail_text {
        render_aux_text_lines(push_message_line, pending_aux.kind, detail_text);
    }
}

pub(in crate::ui) fn render_standalone_pending_aux_lines(
    pending_aux: &PendingAssistantAux,
    show_aux_details: bool,
    spinner_index: u8,
    animate: bool,
) -> Vec<Line<'static>> {
    let synthetic_subagent_status_text =
        parse_pending_subagent_status_text(&pending_aux.status_text);
    let detail_text = if synthetic_subagent_status_text.is_none() && show_aux_details {
        pending_aux.detail_text.as_deref()
    } else {
        None
    };
    let mut out = Vec::new();
    let mut push_message_line = |content_spans: Vec<Span<'static>>| {
        out.push(Line::from(content_spans));
    };

    if let Some(status_text) = synthetic_subagent_status_text {
        let mut iter = markdown_lines(&status_text).into_iter();
        if let Some(first) = iter.next() {
            push_message_line(first);
        }
        for line in iter {
            push_message_line(line);
        }
    } else {
        render_pending_aux_lines(
            &mut push_message_line,
            pending_aux,
            detail_text,
            spinner_index,
            animate,
        );
    }

    out
}

pub(in crate::ui) fn render_message_lines(
    app: &TuiViewModel,
    msg: &ThreadMessage,
    message_index: usize,
) -> Vec<Line<'static>> {
    let message_id = message_index + 1;
    let selected_rewind_user_message =
        msg.role == MessageRole::User && app.is_rewind_selected_message(message_id);
    let selected_fork_assistant_message =
        msg.role == MessageRole::Agent && app.is_fork_selected_message(message_id);
    let picker_deemphasized_message = should_picker_deemphasize_message(app, message_id);
    let message_slot = match msg.role {
        MessageRole::User => CliUiHookSlot::MessageUser,
        MessageRole::Agent => CliUiHookSlot::MessageAssistant,
    };
    let prefix_style = match msg.role {
        MessageRole::User if selected_rewind_user_message => Style::default().fg(Color::White),
        MessageRole::User => patch_style_foreground(
            conversation_body_text_style(),
            cli_ui_accent_color(CliUiHookSlot::MessageUser),
        ),
        MessageRole::Agent if selected_fork_assistant_message => Style::default().fg(Color::White),
        MessageRole::Agent => assistant_message_prefix_style(),
    };

    if let Some(ref tool) = msg.tool_block {
        return maybe_picker_deemphasize_lines(
            render_tool_card_lines(prefix_style, tool, app.show_aux_details),
            picker_deemphasized_message,
        );
    }

    let is_pending_assistant =
        msg.role == MessageRole::Agent && app.is_pending_assistant_message(message_index);

    let (message_body, embedded_thinking) = match msg.role {
        MessageRole::Agent => split_embedded_thinking_content(&msg.content),
        MessageRole::User => (msg.content.clone(), None),
    };

    let mut pending_aux = if is_pending_assistant {
        app.pending_aux_state()
    } else {
        None
    };
    let raw_pending_aux_status_text = pending_aux.map(|aux| aux.status_text.as_str());
    let synthetic_subagent_status_text = if message_body.trim().is_empty() {
        raw_pending_aux_status_text.and_then(parse_pending_subagent_status_text)
    } else {
        None
    };
    if synthetic_subagent_status_text.is_some() {
        pending_aux = None;
    }

    let effective_message_body = if !message_body.trim().is_empty() {
        message_body.clone()
    } else {
        synthetic_subagent_status_text.clone().unwrap_or_default()
    };
    let has_message_body = !effective_message_body.trim().is_empty();
    let content_lines = if has_message_body {
        match msg.role {
            MessageRole::User if selected_rewind_user_message => patch_lines_foreground(
                plain_text_lines(&effective_message_body),
                Some(Color::White),
            ),
            MessageRole::User => patch_lines_foreground(
                plain_text_lines(&effective_message_body),
                cli_ui_foreground_color(CliUiHookSlot::MessageUser),
            ),
            MessageRole::Agent if selected_fork_assistant_message => markdown_lines_with_style(
                &effective_message_body,
                markdown_message_body_style(CliUiHookSlot::MessageAssistant, Some(Color::White)),
            ),
            MessageRole::Agent => markdown_lines_with_style(
                &effective_message_body,
                markdown_message_body_style(CliUiHookSlot::MessageAssistant, None),
            ),
        }
    } else {
        Vec::new()
    };

    let mut out = Vec::new();
    let stored_aux = if synthetic_subagent_status_text.is_none()
        && msg.role == MessageRole::Agent
        && app.show_aux_details
    {
        app.assistant_aux_for_message(message_index)
    } else {
        None
    };
    let stored_compaction_text = stored_aux
        .and_then(|aux| aux.compaction.as_deref())
        .filter(|value| !value.trim().is_empty())
        .filter(|_| !matches!(pending_aux, Some(aux) if aux.kind == AssistantAuxKind::Compacting));
    let embedded_thinking_text = if msg.role == MessageRole::Agent && app.show_aux_details {
        embedded_thinking
            .as_deref()
            .filter(|value| !value.trim().is_empty())
    } else {
        None
    };
    let stored_thinking_text = if pending_aux.is_none() {
        stored_aux
            .and_then(|aux| aux.thinking.as_deref())
            .filter(|value| !value.trim().is_empty())
            .or(embedded_thinking_text)
    } else {
        None
    };
    let pending_aux_detail_text =
        if synthetic_subagent_status_text.is_none() && app.show_aux_details {
            pending_aux.and_then(|aux| aux.detail_text.as_deref())
        } else {
            None
        };
    let slot_prefix = cli_ui_prefix(message_slot);
    let slot_suffix = cli_ui_suffix(message_slot);

    let mut has_rendered_visible_line = false;
    let mut push_message_line = |content_spans: Vec<Span<'static>>| {
        let mut spans = if msg.role == MessageRole::User {
            if has_rendered_visible_line {
                vec![Span::raw(message_gutter_padding())]
            } else {
                has_rendered_visible_line = true;
                vec![Span::styled(user_message_prefix_text(), prefix_style)]
            }
        } else {
            has_rendered_visible_line = true;
            Vec::new()
        };
        if let Some(prefix) = slot_prefix.as_ref() {
            spans.push(Span::styled(prefix.clone(), prefix_style));
            spans.push(Span::raw(" "));
        }
        spans.extend(content_spans);
        if let Some(suffix) = slot_suffix.as_ref() {
            spans.push(Span::raw(" "));
            spans.push(Span::styled(suffix.clone(), prefix_style));
        }
        out.push(Line::from(spans));
    };

    if let Some(compaction_text) = stored_compaction_text {
        push_message_line(vec![Span::styled(
            assistant_aux_title(AssistantAuxKind::Compacting),
            assistant_aux_title_style(AssistantAuxKind::Compacting),
        )]);
        render_aux_text_lines(
            &mut push_message_line,
            AssistantAuxKind::Compacting,
            compaction_text,
        );
    }

    if let Some(thinking_text) = stored_thinking_text {
        if stored_compaction_text.is_some() {
            push_message_line(vec![Span::styled(
                assistant_aux_title(AssistantAuxKind::Thinking),
                assistant_aux_title_style(AssistantAuxKind::Thinking),
            )]);
        }
        render_aux_text_lines(
            &mut push_message_line,
            AssistantAuxKind::Thinking,
            thinking_text,
        );
    }

    if let Some(pending_aux) = pending_aux {
        render_pending_aux_lines(
            &mut push_message_line,
            pending_aux,
            pending_aux_detail_text,
            app.thinking_spinner_index,
            true,
        );
    }

    let finish_task_notice =
        if synthetic_subagent_status_text.is_none() && msg.role == MessageRole::Agent {
            app.assistant_aux_for_message(message_index)
                .and_then(|aux| aux.finish_task_notice.as_deref())
                .map(str::trim)
                .filter(|value| !value.is_empty())
        } else {
            None
        };

    let mut iter = content_lines.into_iter();
    if let Some(first) = iter.next() {
        push_message_line(first);
    } else if msg.role == MessageRole::User {
        push_message_line(vec![Span::styled(
            t!("tui.user.empty_message").into_owned(),
            Style::default().fg(Color::DarkGray),
        )]);
    }

    for line in iter {
        push_message_line(line);
    }

    if let Some(notice) = finish_task_notice {
        for segment in notice.lines() {
            push_message_line(vec![Span::styled(
                segment.to_string(),
                subtle_aux_text_style(),
            )]);
        }
    }

    maybe_picker_deemphasize_lines(out, picker_deemphasized_message)
}

pub(in crate::ui) fn should_picker_deemphasize_message(
    app: &TuiViewModel,
    message_id: usize,
) -> bool {
    if app.rewind_picker.is_some() {
        return !app.is_rewind_selected_message(message_id)
            && !app.is_rewind_selectable_message(message_id);
    }
    if app.fork_picker.is_some() {
        return !app.is_fork_selected_message(message_id)
            && !app.is_fork_selectable_message(message_id);
    }
    false
}

pub(in crate::ui) fn maybe_picker_deemphasize_lines(
    lines: Vec<Line<'static>>,
    enabled: bool,
) -> Vec<Line<'static>> {
    if !enabled {
        return lines;
    }

    patch_lines_style(lines, |style| style.add_modifier(Modifier::DIM))
}

pub(in crate::ui) fn parse_pending_subagent_status_text(text: &str) -> Option<String> {
    parse_subagent_status_text(text)
}

pub(in crate::ui) fn split_embedded_thinking_content(text: &str) -> (String, Option<String>) {
    let trimmed = text.trim_start();
    let Some(after_open) = trimmed.strip_prefix("<think>") else {
        return (text.to_string(), None);
    };

    let (thinking_raw, body_raw) = if let Some(close_idx) = after_open.find("</think>") {
        let body_start = close_idx + "</think>".len();
        (&after_open[..close_idx], &after_open[body_start..])
    } else {
        (after_open, "")
    };

    let thinking = thinking_raw.trim();
    let body = body_raw.trim_start_matches(['\r', '\n']);

    (
        body.to_string(),
        if thinking.is_empty() {
            None
        } else {
            Some(thinking.to_string())
        },
    )
}

pub(in crate::ui) fn tool_phase_label(phase: ToolUiPhase) -> (String, Color) {
    match phase {
        ToolUiPhase::Preview => (t!("ui.tool.phase.preview").into_owned(), Color::DarkGray),
        ToolUiPhase::PendingApproval => (
            t!("ui.tool.phase.pending_approval").into_owned(),
            Color::Yellow,
        ),
        ToolUiPhase::Running => (t!("ui.tool.phase.running").into_owned(), Color::Yellow),
        ToolUiPhase::Succeeded => (t!("ui.tool.phase.succeeded").into_owned(), Color::Green),
        ToolUiPhase::Failed => (t!("ui.tool.phase.failed").into_owned(), Color::Red),
    }
}

pub(in crate::ui) fn render_tool_card_lines(
    prefix_style: Style,
    tool: &ToolUiBlock,
    show_aux_details: bool,
) -> Vec<Line<'static>> {
    let (phase_label, phase_color) = tool_phase_label(tool.phase);
    let rail = patch_style_foreground(
        Style::default().fg(Color::Rgb(96, 110, 130)),
        cli_ui_border_color(CliUiHookSlot::MessageTool)
            .or(cli_ui_accent_color(CliUiHookSlot::MessageTool)),
    );
    let rail_sym = "▌ ";
    let indent = message_gutter_padding();
    let expand_details = !tool.suppress_expand.unwrap_or(false)
        && (show_aux_details
            || matches!(
                tool.phase,
                ToolUiPhase::Preview | ToolUiPhase::PendingApproval | ToolUiPhase::Failed
            ));

    let mut out = Vec::new();

    let shell_pending_reason = if tool.tool_name == "shell"
        && tool.phase == ToolUiPhase::PendingApproval
        && !tool.headline.trim().is_empty()
        && tool.headline != t!("tui.tool.approval.headline").as_ref()
    {
        Some(tool.headline.clone())
    } else {
        None
    };

    let display_name = tool
        .provider_tool_label
        .as_deref()
        .map(str::trim)
        .filter(|label| !label.is_empty())
        .unwrap_or(&tool.tool_name);

    let mut title_spans = vec![
        Span::styled(
            "[tool] ",
            patch_style_foreground(
                Style::default()
                    .fg(Color::Magenta)
                    .add_modifier(Modifier::BOLD),
                cli_ui_accent_color(CliUiHookSlot::MessageTool),
            ),
        ),
        Span::styled(
            display_name.to_string(),
            patch_style_foreground(
                Style::default()
                    .fg(Color::Rgb(170, 170, 170))
                    .add_modifier(Modifier::BOLD),
                cli_ui_foreground_color(CliUiHookSlot::MessageTool),
            ),
        ),
        Span::raw(" · "),
        Span::styled(
            phase_label.to_string(),
            patch_style_foreground(
                Style::default()
                    .fg(phase_color)
                    .add_modifier(Modifier::BOLD),
                cli_ui_accent_color(CliUiHookSlot::MessageTool),
            ),
        ),
    ];
    if let Some(prefix) = cli_ui_prefix(CliUiHookSlot::MessageTool) {
        title_spans.push(Span::raw(" "));
        title_spans.push(Span::styled(prefix, prefix_style));
    }
    if let Some(suffix) = cli_ui_suffix(CliUiHookSlot::MessageTool) {
        title_spans.push(Span::raw(" "));
        title_spans.push(Span::styled(suffix, prefix_style));
    }
    if let Some(reason) = shell_pending_reason.as_ref() {
        title_spans.push(Span::raw(" "));
        title_spans.push(Span::styled(
            reason.clone(),
            patch_style_foreground(
                Style::default()
                    .fg(Color::Rgb(170, 170, 170))
                    .add_modifier(Modifier::BOLD),
                cli_ui_foreground_color(CliUiHookSlot::MessageTool),
            ),
        ));
    } else if let Some(ref id) = tool
        .tool_call_id
        .as_ref()
        .filter(|id| !manual_shell::is_local_tool_call_id(id))
    {
        let short = if id.chars().count() > 14 {
            let mut t = id.chars().take(14).collect::<String>();
            t.push('…');
            t
        } else {
            id.to_string()
        };
        title_spans.push(Span::raw(" "));
        title_spans.push(Span::styled(
            format!("({})", short),
            Style::default().fg(Color::DarkGray),
        ));
    }
    out.push(Line::from(title_spans));

    if shell_pending_reason.is_none() {
        out.push(Line::from(vec![
            Span::raw(indent),
            Span::styled(rail_sym, rail),
            Span::styled(
                tool.headline.clone(),
                patch_style_foreground(
                    Style::default()
                        .fg(Color::Rgb(170, 170, 170))
                        .add_modifier(Modifier::BOLD),
                    cli_ui_foreground_color(CliUiHookSlot::MessageTool),
                ),
            ),
        ]));
    }

    for line in &tool.detail_lines {
        if line.is_empty() {
            continue;
        }
        out.push(Line::from(vec![
            Span::raw(indent),
            Span::styled(rail_sym, rail),
            Span::styled(
                line.clone(),
                patch_style_foreground(
                    Style::default().fg(Color::Rgb(190, 195, 205)),
                    cli_ui_foreground_color(CliUiHookSlot::MessageTool),
                ),
            ),
        ]));
    }

    for path in tool
        .image_paths
        .iter()
        .chain(tool.video_paths.iter())
        .filter(|value| !value.trim().is_empty())
    {
        let prefixed = t!("tui.tool.detail.path", path = path).into_owned();
        if tool.detail_lines.iter().any(|line| line.trim() == prefixed) {
            continue;
        }
        out.push(Line::from(vec![
            Span::raw(indent),
            Span::styled(rail_sym, rail),
            Span::styled(
                prefixed,
                patch_style_foreground(
                    Style::default().fg(Color::Rgb(190, 195, 205)),
                    cli_ui_foreground_color(CliUiHookSlot::MessageTool),
                ),
            ),
        ]));
    }

    if expand_details
        && let Some(ref args) = tool.args_excerpt
        && !args.trim().is_empty()
    {
        out.push(Line::from(vec![
            Span::raw(indent),
            Span::styled(rail_sym, rail),
            Span::styled(
                t!("ui.tool.args_json").into_owned(),
                Style::default().fg(Color::DarkGray),
            ),
        ]));
        for seg in args.lines() {
            out.push(Line::from(vec![
                Span::raw(indent),
                Span::raw("  "),
                Span::styled(rail_sym, rail),
                Span::styled(seg.to_string(), Style::default().fg(Color::Cyan)),
            ]));
        }
    }

    if expand_details
        && let Some(ref output) = tool.output_excerpt
        && !output.trim().is_empty()
    {
        out.push(Line::from(vec![
            Span::raw(indent),
            Span::styled(rail_sym, rail),
            Span::styled(
                t!("ui.tool.output").into_owned(),
                Style::default().fg(Color::DarkGray),
            ),
        ]));
        let lines: Vec<&str> = output.lines().take(48).collect();
        for seg in lines.iter() {
            out.push(Line::from(vec![
                Span::raw(indent),
                Span::raw("  "),
                Span::styled(rail_sym, rail),
                Span::styled((*seg).to_string(), conversation_body_text_style()),
            ]));
        }
        let total_ln = output.lines().count();
        if total_ln > 48 {
            out.push(Line::from(vec![
                Span::raw(indent),
                Span::raw("  "),
                Span::styled(
                    t!(
                        "ui.tool.more_lines_hidden",
                        count = total_ln.saturating_sub(48)
                    )
                    .into_owned(),
                    Style::default()
                        .fg(Color::DarkGray)
                        .add_modifier(Modifier::ITALIC),
                ),
            ]));
        }
    }

    if tool.parent_tool_call_id.is_some() {
        for line in &mut out {
            let mut nested_spans = Vec::with_capacity(line.spans.len() + 2);
            nested_spans.push(Span::raw("  "));
            nested_spans.push(Span::styled("│ ", rail));
            nested_spans.append(&mut line.spans);
            line.spans = nested_spans;
        }
    }

    out
}

pub(in crate::ui) fn plain_text_lines(text: &str) -> Vec<Vec<Span<'static>>> {
    let mut lines = Vec::new();
    for part in text.split('\n') {
        lines.push(vec![Span::styled(
            part.to_string(),
            conversation_body_text_style(),
        )]);
    }
    if lines.is_empty() {
        vec![vec![]]
    } else {
        lines
    }
}

pub(in crate::ui) fn visible_messages(app: &TuiViewModel) -> (&[ThreadMessage], usize, usize) {
    (
        &app.messages,
        app.history_truncated_before,
        app.history_truncated_before,
    )
}
