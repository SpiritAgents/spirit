use super::super::*;
use super::split_first_token;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum HistoryPickerKind {
    Rewind,
    Fork,
}

impl HistoryPickerKind {
    fn empty_message(self) -> String {
        match self {
            Self::Rewind => t!("tui.session.rewind.empty").into_owned(),
            Self::Fork => t!("tui.session.fork.empty").into_owned(),
        }
    }

    fn failed_message(self, err: &anyhow::Error) -> String {
        match self {
            Self::Rewind => t!("tui.session.rewind.failed", err = err).into_owned(),
            Self::Fork => t!("tui.session.fork.failed", err = err).into_owned(),
        }
    }
}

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
        let Some(message_id) = targets
            .get(target_ordinal - 1)
            .map(|(_, message_id, _)| *message_id)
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
        self.open_history_picker(HistoryPickerKind::Rewind);
    }

    pub fn cancel_rewind_picker(&mut self) {
        self.cancel_history_picker(HistoryPickerKind::Rewind);
    }

    pub fn select_next_rewind_target(&mut self) {
        self.step_history_picker(HistoryPickerKind::Rewind, true);
    }

    pub fn select_prev_rewind_target(&mut self) {
        self.step_history_picker(HistoryPickerKind::Rewind, false);
    }

    pub fn confirm_rewind_picker(&mut self) {
        self.confirm_history_picker(HistoryPickerKind::Rewind);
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
        self.open_history_picker(HistoryPickerKind::Fork);
    }

    pub fn cancel_fork_picker(&mut self) {
        self.cancel_history_picker(HistoryPickerKind::Fork);
    }

    pub fn select_next_fork_target(&mut self) {
        self.step_history_picker(HistoryPickerKind::Fork, true);
    }

    pub fn select_prev_fork_target(&mut self) {
        self.step_history_picker(HistoryPickerKind::Fork, false);
    }

    pub fn confirm_fork_picker(&mut self) {
        self.confirm_history_picker(HistoryPickerKind::Fork);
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

    fn history_picker_targets(&self, kind: HistoryPickerKind) -> Vec<(usize, usize, String)> {
        match kind {
            HistoryPickerKind::Rewind => self.rewind_targets(),
            HistoryPickerKind::Fork => self.fork_targets(),
        }
    }

    fn open_history_picker(&mut self, kind: HistoryPickerKind) {
        if self.runtime.is_busy() {
            self.push_agent_message(t!("tui.busy.pending_reply").into_owned());
            return;
        }
        let targets = self.history_picker_targets(kind);
        if targets.is_empty() {
            self.push_agent_message(kind.empty_message());
            return;
        }
        self.reset_primary_picker_overlay();
        self.clear_conversation_selection();
        let initial_index = targets.len().saturating_sub(1);
        match kind {
            HistoryPickerKind::Rewind => self.enter_rewind_picker_mode(initial_index),
            HistoryPickerKind::Fork => self.enter_fork_picker_mode(initial_index),
        }
        self.scroll_history_to_bottom();
    }

    fn cancel_history_picker(&mut self, kind: HistoryPickerKind) {
        match kind {
            HistoryPickerKind::Rewind => self.exit_rewind_picker_mode(),
            HistoryPickerKind::Fork => self.exit_fork_picker_mode(),
        }
        self.scroll_history_to_bottom();
    }

    fn step_history_picker(&mut self, kind: HistoryPickerKind, forward: bool) {
        let targets = self.history_picker_targets(kind);
        let step = match kind {
            HistoryPickerKind::Rewind => self.overlay.step_rewind(targets.len(), forward),
            HistoryPickerKind::Fork => self.overlay.step_fork(targets.len(), forward),
        };
        let Some((prev, next)) = step else {
            return;
        };
        let current_message_id = targets[prev].1;
        let next_message_id = targets[next].1;
        self.conversation
            .anchor_rewind_message_to_current_row(current_message_id, next_message_id);
    }

    fn confirm_history_picker(&mut self, kind: HistoryPickerKind) {
        let selected_index = match kind {
            HistoryPickerKind::Rewind => self.overlay.rewind_index(),
            HistoryPickerKind::Fork => self.overlay.fork_index(),
        };
        let Some(selected_index) = selected_index else {
            self.cancel_history_picker(kind);
            return;
        };
        let Some(message_id) = self
            .history_picker_targets(kind)
            .get(selected_index)
            .map(|(_, message_id, _)| *message_id)
        else {
            self.cancel_history_picker(kind);
            return;
        };

        self.cancel_history_picker(kind);
        let result = match kind {
            HistoryPickerKind::Rewind => self.rewind_to_message(message_id),
            HistoryPickerKind::Fork => self.fork_to_message(message_id),
        };
        if let Err(err) = result {
            self.push_agent_message(kind.failed_message(&err));
        }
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
