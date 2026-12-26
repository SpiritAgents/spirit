use std::borrow::Cow;

use super::*;
use crate::view::{ForkPickerView, RewindPickerView, TodoStripView};

impl TuiShell {
    pub fn view_model(&self) -> TuiViewModel<'_> {
        let history_truncated_before = if self.overlay.is_rewind() || self.overlay.is_fork() {
            0
        } else {
            self.messages.len().saturating_sub(VIEW_MODEL_MESSAGE_LIMIT)
        };
        let visible_messages = &self.messages[history_truncated_before..];
        let subagent_sessions = if self.overlay.is_subagent() {
            self.runtime
                .subagent_sessions()
                .iter()
                .map(Self::subagent_summary_view)
                .collect()
        } else {
            Vec::new()
        };
        let rewind_picker = self.rewind_picker_view();
        let fork_picker = self.fork_picker_view();
        let todo_strip = if self.todo_items.is_empty() {
            None
        } else {
            let completed_count = self
                .todo_items
                .iter()
                .filter(|item| item.status == "completed")
                .count();
            Some(TodoStripView {
                items: Cow::Borrowed(self.todo_items.as_slice()),
                expanded: self.todo_strip_expanded,
                completed_count,
            })
        };

        TuiViewModel {
            input: Cow::Borrowed(self.input.value.as_str()),
            input_cursor: self.input.cursor,
            composer_prediction_hint: self
                .composer_prediction()
                .map(|(_, text)| format!("{text} [→]")),
            shell_mode_active: self.input.shell_mode_active,
            pending_image_paths: Cow::Borrowed(self.runtime.session().pending_image_paths()),
            pending_mcp_resources: Cow::Borrowed(self.runtime.session().pending_mcp_resources()),
            approval_level: self.runtime.approval_level(),
            history_truncated_before,
            messages: Cow::Borrowed(visible_messages),
            assistant_aux_by_message: Cow::Borrowed(&self.assistant_aux_by_message),
            config: Cow::Borrowed(self.runtime.config()),
            workspace_root: (self.workspace_binding == WorkspaceBinding::Project)
                .then(|| self.runtime.session_workspace_root()),
            model_effort: self.runtime.active_model_effort(),
            show_aux_details: self.show_aux_details,
            input_suggestion_kind: self.current_input_suggestion_kind(),
            input_suggestion_loading: self.file_reference_index_loading,
            slash_suggestions: Cow::Borrowed(&self.slash.suggestions),
            selected_suggestion: self.slash.selected_suggestion,
            rewind_picker,
            fork_picker,
            model_picker_active: self.overlay.is_model(),
            model_picker_index: self.overlay.model_index(),
            model_picker_items: Cow::Borrowed(self.overlay.model_items()),
            language_picker_active: self.overlay.is_language(),
            language_picker_index: self.overlay.language_index(),
            approval_picker_active: self.overlay.is_approval(),
            approval_picker_index: self.overlay.approval_index(),
            tui_picker_active: self.overlay.is_tui_mode(),
            tui_picker_index: self.overlay.tui_mode_index(),
            thread_picker_active: self.overlay.is_thread(),
            thread_picker_index: self.overlay.thread_index(),
            thread_picker_sessions: Cow::Borrowed(self.overlay.thread_sessions()),
            subagent_picker_active: self.overlay.is_subagent(),
            subagent_picker_index: self.overlay.subagent_index(),
            subagent_sessions,
            subagent_view: self.subagent.view.as_ref().map(Cow::Borrowed),
            subagent_history_offset_from_bottom: self.subagent.history_offset_from_bottom,
            pending_subagent_approval: self.runtime.pending_subagent_approval(),
            subagent_approval_input: self.subagent_approval_input_view(),
            image_picker_active: self.overlay.is_image(),
            image_picker_index: self.overlay.image_index(),
            image_picker_files: Cow::Borrowed(self.overlay.image_files()),
            marketplace_view: self.build_marketplace_view_model(),
            bottom_form: self.forms.active.as_ref().map(Cow::Borrowed),
            history_offset_from_bottom: self.conversation.history_offset_from_bottom,
            pending_response_active: self.runtime.is_busy(),
            move_background_hint_visible: self.move_background_hint.visible(Instant::now()),
            pending_assistant_msg_index: self.pending_assistant_msg_index,
            pending_aux: self.runtime.pending_aux_state(),
            thinking_spinner_index: self.thinking_spinner_index,
            persisted_standalone_pending_aux: self
                .persisted_standalone_pending_aux
                .as_ref()
                .map(Cow::Borrowed),
            persisted_standalone_pending_aux_anchor: self.persisted_standalone_pending_aux_anchor,
            cli_ui_hooks: Cow::Borrowed(&self.cli_ui_hooks),
            todo_strip,
            conversation_sel_anchor: self.conversation.sel_anchor,
            conversation_sel_head: self.conversation.sel_head,
            inline_mode: self.inline_mode,
            committed_history_messages: self.inline_scrollback.committed_messages(),
            committed_trailing_standalone_aux: self
                .inline_scrollback
                .committed_trailing_standalone_aux(),
            context_usage: self.context_usage,
            daemon_reconnecting: self.runtime.is_reconnecting(),
            direction: crate::locale::current_ui_direction(),
        }
    }

    pub fn draw(&mut self, frame: &mut ratatui::Frame<'_>) -> crate::ui::UiRenderFeedback {
        self.sync_remote_control_confirmation();
        let mut ui_state =
            std::mem::replace(&mut self.ui_runtime_state, UiRuntimeState::placeholder());
        let feedback = {
            let app = self.view_model();
            crate::ui::draw_ui(frame, &app, &mut ui_state)
        };
        self.ui_runtime_state = ui_state;
        feedback
    }

    pub fn has_slash_suggestions(&self) -> bool {
        !self.slash.suggestions.is_empty()
    }

    pub fn is_input_suggestion_loading(&self) -> bool {
        self.file_reference_index_loading
    }

    pub fn is_pending_response_active(&self) -> bool {
        self.runtime.is_busy()
    }

    fn rewind_picker_view(&self) -> Option<RewindPickerView<'_>> {
        let selected_index = self.overlay.rewind_index()?;

        let selectable_message_ids =
            if let Some(cached) = self.overlay.cached_rewind_targets(self.rewind_cache_key()) {
                Cow::Borrowed(cached)
            } else {
                Cow::Owned(self.rewind_target_message_ids())
            };
        if selectable_message_ids.is_empty() {
            return None;
        }

        let selected_message_id = selectable_message_ids
            [selected_index.min(selectable_message_ids.len().saturating_sub(1))];
        Some(RewindPickerView {
            selected_message_id,
            selectable_message_ids,
        })
    }

    fn fork_picker_view(&self) -> Option<ForkPickerView<'_>> {
        let selected_index = self.overlay.fork_index()?;

        let selectable_message_ids =
            if let Some(cached) = self.overlay.cached_fork_targets(self.fork_cache_key()) {
                Cow::Borrowed(cached)
            } else {
                Cow::Owned(self.fork_target_message_ids())
            };
        if selectable_message_ids.is_empty() {
            return None;
        }

        let selected_message_id = selectable_message_ids
            [selected_index.min(selectable_message_ids.len().saturating_sub(1))];
        Some(ForkPickerView {
            selected_message_id,
            selectable_message_ids,
        })
    }
}
