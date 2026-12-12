use super::super::*;
use super::split_first_token;

impl TuiShell {
    pub(crate) fn handle_rewind_slash(&mut self, message: &str) {
        self.discard_last_matching_user_command(message);
        let tail = message.strip_prefix("/rewind").map(str::trim).unwrap_or("");
        if tail.is_empty() {
            self.open_rewind_picker();
            return;
        }
        self.handle_rewind_with_args(tail);
    }

    fn handle_rewind_with_args(&mut self, rest: &str) {
        let Some((index_text, replacement_text)) = split_first_token(rest) else {
            self.push_agent_message(t!("tui.session.rewind.usage").into_owned());
            return;
        };

        let Ok(target_ordinal) = index_text.parse::<usize>() else {
            self.push_agent_message(
                t!("tui.session.rewind.invalid_ordinal", value = index_text).into_owned(),
            );
            return;
        };
        if target_ordinal == 0 {
            self.push_agent_message(t!("tui.session.rewind.ordinal_from_one").into_owned());
            return;
        }

        let targets = self.rewind_targets();
        let Some((message_id, _preview)) = targets
            .get(target_ordinal - 1)
            .map(|(_, message_id, preview)| (*message_id, preview.clone()))
        else {
            self.push_agent_message(
                t!("tui.session.rewind.not_found", ordinal = target_ordinal).into_owned(),
            );
            return;
        };

        let result = if replacement_text.trim().is_empty() {
            self.rewind_to_message(message_id)
        } else {
            self.rewind_message_and_submit(message_id, replacement_text)
        };
        if let Err(err) = result {
            self.push_agent_message(t!("tui.session.rewind.failed", err = err).into_owned());
        }
    }

    pub fn open_rewind_picker(&mut self) {
        if self.runtime.is_busy() {
            self.push_agent_message(t!("tui.busy.pending_reply").into_owned());
            return;
        }
        let targets = self.rewind_targets();
        if targets.is_empty() {
            self.push_agent_message(t!("tui.session.rewind.empty").into_owned());
            return;
        }
        self.reset_primary_picker_overlay();
        self.clear_conversation_selection();
        self.enter_rewind_picker_mode(targets.len().saturating_sub(1));
        self.scroll_history_to_bottom();
    }

    pub fn cancel_rewind_picker(&mut self) {
        self.exit_rewind_picker_mode();
        self.scroll_history_to_bottom();
    }

    pub fn select_next_rewind_target(&mut self) {
        let targets = self.rewind_targets();
        let Some((prev, next)) = self.overlay.step_rewind(targets.len(), true) else {
            return;
        };
        let current_message_id = targets[prev].1;
        let next_message_id = targets[next].1;
        self.conversation
            .anchor_rewind_message_to_current_row(current_message_id, next_message_id);
    }

    pub fn select_prev_rewind_target(&mut self) {
        let targets = self.rewind_targets();
        let Some((prev, next)) = self.overlay.step_rewind(targets.len(), false) else {
            return;
        };
        let current_message_id = targets[prev].1;
        let next_message_id = targets[next].1;
        self.conversation
            .anchor_rewind_message_to_current_row(current_message_id, next_message_id);
    }

    pub fn confirm_rewind_picker(&mut self) {
        let Some(selected_index) = self.overlay.rewind_index() else {
            self.cancel_rewind_picker();
            return;
        };
        let Some((message_id, _preview)) = self
            .rewind_targets()
            .get(selected_index)
            .map(|(_, message_id, preview)| (*message_id, preview.clone()))
        else {
            self.cancel_rewind_picker();
            return;
        };

        self.cancel_rewind_picker();
        if let Err(err) = self.rewind_to_message(message_id) {
            self.push_agent_message(t!("tui.session.rewind.failed", err = err).into_owned());
        }
    }

    pub fn is_rewind_picker_active(&self) -> bool {
        self.overlay.is_rewind()
    }

    pub(in crate::tui) fn rewind_targets(&self) -> Vec<(usize, usize, String)> {
        let rewindable = crate::tui::rewindable_user_rows(
            &self.messages,
            &self.persisted_rows(),
            |message_id| self.runtime.can_rewind_message(message_id),
        );
        rewindable
            .into_iter()
            .enumerate()
            .map(|(ordinal, (view_index, _))| {
                let content = &self.messages[view_index].content;
                (
                    ordinal + 1,
                    // The picker addresses rows of the view by position.
                    view_index + 1,
                    if content.trim().is_empty() {
                        t!("ui.rewind.empty_message").into_owned()
                    } else {
                        truncate_rewind_preview(content)
                    },
                )
            })
            .collect()
    }

    pub(crate) fn handle_fork_slash(&mut self, message: &str) {
        self.discard_last_matching_user_command(message);
        let tail = message.strip_prefix("/fork").map(str::trim).unwrap_or("");
        if !tail.is_empty() {
            self.push_agent_message(t!("tui.session.fork.usage").into_owned());
            return;
        }
        self.open_fork_picker();
    }

    pub fn open_fork_picker(&mut self) {
        if self.runtime.is_busy() {
            self.push_agent_message(t!("tui.busy.pending_reply").into_owned());
            return;
        }
        let targets = self.fork_targets();
        if targets.is_empty() {
            self.push_agent_message(t!("tui.session.fork.empty").into_owned());
            return;
        }
        self.reset_primary_picker_overlay();
        self.clear_conversation_selection();
        self.enter_fork_picker_mode(targets.len().saturating_sub(1));
        self.scroll_history_to_bottom();
    }

    pub fn cancel_fork_picker(&mut self) {
        self.exit_fork_picker_mode();
        self.scroll_history_to_bottom();
    }

    pub fn select_next_fork_target(&mut self) {
        let targets = self.fork_targets();
        let Some((prev, next)) = self.overlay.step_fork(targets.len(), true) else {
            return;
        };
        let current_message_id = targets[prev].1;
        let next_message_id = targets[next].1;
        self.conversation
            .anchor_rewind_message_to_current_row(current_message_id, next_message_id);
    }

    pub fn select_prev_fork_target(&mut self) {
        let targets = self.fork_targets();
        let Some((prev, next)) = self.overlay.step_fork(targets.len(), false) else {
            return;
        };
        let current_message_id = targets[prev].1;
        let next_message_id = targets[next].1;
        self.conversation
            .anchor_rewind_message_to_current_row(current_message_id, next_message_id);
    }

    pub fn confirm_fork_picker(&mut self) {
        let Some(selected_index) = self.overlay.fork_index() else {
            self.cancel_fork_picker();
            return;
        };
        let Some((message_id, _preview)) = self
            .fork_targets()
            .get(selected_index)
            .map(|(_, message_id, preview)| (*message_id, preview.clone()))
        else {
            self.cancel_fork_picker();
            return;
        };

        self.cancel_fork_picker();
        if let Err(err) = self.fork_to_message(message_id) {
            self.push_agent_message(t!("tui.session.fork.failed", err = err).into_owned());
        }
    }

    pub fn is_fork_picker_active(&self) -> bool {
        self.overlay.is_fork()
    }

    pub(in crate::tui) fn fork_targets(&self) -> Vec<(usize, usize, String)> {
        let mut targets = Vec::new();
        for (index, message) in self.messages.iter().enumerate() {
            let message_id = index + 1;
            if message.role != MessageRole::Agent {
                continue;
            }
            if self.pending_assistant_msg_index == Some(index) {
                continue;
            }
            let preview = if !message.content.trim().is_empty() {
                truncate_rewind_preview(&message.content)
            } else if let Some(tool) = message.tool_block.as_ref() {
                truncate_rewind_preview(&tool.headline)
            } else {
                t!("ui.fork.empty_message").into_owned()
            };
            targets.push((targets.len() + 1, message_id, preview));
        }
        targets
    }

    fn discard_last_matching_user_command(&mut self, command: &str) {
        let should_pop = self.messages.last().is_some_and(|message| {
            message.role == MessageRole::User
                && message.tool_block.is_none()
                && message.content.trim() == command.trim()
        });
        if should_pop {
            self.messages.pop();
        }
    }
}

pub(super) fn truncate_rewind_preview(input: &str) -> String {
    let single_line = input.lines().next().unwrap_or("").trim();
    let chars = single_line.chars().collect::<Vec<_>>();
    if chars.len() <= 48 {
        return single_line.to_string();
    }

    let mut out = chars.into_iter().take(48).collect::<String>();
    out.push('…');
    out
}
