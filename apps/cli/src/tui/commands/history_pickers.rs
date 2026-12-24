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
        let tail = slash::strip_command_prefix(message, "/rewind");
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

        let targets = self.rewind_target_message_ids();
        let Some(&message_id) = targets.get(target_ordinal - 1) else {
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

    pub(in crate::tui) fn rewind_target_message_ids(&self) -> Vec<usize> {
        let rewindable = crate::tui::rewindable_user_rows(
            &self.messages,
            &self.persisted_rows(),
            |message_id| self.runtime.can_rewind_message(message_id),
        );
        rewindable
            .into_iter()
            .map(|(view_index, _)| view_index + 1)
            .collect()
    }

    pub(crate) fn handle_fork_slash(&mut self, message: &str) {
        self.discard_last_matching_user_command(message);
        let tail = slash::strip_command_prefix(message, "/fork");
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

    pub(in crate::tui) fn fork_target_message_ids(&self) -> Vec<usize> {
        let rows = self.persisted_rows();
        self.messages
            .iter()
            .enumerate()
            .filter_map(|(index, message)| {
                if rows[index].is_none()
                    || message.role != MessageRole::Agent
                    || self.pending_assistant_msg_index == Some(index)
                {
                    return None;
                }
                Some(index + 1)
            })
            .collect()
    }

    pub(in crate::tui) fn rewind_cache_key(&self) -> overlay::RewindCacheKey {
        overlay::RewindCacheKey {
            conversation_revision: self.conversation_revision,
            rewind_checkpoint_revision: self.runtime.rewind_checkpoint_revision(),
            messages_len: self.messages.len(),
            session_notices_len: self.session_notices.len(),
            last_message_role: self.messages.last().map(|message| message.role),
        }
    }

    pub(in crate::tui) fn fork_cache_key(&self) -> overlay::ForkCacheKey {
        overlay::ForkCacheKey {
            conversation_revision: self.conversation_revision,
            messages_len: self.messages.len(),
            pending_assistant_msg_index: self.pending_assistant_msg_index,
            last_message_role: self.messages.last().map(|message| message.role),
        }
    }

    fn history_picker_target_message_ids(&self, kind: HistoryPickerKind) -> Vec<usize> {
        match kind {
            HistoryPickerKind::Rewind => self.rewind_target_message_ids(),
            HistoryPickerKind::Fork => self.fork_target_message_ids(),
        }
    }

    fn ensure_cached_history_picker_targets(&mut self, kind: HistoryPickerKind) {
        let has_valid_cache = match kind {
            HistoryPickerKind::Rewind => self
                .overlay
                .cached_rewind_targets(self.rewind_cache_key())
                .is_some(),
            HistoryPickerKind::Fork => self
                .overlay
                .cached_fork_targets(self.fork_cache_key())
                .is_some(),
        };
        if !has_valid_cache {
            let ids = self.history_picker_target_message_ids(kind);
            match kind {
                HistoryPickerKind::Rewind => {
                    let key = self.rewind_cache_key();
                    self.overlay.attach_rewind_targets(ids, key);
                }
                HistoryPickerKind::Fork => {
                    let key = self.fork_cache_key();
                    self.overlay.attach_fork_targets(ids, key);
                }
            }
        }
    }

    fn open_history_picker(&mut self, kind: HistoryPickerKind) {
        if self.runtime.is_busy() {
            self.push_agent_message(t!("tui.busy.pending_reply").into_owned());
            return;
        }
        let target_ids = self.history_picker_target_message_ids(kind);
        if target_ids.is_empty() {
            self.push_agent_message(kind.empty_message());
            return;
        }
        self.reset_primary_picker_overlay();
        self.clear_conversation_selection();
        let initial_index = target_ids.len().saturating_sub(1);
        match kind {
            HistoryPickerKind::Rewind => {
                self.enter_rewind_picker_mode(initial_index);
                let key = self.rewind_cache_key();
                self.overlay.attach_rewind_targets(target_ids, key);
            }
            HistoryPickerKind::Fork => {
                self.enter_fork_picker_mode(initial_index);
                let key = self.fork_cache_key();
                self.overlay.attach_fork_targets(target_ids, key);
            }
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
        self.ensure_cached_history_picker_targets(kind);
        let total = match kind {
            HistoryPickerKind::Rewind => self
                .overlay
                .cached_rewind_targets(self.rewind_cache_key())
                .map_or(0, <[usize]>::len),
            HistoryPickerKind::Fork => self
                .overlay
                .cached_fork_targets(self.fork_cache_key())
                .map_or(0, <[usize]>::len),
        };
        let step = match kind {
            HistoryPickerKind::Rewind => self.overlay.step_rewind(total, forward),
            HistoryPickerKind::Fork => self.overlay.step_fork(total, forward),
        };
        let Some((prev, next)) = step else {
            return;
        };
        let (current_message_id, next_message_id) = match kind {
            HistoryPickerKind::Rewind => {
                let targets = self
                    .overlay
                    .cached_rewind_targets(self.rewind_cache_key())
                    .expect("cached rewind targets");
                (targets[prev], targets[next])
            }
            HistoryPickerKind::Fork => {
                let targets = self
                    .overlay
                    .cached_fork_targets(self.fork_cache_key())
                    .expect("cached fork targets");
                (targets[prev], targets[next])
            }
        };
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
        // Recompute fresh targets once on Enter so confirmation never acts on a
        // stale rewindability set (zero per-frame overhead).
        let targets = self.history_picker_target_message_ids(kind);
        let Some(&message_id) = targets.get(selected_index) else {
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
            self.pop_message();
        }
    }
}
