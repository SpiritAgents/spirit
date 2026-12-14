use std::sync::Arc;

use super::TuiShell;
use crate::{
    conversation_select::{CellPointer, normalize_selection},
    ui::{ConversationMessageRenderRange, PlainHistoryRows, UiRenderFeedback},
    view::ConversationPanelHit,
};

#[derive(Default)]
pub(crate) struct ConversationUiState {
    pub(crate) history_offset_from_bottom: usize,
    pub(crate) sel_anchor: Option<(usize, usize)>,
    pub(crate) sel_head: Option<(usize, usize)>,
    dragging: bool,
    panel_hit: Option<ConversationPanelHit>,
    plain_rows: PlainHistoryRows,
    message_ranges: Arc<Vec<ConversationMessageRenderRange>>,
}

impl ConversationUiState {
    pub(crate) fn note_panel(
        &mut self,
        hit: ConversationPanelHit,
        plain_rows: PlainHistoryRows,
        message_ranges: Arc<Vec<ConversationMessageRenderRange>>,
    ) {
        self.panel_hit = Some(hit);
        self.plain_rows = plain_rows;
        self.message_ranges = message_ranges;
        let max_line = hit.total_lines.saturating_sub(1);
        self.sync_selection_to_bounds(max_line);
    }

    pub(crate) fn anchor_rewind_message_to_current_row(
        &mut self,
        current_message_id: usize,
        next_message_id: usize,
    ) {
        let Some(hit) = self.panel_hit else {
            return;
        };

        let view_height = hit.h.max(1) as usize;
        let max_scroll = hit.total_lines.saturating_sub(view_height);
        let current_offset = self.history_offset_from_bottom.min(max_scroll);
        let current_top_line = max_scroll.saturating_sub(current_offset);
        let anchor_row = self
            .message_start_line(current_message_id)
            .map(|line| line.saturating_sub(current_top_line))
            .filter(|row| *row < view_height)
            .unwrap_or_else(|| view_height.saturating_sub(1));
        let Some(next_start_line) = self.message_start_line(next_message_id) else {
            return;
        };
        let next_top_line = next_start_line.saturating_sub(anchor_row).min(max_scroll);
        self.history_offset_from_bottom = max_scroll.saturating_sub(next_top_line);
    }

    pub(crate) fn has_selection(&self) -> bool {
        self.sel_anchor.is_some() || self.sel_head.is_some() || self.dragging
    }

    pub(crate) fn clear_selection(&mut self) {
        self.sel_anchor = None;
        self.sel_head = None;
        self.dragging = false;
    }

    pub(crate) fn pointer_from_mouse(&self, column: u16, row: u16) -> Option<(usize, usize)> {
        let hit = self.panel_hit?;
        if column < hit.x || column >= hit.x.saturating_add(hit.w) {
            return None;
        }
        if row < hit.y || row >= hit.y.saturating_add(hit.h) {
            return None;
        }
        let col = (column - hit.x) as usize;
        let vrow = (row - hit.y) as usize;
        let gline = hit.scroll + vrow;
        if gline >= hit.total_lines {
            return None;
        }
        Some((gline, col))
    }

    pub(crate) fn left_down(&mut self, column: u16, row: u16) {
        let Some((line, col)) = self.pointer_from_mouse(column, row) else {
            self.clear_selection();
            return;
        };
        self.sel_anchor = Some((line, col));
        self.sel_head = Some((line, col));
        self.dragging = true;
    }

    pub(crate) fn left_drag(&mut self, column: u16, row: u16) {
        if !self.dragging {
            return;
        }
        let Some((line, col)) = self.pointer_from_mouse(column, row) else {
            return;
        };
        self.sel_head = Some((line, col));
    }

    pub(crate) fn left_up(&mut self) {
        self.dragging = false;
    }

    pub(crate) fn copy_selection(&mut self) -> Result<(), String> {
        let (Some(a), Some(b)) = (self.sel_anchor, self.sel_head) else {
            return Ok(());
        };
        let max_line = self.plain_rows.len().saturating_sub(1);
        let clamp = |(l, c): (usize, usize)| (l.min(max_line), c);
        let a = CellPointer {
            line: clamp(a).0,
            col: a.1,
        };
        let b = CellPointer {
            line: clamp(b).0,
            col: b.1,
        };
        let norm = normalize_selection(a, b);
        let text = self.plain_rows.selection_plain_text(norm);
        if text.is_empty() {
            return Ok(());
        }
        arboard::Clipboard::new()
            .map_err(|e| e.to_string())?
            .set_text(text)
            .map_err(|e| e.to_string())?;
        self.clear_selection();
        Ok(())
    }

    fn sync_selection_to_bounds(&mut self, max_line: usize) {
        let clamp = |(l, c): (usize, usize)| (l.min(max_line), c);
        if let Some(point) = &mut self.sel_anchor {
            *point = clamp(*point);
        }
        if let Some(point) = &mut self.sel_head {
            *point = clamp(*point);
        }
    }

    fn message_start_line(&self, message_id: usize) -> Option<usize> {
        self.message_ranges
            .iter()
            .find(|range| range.message_id == message_id)
            .map(|range| range.start_line)
    }
}
impl TuiShell {
    pub fn note_conversation_panel(
        &mut self,
        hit: ConversationPanelHit,
        plain_rows: PlainHistoryRows,
        message_ranges: Arc<Vec<ConversationMessageRenderRange>>,
    ) {
        self.conversation
            .note_panel(hit, plain_rows, message_ranges);
    }

    pub fn apply_render_feedback(&mut self, feedback: UiRenderFeedback) {
        if let Some(conversation) = feedback.conversation_panel {
            self.conversation.history_offset_from_bottom = conversation.history_offset_from_bottom;
            self.note_conversation_panel(
                conversation.hit,
                conversation.plain_rows,
                conversation.message_ranges,
            );
        }

        if let Some(scroll_offset) = feedback.bottom_form_scroll_offset {
            self.sync_active_bottom_form_scroll(scroll_offset);
        }

        if let Some(offset) = feedback.subagent_history_offset_from_bottom {
            self.subagent.history_offset_from_bottom = offset;
        }

        if let Some(width) = feedback.input_inner_width {
            self.input.set_wrap_width(width);
        }
    }

    pub fn has_conversation_selection(&self) -> bool {
        self.conversation.has_selection()
    }

    pub fn clear_conversation_selection(&mut self) {
        self.conversation.clear_selection();
    }

    pub fn conversation_left_down(&mut self, column: u16, row: u16) {
        self.conversation.left_down(column, row);
    }

    pub fn conversation_left_drag(&mut self, column: u16, row: u16) {
        self.conversation.left_drag(column, row);
    }

    pub fn conversation_left_up(&mut self) {
        self.conversation.left_up();
    }

    pub fn copy_conversation_selection(&mut self) -> Result<(), String> {
        self.conversation.copy_selection()
    }

    pub fn scroll_history_up(&mut self, lines: usize) {
        self.conversation.history_offset_from_bottom = self
            .conversation
            .history_offset_from_bottom
            .saturating_add(lines);
    }

    pub fn scroll_history_down(&mut self, lines: usize) {
        self.conversation.history_offset_from_bottom = self
            .conversation
            .history_offset_from_bottom
            .saturating_sub(lines);
    }

    pub fn scroll_history_to_top(&mut self) {
        self.conversation.history_offset_from_bottom = usize::MAX;
    }

    pub fn scroll_history_to_bottom(&mut self) {
        self.conversation.history_offset_from_bottom = 0;
    }

    fn is_any_picker_active(&self) -> bool {
        self.is_model_picker_active()
            || self.is_language_picker_active()
            || self.is_approval_picker_active()
            || self.is_tui_picker_active()
            || self.is_mode_picker_active()
            || self.is_thread_picker_active()
            || self.is_rewind_picker_active()
            || self.is_fork_picker_active()
            || self.is_subagent_picker_active()
            || self.is_image_picker_active()
    }

    pub fn blocks_conversation_mouse_selection(&self) -> bool {
        self.is_subagent_view_active()
            || self.is_bottom_form_active()
            || self.is_marketplace_view_active()
            || self.is_any_picker_active()
    }

    fn step_active_picker_scroll(&mut self, up: bool) -> bool {
        if self.is_model_picker_active() {
            if up {
                self.select_prev_model();
            } else {
                self.select_next_model();
            }
            return true;
        }
        if self.is_language_picker_active() {
            if up {
                self.select_prev_language();
            } else {
                self.select_next_language();
            }
            return true;
        }
        if self.is_approval_picker_active() {
            if up {
                self.select_prev_approval_level();
            } else {
                self.select_next_approval_level();
            }
            return true;
        }
        if self.is_tui_picker_active() {
            if up {
                self.select_prev_tui_mode();
            } else {
                self.select_next_tui_mode();
            }
            return true;
        }
        if self.is_mode_picker_active() {
            if up {
                self.select_prev_mode();
            } else {
                self.select_next_mode();
            }
            return true;
        }
        if self.is_thread_picker_active() {
            if up {
                self.select_prev_thread();
            } else {
                self.select_next_thread();
            }
            return true;
        }
        if self.is_rewind_picker_active() {
            if up {
                self.select_prev_rewind_target();
            } else {
                self.select_next_rewind_target();
            }
            return true;
        }
        if self.is_fork_picker_active() {
            if up {
                self.select_prev_fork_target();
            } else {
                self.select_next_fork_target();
            }
            return true;
        }
        if self.is_subagent_picker_active() {
            if up {
                self.select_prev_subagent();
            } else {
                self.select_next_subagent();
            }
            return true;
        }
        if self.is_image_picker_active() {
            if up {
                self.select_prev_image();
            } else {
                self.select_next_image();
            }
            return true;
        }
        false
    }

    pub fn scroll_active_overlay_up(&mut self, lines: usize) -> bool {
        if self.is_subagent_view_active() {
            self.scroll_subagent_view_up(lines);
            return true;
        }
        if self.scroll_active_bottom_form_up(lines) {
            return true;
        }
        if self.is_marketplace_view_active() {
            self.marketplace_move_selection_prev();
            return true;
        }
        self.step_active_picker_scroll(true)
    }

    pub fn scroll_active_overlay_down(&mut self, lines: usize) -> bool {
        if self.is_subagent_view_active() {
            self.scroll_subagent_view_down(lines);
            return true;
        }
        if self.scroll_active_bottom_form_down(lines) {
            return true;
        }
        if self.is_marketplace_view_active() {
            self.marketplace_move_selection_next();
            return true;
        }
        self.step_active_picker_scroll(false)
    }
}

#[cfg(test)]
mod tests {
    use super::ConversationUiState;
    use crate::{
        ui::{ConversationMessageRenderRange, PlainHistoryRows},
        view::ConversationPanelHit,
    };
    use std::sync::Arc;

    #[test]
    fn rewind_anchor_preserves_selected_row_across_large_message_gaps() {
        let mut state = ConversationUiState {
            history_offset_from_bottom: 60,
            ..ConversationUiState::default()
        };
        state.note_panel(
            ConversationPanelHit {
                x: 0,
                y: 0,
                w: 80,
                h: 20,
                scroll: 20,
                total_lines: 100,
            },
            PlainHistoryRows::default(),
            Arc::new(vec![
                ConversationMessageRenderRange {
                    message_id: 2,
                    start_line: 25,
                    end_line: 25,
                },
                ConversationMessageRenderRange {
                    message_id: 4,
                    start_line: 60,
                    end_line: 60,
                },
            ]),
        );

        state.anchor_rewind_message_to_current_row(2, 4);

        let max_scroll = 100usize.saturating_sub(20);
        let next_top_line = max_scroll.saturating_sub(state.history_offset_from_bottom);

        assert_eq!(next_top_line, 55);
        assert_eq!(60usize.saturating_sub(next_top_line), 5);
    }

    #[test]
    fn rewind_navigation_keeps_selected_message_on_screen_with_wrapped_history() {
        use crate::{
            model_registry::AppConfig,
            ports::ApprovalLevel,
            ui::{UiRenderFeedback, UiRuntimeState, draw_ui},
            view::{MainInputMode, MessageRole, RewindPickerView, ThreadMessage, TuiViewModel},
        };
        use ratatui::{Terminal, backend::TestBackend};
        use std::{borrow::Cow, collections::HashMap};

        let messages = vec![
            ThreadMessage::new(MessageRole::User, "TURN_ONE_MARKER"),
            ThreadMessage::new(
                MessageRole::Agent,
                "Wrapped assistant paragraph one with many words so it expands across many visual rows inside a narrow conversation panel.",
            ),
            ThreadMessage::new(MessageRole::User, "TURN_TWO_MARKER"),
            ThreadMessage::new(
                MessageRole::Agent,
                "Wrapped assistant paragraph two with many words so logical and visual line indices diverge sharply before the later prompts.",
            ),
            ThreadMessage::new(MessageRole::User, "TURN_THREE_MARKER"),
            ThreadMessage::new(
                MessageRole::Agent,
                "Wrapped assistant paragraph three with additional text to ensure the history exceeds the terminal viewport height.",
            ),
            ThreadMessage::new(MessageRole::User, "TURN_FOUR_MARKER"),
        ];

        let mut state = ConversationUiState::default();
        let mut runtime = UiRuntimeState::default();
        let mut terminal = Terminal::new(TestBackend::new(28, 12)).expect("test terminal");

        let draw_and_capture = |terminal: &mut Terminal<TestBackend>,
                                runtime: &mut UiRuntimeState,
                                state: &mut ConversationUiState,
                                selected_message_id: usize|
         -> String {
            let app = TuiViewModel {
                input: Cow::Borrowed(""),
                input_cursor: 0,
                input_mode: MainInputMode::Agent,
                shell_mode_active: false,
                pending_image_paths: Cow::Owned(vec![]),
                pending_mcp_resources: Cow::Owned(vec![]),
                loop_enabled: false,
                approval_level: ApprovalLevel::Default,
                history_truncated_before: 0,
                messages: Cow::Borrowed(&messages),
                assistant_aux_by_message: Cow::Owned(HashMap::new()),
                config: Cow::Owned(AppConfig::default()),
                show_aux_details: false,
                input_suggestion_kind: None,
                input_suggestion_loading: false,
                slash_suggestions: Cow::Owned(vec![]),
                selected_suggestion: 0,
                rewind_picker: Some(RewindPickerView {
                    selected_message_id,
                    selectable_message_ids: vec![1, 3, 5, 7],
                }),
                fork_picker: None,
                model_picker_active: false,
                model_picker_index: 0,
                model_picker_items: Cow::Owned(vec![]),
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
                thread_picker_sessions: Cow::Owned(vec![]),
                subagent_picker_active: false,
                subagent_picker_index: 0,
                subagent_sessions: vec![],
                subagent_view: None,
                subagent_history_offset_from_bottom: 0,
                pending_subagent_approval: None,
                subagent_approval_input: None,
                image_picker_active: false,
                image_picker_index: 0,
                image_picker_files: Cow::Owned(vec![]),
                marketplace_view: None,
                bottom_form: None,
                history_offset_from_bottom: state.history_offset_from_bottom,
                pending_response_active: false,
                move_background_hint_visible: false,
                pending_assistant_msg_index: None,
                pending_aux: None,
                thinking_spinner_index: 0,
                persisted_standalone_pending_aux: None,
                persisted_standalone_pending_aux_anchor: None,
                cli_ui_hooks: Cow::Owned(vec![]),
                todo_strip: None,
                conversation_sel_anchor: None,
                conversation_sel_head: None,
                inline_mode: false,
                committed_history_messages: 0,
                committed_trailing_standalone_aux: false,
                context_usage: None,
                daemon_reconnecting: false,
                direction: crate::locale::TextDirection::Ltr,
            };

            let mut feedback = UiRenderFeedback::default();
            terminal
                .draw(|frame| {
                    feedback = draw_ui(frame, &app, runtime);
                })
                .expect("draw_ui succeeds");
            let panel = feedback
                .conversation_panel
                .expect("conversation panel feedback");
            state.history_offset_from_bottom = panel.history_offset_from_bottom;
            state.note_panel(panel.hit, panel.plain_rows, panel.message_ranges);

            let buf = terminal.backend().buffer();
            let mut rendered = String::new();
            for y in panel.hit.y..panel.hit.y.saturating_add(panel.hit.h) {
                for x in panel.hit.x..panel.hit.x.saturating_add(panel.hit.w) {
                    rendered.push_str(buf[(x, y)].symbol());
                }
                rendered.push('\n');
            }
            rendered
        };

        let targets = [
            (7usize, "TURN_FOUR_MARKER"),
            (5usize, "TURN_THREE_MARKER"),
            (3usize, "TURN_TWO_MARKER"),
            (1usize, "TURN_ONE_MARKER"),
        ];

        // Start at bottom on the latest user turn.
        let initial_screen =
            draw_and_capture(&mut terminal, &mut runtime, &mut state, targets[0].0);
        assert!(
            initial_screen.contains(targets[0].1),
            "initial target missing from viewport:\n{initial_screen}"
        );

        // Step up through all earlier turns.
        for pair in targets.windows(2) {
            state.anchor_rewind_message_to_current_row(pair[0].0, pair[1].0);
            let screen = draw_and_capture(&mut terminal, &mut runtime, &mut state, pair[1].0);
            assert!(
                screen.contains(pair[1].1),
                "stepping up from {} to {} hid target off-screen:\n{screen}",
                pair[0].0,
                pair[1].0
            );
        }

        // Step back down through all later turns.
        let forward_targets = [
            (1usize, "TURN_ONE_MARKER"),
            (3usize, "TURN_TWO_MARKER"),
            (5usize, "TURN_THREE_MARKER"),
            (7usize, "TURN_FOUR_MARKER"),
        ];
        for pair in forward_targets.windows(2) {
            state.anchor_rewind_message_to_current_row(pair[0].0, pair[1].0);
            let screen = draw_and_capture(&mut terminal, &mut runtime, &mut state, pair[1].0);
            assert!(
                screen.contains(pair[1].1),
                "stepping down from {} to {} hid target off-screen:\n{screen}",
                pair[0].0,
                pair[1].0
            );
        }
    }
}
