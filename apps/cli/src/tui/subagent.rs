use super::*;

#[derive(Default)]
pub(crate) struct SubagentUiState {
    pub(crate) view: Option<SubagentSessionDetailView>,
    pub(crate) history_offset_from_bottom: usize,
    pub(crate) approval_input: String,
    pub(crate) approval_input_cursor: usize,
    pub(crate) approval_input_active: bool,
}

impl SubagentUiState {
    pub(crate) fn close_view(&mut self) {
        self.view = None;
        self.history_offset_from_bottom = 0;
        self.clear_approval_input();
    }

    pub(crate) fn clear_approval_input(&mut self) {
        self.approval_input.clear();
        self.approval_input_cursor = 0;
        self.approval_input_active = false;
    }
}

// Mirror bodyAfterUserMessageMeta: an incomplete header is ordinary user text.
fn user_message_body(mut text: &str) -> Option<&str> {
    for (open, close) in [
        ("<active_skill>", "</active_skill>"),
        ("<mcp_app_context>", "</mcp_app_context>"),
        (
            "<dispatched_from_thread_id>",
            "</dispatched_from_thread_id>",
        ),
    ] {
        if let Some(rest) = text.strip_prefix(open) {
            let (_, after) = rest.split_once(close)?;
            text = after.strip_prefix('\n').unwrap_or(after);
        }
    }
    let (line, body) = text.split_once('\n')?;
    let timestamp = line
        .strip_prefix("<user_message_at>")?
        .strip_suffix("</user_message_at>")?;
    (!timestamp.is_empty()).then_some(body)
}

/// A subagent hears from its own user thread and that thread's subagents, unless mapped otherwise.
/// The task it starts with is not an internal message.
fn message_sender(
    text: &str,
    is_task: bool,
    external_senders: &HashMap<String, SenderThread>,
) -> Option<MessageSender> {
    user_message_body(text)?;
    let (meta, _) = text.split_once("<user_message_at>")?;
    let (_, rest) = meta.rsplit_once("<dispatched_from_thread_id>")?;
    let (sender_id, _) = rest.split_once("</dispatched_from_thread_id>")?;
    match external_senders.get(sender_id) {
        Some(thread) => Some(MessageSender::Thread(thread.clone())),
        None => (!is_task).then_some(MessageSender::Internal),
    }
}

fn merge_live_messages(messages: &mut Vec<ThreadMessage>, live: &[ThreadMessage]) {
    let live: Vec<_> = live
        .iter()
        .filter(|m| !m.content.trim().is_empty())
        .collect();
    if live.is_empty() {
        return;
    }
    // A client can join midway through a thread. Match contiguous rows, including a
    // still-streaming last reply, so repeated answers on separate turns stay visible.
    let overlap = (1..=messages.len().min(live.len()))
        .rev()
        .find(|&count| {
            let stored = &messages[messages.len() - count..];
            stored.iter().zip(&live).enumerate().all(|(i, (a, b))| {
                a.role == b.role
                    && (a.content.trim() == b.content.trim()
                        || (i + 1 == live.len()
                            && a.role == MessageRole::Agent
                            && a.content.trim().starts_with(b.content.trim())))
            })
        })
        .unwrap_or(0);
    messages.extend(live.into_iter().skip(overlap).cloned());
}

impl TuiShell {
    pub(super) fn subagent_summary_view(
        summary: &SubagentSessionSummary,
    ) -> SubagentSessionSummaryView {
        SubagentSessionSummaryView {
            session_id: summary.session_id.clone(),
            title: summary.title.clone(),
            status: summary.status,
            latest_message: summary.latest_message.clone(),
        }
    }

    fn subagent_detail_view(
        archive: &SubagentSessionArchiveEntry,
        live_messages: &[ThreadMessage],
        pending_aux: Option<crate::view::PendingAssistantAux>,
    ) -> SubagentSessionDetailView {
        let mut messages = Vec::new();
        let title = archive.summary.title.trim();
        if !title.is_empty() && !archive.llm_history.iter().any(|entry| entry.role == "user") {
            messages.push(ThreadMessage::new(MessageRole::User, title));
        }
        let task = archive
            .llm_history
            .iter()
            .position(|entry| entry.role == "user");
        for (index, entry) in archive.llm_history.iter().enumerate() {
            let text = entry.text_content();
            let (role, body) = match entry.role.as_str() {
                "user" => (MessageRole::User, user_message_body(&text).unwrap_or(&text)),
                "assistant" => (MessageRole::Agent, text.as_str()),
                _ => continue,
            };
            if !body.trim().is_empty() {
                let sender = (role == MessageRole::User)
                    .then(|| message_sender(&text, task == Some(index), &archive.external_senders))
                    .flatten();
                messages.push(ThreadMessage {
                    sender,
                    ..ThreadMessage::new(role, body)
                });
            }
        }
        merge_live_messages(&mut messages, live_messages);
        messages.retain(|message| !message.is_internal());
        if let Some(output) = archive.summary.final_output.as_deref()
            && !output.trim().is_empty()
            && !messages.last().is_some_and(|message| {
                message.role == MessageRole::Agent && message.content.trim() == output.trim()
            })
        {
            messages.push(ThreadMessage::new(MessageRole::Agent, output));
        }

        SubagentSessionDetailView {
            summary: Self::subagent_summary_view(&archive.summary),
            messages,
            pending_aux,
            final_output: archive.summary.final_output.clone(),
            error: archive.summary.error.clone(),
        }
    }

    pub fn is_subagent_picker_active(&self) -> bool {
        self.overlay.is_subagent()
    }

    pub fn is_subagent_view_active(&self) -> bool {
        self.subagent.view.is_some()
    }

    pub fn has_active_subagent_viewer_approval(&self) -> bool {
        self.active_view_pending_subagent_approval().is_some()
    }

    pub fn is_subagent_approval_input_active(&self) -> bool {
        self.subagent.approval_input_active && self.has_active_subagent_viewer_approval()
    }

    pub fn begin_subagent_approval_input(&mut self) {
        if self.active_view_pending_subagent_approval().is_none() {
            return;
        }

        self.subagent.approval_input_active = true;
        self.subagent.approval_input_cursor = self.subagent_approval_input_len_chars();
    }

    pub fn cancel_subagent_approval_input(&mut self) {
        self.clear_subagent_approval_input_state();
    }

    pub fn respond_to_active_subagent_approval(&mut self, message: &str) {
        if self.active_view_pending_subagent_approval().is_none() {
            return;
        }

        self.runtime.respond_to_pending_tool_approval(message);
        self.apply_runtime_events();
        self.clear_subagent_approval_input_state();
        self.refresh_active_subagent_view();
    }

    pub fn submit_subagent_approval_input(&mut self) {
        if !self.is_subagent_approval_input_active() {
            return;
        }

        let message = self.subagent.approval_input.trim().to_string();
        if message.is_empty() {
            return;
        }

        self.respond_to_active_subagent_approval(&message);
    }

    pub fn move_subagent_approval_cursor_left(&mut self) {
        if self.is_subagent_approval_input_active() && self.subagent.approval_input_cursor > 0 {
            self.subagent.approval_input_cursor = crate::bidi::prev_grapheme_char_index(
                &self.subagent.approval_input,
                self.subagent.approval_input_cursor,
            );
        }
    }

    pub fn move_subagent_approval_cursor_right(&mut self) {
        if self.is_subagent_approval_input_active()
            && self.subagent.approval_input_cursor < self.subagent_approval_input_len_chars()
        {
            self.subagent.approval_input_cursor = crate::bidi::next_grapheme_char_index(
                &self.subagent.approval_input,
                self.subagent.approval_input_cursor,
            );
        }
    }

    pub fn move_subagent_approval_cursor_visual_left(&mut self) {
        let dir = crate::bidi::detect_paragraph_direction(
            crate::bidi::active_paragraph_slice(
                &self.subagent.approval_input,
                self.subagent.approval_input_cursor,
            ),
            crate::locale::current_ui_direction(),
        );
        if dir.is_rtl() {
            self.move_subagent_approval_cursor_right();
        } else {
            self.move_subagent_approval_cursor_left();
        }
    }

    pub fn move_subagent_approval_cursor_visual_right(&mut self) {
        let dir = crate::bidi::detect_paragraph_direction(
            crate::bidi::active_paragraph_slice(
                &self.subagent.approval_input,
                self.subagent.approval_input_cursor,
            ),
            crate::locale::current_ui_direction(),
        );
        if dir.is_rtl() {
            self.move_subagent_approval_cursor_left();
        } else {
            self.move_subagent_approval_cursor_right();
        }
    }

    pub fn move_subagent_approval_cursor_home(&mut self) {
        if self.is_subagent_approval_input_active() {
            self.subagent.approval_input_cursor = 0;
        }
    }

    pub fn move_subagent_approval_cursor_end(&mut self) {
        if self.is_subagent_approval_input_active() {
            self.subagent.approval_input_cursor = self.subagent_approval_input_len_chars();
        }
    }

    pub fn insert_subagent_approval_char(&mut self, ch: char) {
        if !self.is_subagent_approval_input_active() {
            return;
        }

        let idx = self.subagent_approval_cursor_byte_index();
        self.subagent.approval_input.insert(idx, ch);
        self.subagent.approval_input_cursor += 1;
    }

    pub fn backspace_subagent_approval_input(&mut self) {
        if !self.is_subagent_approval_input_active() || self.subagent.approval_input_cursor == 0 {
            return;
        }

        let end = crate::bidi::clamp_char_to_grapheme_boundary(
            &self.subagent.approval_input,
            self.subagent.approval_input_cursor,
        );
        let start = crate::bidi::prev_grapheme_char_index(&self.subagent.approval_input, end);
        let start_byte = crate::bidi::char_to_byte_index(&self.subagent.approval_input, start);
        let end_byte = crate::bidi::char_to_byte_index(&self.subagent.approval_input, end);
        self.subagent.approval_input.drain(start_byte..end_byte);
        self.subagent.approval_input_cursor = start;
    }

    pub fn delete_subagent_approval_input(&mut self) {
        if !self.is_subagent_approval_input_active()
            || self.subagent.approval_input_cursor >= self.subagent_approval_input_len_chars()
        {
            return;
        }

        let start = crate::bidi::clamp_char_to_grapheme_boundary(
            &self.subagent.approval_input,
            self.subagent.approval_input_cursor,
        );
        let end = crate::bidi::next_grapheme_char_index(&self.subagent.approval_input, start);
        let start_byte = crate::bidi::char_to_byte_index(&self.subagent.approval_input, start);
        let end_byte = crate::bidi::char_to_byte_index(&self.subagent.approval_input, end);
        self.subagent.approval_input.drain(start_byte..end_byte);
        self.subagent.approval_input_cursor = start;
    }

    pub fn paste_text_into_subagent_approval(&mut self, text: &str) {
        if self.active_view_pending_subagent_approval().is_none() || text.is_empty() {
            return;
        }
        self.begin_subagent_approval_input();
        self.insert_text_into_subagent_approval(text);
    }

    pub fn paste_subagent_approval_from_clipboard(&mut self) -> Result<(), String> {
        if self.active_view_pending_subagent_approval().is_none() {
            return Ok(());
        }

        let text = arboard::Clipboard::new()
            .map_err(|e| e.to_string())?
            .get_text()
            .map_err(|e| e.to_string())?;
        let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
        self.paste_text_into_subagent_approval(&normalized);
        Ok(())
    }

    pub fn close_subagent_view(&mut self) {
        self.subagent.close_view();
    }

    pub fn scroll_subagent_view_up(&mut self, lines: usize) {
        self.subagent.history_offset_from_bottom = self
            .subagent
            .history_offset_from_bottom
            .saturating_add(lines);
    }

    pub fn scroll_subagent_view_down(&mut self, lines: usize) {
        self.subagent.history_offset_from_bottom = self
            .subagent
            .history_offset_from_bottom
            .saturating_sub(lines);
    }

    pub(super) fn open_subagent_view(&mut self, session_id: &str) {
        match self.runtime.subagent_session_archive(session_id) {
            Ok(Some(archive)) => {
                let live_messages = self.runtime.subagent_live_messages(session_id);
                let pending_aux = match self.runtime.subagent_pending_aux_state(session_id) {
                    Ok(value) => value,
                    Err(err) => {
                        self.messages.push(ThreadMessage {
                            role: MessageRole::Agent,
                            content: t!("tui.subagents.status_read_failed", err = err).into_owned(),
                            sender: None,
                            tool_block: None,
                        });
                        None
                    }
                };
                self.subagent.view = Some(Self::subagent_detail_view(
                    &archive,
                    &live_messages,
                    pending_aux,
                ));
                self.subagent.history_offset_from_bottom = 0;
                self.sync_subagent_approval_input_state();
            }
            Ok(None) => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.subagents.not_found", session_id = session_id).into_owned(),
                    sender: None,
                    tool_block: None,
                });
            }
            Err(err) => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.subagents.read_failed", err = err).into_owned(),
                    sender: None,
                    tool_block: None,
                });
            }
        }
    }

    pub(super) fn refresh_active_subagent_view(&mut self) -> bool {
        let Some(session_id) = self
            .subagent
            .view
            .as_ref()
            .map(|view| view.summary.session_id.clone())
        else {
            return false;
        };

        match self.runtime.subagent_session_archive(&session_id) {
            Ok(Some(archive)) => {
                let live_messages = self.runtime.subagent_live_messages(&session_id);
                let pending_aux = match self.runtime.subagent_pending_aux_state(&session_id) {
                    Ok(value) => value,
                    Err(err) => {
                        self.messages.push(ThreadMessage {
                            role: MessageRole::Agent,
                            content: t!("tui.subagents.status_refresh_failed", err = err)
                                .into_owned(),
                            sender: None,
                            tool_block: None,
                        });
                        None
                    }
                };
                self.subagent.view = Some(Self::subagent_detail_view(
                    &archive,
                    &live_messages,
                    pending_aux,
                ));
                self.sync_subagent_approval_input_state();
            }
            Ok(None) => {
                self.close_subagent_view();
            }
            Err(err) => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.subagents.refresh_failed", err = err).into_owned(),
                    sender: None,
                    tool_block: None,
                });
                self.close_subagent_view();
            }
        }
        true
    }

    fn active_view_pending_subagent_approval(&self) -> Option<PendingSubagentApprovalView> {
        let approval = self.runtime.pending_subagent_approval()?;
        let session_id = self.subagent.view.as_ref()?.summary.session_id.as_str();
        if approval.session_id == session_id {
            Some(approval)
        } else {
            None
        }
    }

    pub(super) fn subagent_approval_input_view(&self) -> Option<SubagentApprovalInputView> {
        if !self.is_subagent_approval_input_active() {
            return None;
        }

        Some(SubagentApprovalInputView {
            value: self.subagent.approval_input.clone(),
            cursor: self.subagent.approval_input_cursor,
        })
    }

    fn clear_subagent_approval_input_state(&mut self) {
        self.subagent.clear_approval_input();
    }

    pub(super) fn sync_subagent_approval_input_state(&mut self) {
        if self.active_view_pending_subagent_approval().is_none() {
            self.clear_subagent_approval_input_state();
            return;
        }

        self.subagent.approval_input_cursor = self
            .subagent
            .approval_input_cursor
            .min(self.subagent_approval_input_len_chars());
    }

    fn subagent_approval_input_len_chars(&self) -> usize {
        self.subagent.approval_input.chars().count()
    }

    fn subagent_approval_cursor_byte_index(&self) -> usize {
        cursor_byte_index_for_text(
            &self.subagent.approval_input,
            self.subagent.approval_input_cursor,
        )
    }

    fn insert_text_into_subagent_approval(&mut self, text: &str) {
        if !self.is_subagent_approval_input_active() || text.is_empty() {
            return;
        }

        let idx = self.subagent_approval_cursor_byte_index();
        self.subagent.approval_input.insert_str(idx, text);
        self.subagent.approval_input_cursor += text.chars().count();
    }

    pub(super) fn sync_persisted_standalone_pending_aux(&mut self) {
        let live_pending_aux = self.runtime.pending_aux_state();
        let next_persisted_standalone_pending_aux = next_persisted_standalone_pending_aux(
            self.runtime.is_busy(),
            self.pending_assistant_msg_index,
            live_pending_aux.clone(),
            self.persisted_standalone_pending_aux.clone(),
        );
        let previous_anchor = self.persisted_standalone_pending_aux_anchor;
        let next_anchor = next_persisted_standalone_pending_aux_anchor(
            self.pending_assistant_msg_index
                .or(self.last_completed_assistant_msg_index),
            live_pending_aux.as_ref(),
            next_persisted_standalone_pending_aux.as_ref(),
            self.persisted_standalone_pending_aux_anchor,
        );
        if previous_anchor != next_anchor
            && next_persisted_standalone_pending_aux
                .as_ref()
                .is_some_and(is_standalone_subagent_status_aux)
        {
            logging::log_event(&format!(
                "[tui-subagent-anchor] pending_idx={:?} prev_anchor={:?} next_anchor={:?} live_status={} persisted_status={}",
                self.pending_assistant_msg_index
                    .or(self.last_completed_assistant_msg_index),
                previous_anchor,
                next_anchor,
                live_pending_aux
                    .as_ref()
                    .map(|aux| aux.status_text.as_str())
                    .unwrap_or("<none>"),
                next_persisted_standalone_pending_aux
                    .as_ref()
                    .map(|aux| aux.status_text.as_str())
                    .unwrap_or("<none>"),
            ));
        }
        self.persisted_standalone_pending_aux_anchor = next_anchor;
        self.persisted_standalone_pending_aux = next_persisted_standalone_pending_aux;
    }

    pub(super) fn adjust_persisted_standalone_pending_aux_anchor_for_removed_message(
        &mut self,
        removed_message_index: usize,
    ) {
        self.persisted_standalone_pending_aux_anchor =
            match self.persisted_standalone_pending_aux_anchor {
                Some(anchor) if anchor == removed_message_index => None,
                Some(anchor) if anchor > removed_message_index => Some(anchor - 1),
                other => other,
            };
        self.last_completed_assistant_msg_index = match self.last_completed_assistant_msg_index {
            Some(index) if index == removed_message_index => None,
            Some(index) if index > removed_message_index => Some(index - 1),
            other => other,
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_protocol::BridgeRuntimeEvent;
    use crate::runtime_sync::RuntimeSyncState;
    use serde_json::json;

    #[test]
    fn subagent_detail_preserves_turns_across_live_drains_and_reopen() {
        let mut archive: SubagentSessionArchiveEntry = serde_json::from_value(json!({
            "summary": {
                "sessionId": "child", "parentToolCallId": "call", "title": "Short title",
                "status": "running", "startedAtUnixMs": 1, "updatedAtUnixMs": 2
            },
            "llmHistory": [
                {"role": "user", "content": [{"type": "text", "text": "<dispatched_from_thread_id>root</dispatched_from_thread_id>\n<user_message_at>1</user_message_at>\nFirst request"}]},
                {"role": "assistant", "content": [{"type": "text", "text": "Done"}]}
            ],
            "externalSenders": {"root": {"threadId": "other", "title": "Other thread"}}
        })).unwrap();
        let mut sync = RuntimeSyncState::new();
        sync.apply_subagent_bridge_events(
            "child",
            vec![BridgeRuntimeEvent::AssistantChunk {
                text: "Done".into(),
            }],
            serde_json::from_value(json!({"text": "Again"})).ok(),
        );
        sync.apply_subagent_bridge_events(
            "child",
            vec![BridgeRuntimeEvent::AssistantChunk {
                text: "Done".into(),
            }],
            None,
        );
        let live = &sync.subagent_message_cache["child"];
        let check = |archive: &SubagentSessionArchiveEntry, live: &[ThreadMessage]| {
            let view = TuiShell::subagent_detail_view(archive, live, None);
            assert_eq!(
                view.messages
                    .iter()
                    .map(|m| (m.role, m.content.as_str()))
                    .collect::<Vec<_>>(),
                vec![
                    (MessageRole::User, "First request"),
                    (MessageRole::Agent, "Done"),
                    (MessageRole::User, "Again"),
                    (MessageRole::Agent, "Done")
                ]
            );
        };
        check(&archive, live);
        archive.llm_history.extend([
            crate::ports::ArchivedLlmMessage::from_text_and_images(
                "user".into(),
                "<user_message_at>2</user_message_at>\nAgain".into(),
                vec![],
            ),
            crate::ports::ArchivedLlmMessage::from_text_and_images(
                "assistant".into(),
                "Done".into(),
                vec![],
            ),
        ]);
        archive.summary.final_output = Some("Done".into());
        check(&archive, live);
        check(&archive, &[]);
        check(
            &archive,
            &[
                ThreadMessage::new(MessageRole::Agent, ""),
                ThreadMessage::new(MessageRole::Agent, "Done"),
                ThreadMessage::new(MessageRole::User, "Again"),
                ThreadMessage::new(MessageRole::Agent, "Do"),
            ],
        );
        assert_eq!(
            TuiShell::subagent_detail_view(&archive, live, None).messages[0].sender,
            Some(MessageSender::Thread(SenderThread {
                thread_id: "other".into(),
                title: Some("Other thread".into()),
            }))
        );
    }

    #[test]
    fn subagent_detail_keeps_the_task_and_hides_later_messages_from_its_own_user_thread() {
        let archive: SubagentSessionArchiveEntry = serde_json::from_value(json!({
            "summary": {
                "sessionId": "child", "parentToolCallId": "call", "title": "Short title",
                "status": "running", "startedAtUnixMs": 1, "updatedAtUnixMs": 2
            },
            "llmHistory": [
                {"role": "user", "content": [{"type": "text", "text": "<dispatched_from_thread_id>root</dispatched_from_thread_id>\n<user_message_at>1</user_message_at>\nTask"}]},
                {"role": "user", "content": [{"type": "text", "text": "<dispatched_from_thread_id>root</dispatched_from_thread_id>\n<user_message_at>2</user_message_at>\nCorrection"}]},
                {"role": "assistant", "content": [{"type": "text", "text": "Done"}]}
            ]
        }))
        .unwrap();
        let mut sync = RuntimeSyncState::new();
        sync.apply_subagent_bridge_events(
            "child",
            vec![BridgeRuntimeEvent::AssistantChunk {
                text: "Done".into(),
            }],
            serde_json::from_value(json!({"text": "More", "sender": {"kind": "internal"}})).ok(),
        );
        let view =
            TuiShell::subagent_detail_view(&archive, &sync.subagent_message_cache["child"], None);
        assert_eq!(
            view.messages
                .iter()
                .map(|message| message.content.as_str())
                .collect::<Vec<_>>(),
            ["Task", "Done"]
        );
    }
}
