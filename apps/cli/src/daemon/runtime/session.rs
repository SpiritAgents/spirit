use anyhow::{Result, anyhow};
use serde_json::{Value, json};

use crate::{
    host_protocol::{
        BridgeChatArchive, BridgeExportState, BridgeManualToolCommandStartResult,
        BridgeSubagentSessionArchiveEntry, PendingWorkspaceCapabilityTrustRequest,
        WorkspaceCapabilityTrustDecision,
    },
    host_runtime::approval_prompt_text,
    logging,
    ports::{
        ApprovalLevel, AssistantAuxArchiveEntry, ChatArchive, SubagentSessionArchiveEntry,
        SubagentSessionSummary,
    },
    rewind::TurnRewindTarget,
    thread_timeline,
    tool_ui::approval_decision_from_input,
    view::{PendingAssistantAux, PendingSubagentApprovalView, ThreadMessage},
};

use super::{DaemonRuntime, NOTIFICATION_DRAIN_TIMEOUT, timeline::StoredTimeline};

impl DaemonRuntime {
    pub fn abort(&mut self) {
        if self.daemon_failed {
            return;
        }
        if let Err(err) = self.call_daemon("session.abort", None) {
            self.handle_daemon_error(err);
        }
    }

    pub fn move_to_background(&mut self, tool_call_id: &str) -> Result<()> {
        self.call_daemon(
            "session.moveToBackground",
            Some(json!({ "toolCallId": tool_call_id })),
        )?;
        Ok(())
    }

    pub fn continue_assistant_completion(&mut self) -> Result<()> {
        self.call_daemon("session.continueAssistantCompletion", None)?;
        self.sync.is_busy_cache = true;
        self.mark_local_turn();
        Ok(())
    }

    fn send_session_start_request(&mut self, source: &str) -> Result<u64> {
        if self.daemon_failed {
            self.try_reconnect(true)?;
        }
        let session_id = self
            .session_id
            .as_deref()
            .ok_or_else(|| anyhow!("current connection has no session (host-only)"))?;
        match self.client.send_request(
            "session.runSessionStart",
            json!({ "sessionId": session_id, "source": source }),
        ) {
            Ok(id) => Ok(id),
            Err(failure) => {
                if failure.is_transport() {
                    self.daemon_failed = true;
                }
                Err(failure.into())
            }
        }
    }

    /// Starts `session.runSessionStart` asynchronously so the outer TUI event loop
    /// can handle any `workspace.trustRequested` prompt before the RPC completes.
    pub fn start_session_start(&mut self, source: &str) -> Result<()> {
        let rpc_id = self.send_session_start_request(source)?;
        self.pending_session_start_rpc_id = Some(rpc_id);
        self.pump_notifications();
        Ok(())
    }

    /// Runs `session.runSessionStart` to completion for non-interactive callers,
    /// pumping server notifications while waiting so unattended trust prompts are
    /// denied immediately instead of blocking until the daemon times out.
    pub fn run_session_start(&mut self, source: &str) -> Result<()> {
        let rpc_id = self.send_session_start_request(source)?;
        loop {
            if let Some(result) = self.client.try_take_response(rpc_id) {
                result?;
                self.sync_snapshot_remote()?;
                return Ok(());
            }
            match self.client.next_notification(NOTIFICATION_DRAIN_TIMEOUT) {
                Ok(Some(message)) => self.handle_notification(message),
                Ok(None) => {}
                Err(failure) => {
                    self.daemon_failed = true;
                    return Err(failure.into());
                }
            }
        }
    }

    /// Submits a user turn. With `rewind`, the daemon records a rewind
    /// checkpoint for that user message right before the turn starts.
    pub fn submit_user_turn(
        &mut self,
        text: String,
        explicit_images: Option<Vec<String>>,
        rewind: Option<TurnRewindTarget>,
    ) -> Result<()> {
        let mut params = json!({ "text": text });
        if let Some(images) = explicit_images {
            params["explicitImages"] = serde_json::to_value(images)?;
        }
        self.submit_session_turn("session.submitUserTurn", params, rewind)
    }

    /// Approves the recorded plan and submits the implementation turn; `rewind`
    /// works as for `submit_user_turn`.
    pub fn start_implementing(&mut self, rewind: Option<TurnRewindTarget>) -> Result<()> {
        self.submit_session_turn("session.startImplementing", json!({}), rewind)
    }

    fn submit_session_turn(
        &mut self,
        method: &str,
        mut params: Value,
        rewind: Option<TurnRewindTarget>,
    ) -> Result<()> {
        if let Some(rewind) = rewind {
            params["rewind"] = serde_json::to_value(rewind)?;
        }
        let client_turn_id = uuid::Uuid::new_v4().to_string();
        self.pending_local_client_turn_ids
            .insert(client_turn_id.clone());
        params["clientTurnId"] = json!(client_turn_id);
        logging::log_event(&format!(
            "[daemon-runtime] {method} chars={} explicit_images={}",
            params
                .get("text")
                .and_then(Value::as_str)
                .map(|text| text.chars().count())
                .unwrap_or(0),
            params
                .get("explicitImages")
                .and_then(Value::as_array)
                .map(|items| items.len())
                .unwrap_or(0)
        ));
        if let Err(err) = self.call_daemon(method, Some(params)) {
            self.pending_local_client_turn_ids.remove(&client_turn_id);
            return Err(err);
        }
        // The turn is now running (or queued); the daemon's pushed snapshots
        // maintain the busy flag from here. Set the edge locally so callers
        // that immediately check is_busy (headless loop) don't exit early.
        self.mark_turn_started();
        if let Some(rewind) = rewind {
            self.rewindable_message_ids.insert(rewind.message_id);
        }
        Ok(())
    }

    pub fn compact_history(&mut self) {
        match self.call_daemon("session.compactHistory", None) {
            Ok(_) => {
                self.sync.is_busy_cache = true;
                self.mark_local_turn();
            }
            Err(err) => self.handle_daemon_error(err),
        }
    }

    pub fn pending_aux_state(&self) -> Option<PendingAssistantAux> {
        self.sync.pending_aux_state.clone()
    }

    pub fn is_busy(&self) -> bool {
        self.sync.is_busy_cache
    }

    pub fn loop_enabled(&self) -> bool {
        self.sync.session.loop_enabled()
    }

    pub fn set_loop_enabled(&mut self, enabled: bool) -> Result<()> {
        self.call_daemon(
            "session.setLoopEnabled",
            Some(json!({ "enabled": enabled })),
        )?;
        self.sync_snapshot_remote()?;
        Ok(())
    }

    pub fn approval_level(&self) -> ApprovalLevel {
        self.sync.session.approval_level()
    }

    pub fn set_approval_level(&mut self, approval_level: ApprovalLevel) -> Result<()> {
        self.call_daemon(
            "session.setApprovalLevel",
            Some(json!({ "approvalLevel": approval_level })),
        )?;
        self.sync_snapshot_remote()?;
        Ok(())
    }

    pub fn has_pending_tool_approval(&self) -> bool {
        self.sync.pending_approval_kind.is_some()
    }

    pub fn respond_to_pending_tool_approval(&mut self, message: &str) {
        if self.daemon_failed {
            return;
        }
        let decision = approval_decision_from_input(message);
        let approval_kind = self.sync.pending_approval_kind;
        let method = match approval_kind {
            Some(crate::runtime_sync::PendingApprovalKind::Manual) => {
                "session.continuePendingManualToolApproval"
            }
            Some(crate::runtime_sync::PendingApprovalKind::Tool) => "session.replyPendingApproval",
            None => return,
        };
        let request_id = self
            .sync
            .current_pending_approval
            .as_ref()
            .and_then(|pending| pending.request_id.clone());
        match self.call_daemon(
            method,
            Some(json!({ "decision": decision, "requestId": request_id })),
        ) {
            Ok(value) => {
                if approval_kind == Some(crate::runtime_sync::PendingApprovalKind::Manual)
                    && let Err(err) = self.handle_manual_tool_command_bridge_response(&value)
                {
                    self.handle_daemon_error(err);
                }
            }
            Err(err) => self.handle_daemon_error(err),
        }
    }

    pub fn respond_to_pending_questions(
        &mut self,
        request_id: Option<&str>,
        result: &crate::ask_questions::AskQuestionsResult,
    ) -> bool {
        if self.daemon_failed {
            return false;
        }
        if let Err(err) = self.call_daemon(
            "session.replyPendingQuestions",
            Some(json!({ "result": result, "requestId": request_id })),
        ) {
            self.handle_daemon_error(err);
            return false;
        }
        true
    }

    pub fn execute_manual_tool_command(&mut self, message: &str) {
        let value = match self.call_daemon(
            "session.startManualToolCommand",
            Some(json!({ "message": message })),
        ) {
            Ok(value) => value,
            Err(err) => {
                self.handle_daemon_error(err);
                return;
            }
        };
        if let Err(err) = self.handle_manual_tool_command_bridge_response(&value) {
            self.handle_daemon_error(err);
        }
    }

    pub(crate) fn consume_completed_manual_tool_command_result(&mut self) -> Result<bool> {
        let value = self.call_daemon("session.takeCompletedManualToolCommandResult", None)?;
        if value.is_null() {
            return Ok(false);
        }
        let result: BridgeManualToolCommandStartResult = serde_json::from_value(value)?;
        self.manual_tool_command_pending = matches!(
            result,
            BridgeManualToolCommandStartResult::StartedBackground { .. }
                | BridgeManualToolCommandStartResult::RequiresApproval { .. }
        );
        self.sync.handle_manual_tool_command_result(result);
        self.mark_local_turn();
        Ok(true)
    }

    pub(crate) fn handle_manual_tool_command_bridge_response(
        &mut self,
        value: &Value,
    ) -> Result<()> {
        let result_value = if value.get("kind").is_some() {
            value.clone()
        } else {
            match value.get("result") {
                Some(nested) => nested.clone(),
                None => return Ok(()),
            }
        };
        let result: BridgeManualToolCommandStartResult = serde_json::from_value(result_value)?;
        self.manual_tool_command_pending = matches!(
            result,
            BridgeManualToolCommandStartResult::StartedBackground { .. }
                | BridgeManualToolCommandStartResult::RequiresApproval { .. }
        );
        self.sync.handle_manual_tool_command_result(result);
        self.mark_local_turn();
        Ok(())
    }

    pub fn export_llm_state(&mut self) -> Result<crate::runtime_handle::RuntimeExportState> {
        let value = self.call_daemon("session.exportState", None)?;
        let export: BridgeExportState = serde_json::from_value(value)?;
        Ok(crate::runtime_handle::RuntimeExportState {
            api_messages: export.api_messages,
            system_prompts: export.system_prompts,
            api_request_trace: export.request_trace,
        })
    }

    pub fn export_chat_archive(
        &mut self,
        messages: &[(String, String)],
        assistant_aux: &[AssistantAuxArchiveEntry],
    ) -> Result<ChatArchive> {
        Ok(self.export_live_archive(messages, assistant_aux)?.0)
    }

    pub(super) fn export_live_archive(
        &mut self,
        messages: &[(String, String)],
        assistant_aux: &[AssistantAuxArchiveEntry],
    ) -> Result<(ChatArchive, StoredTimeline)> {
        let message_values = messages
            .iter()
            .map(|(role, content)| json!({ "role": role, "content": content }))
            .collect::<Vec<_>>();
        let value = self.call_daemon(
            "session.exportArchive",
            Some(json!({ "messages": message_values, "assistantAux": assistant_aux })),
        )?;
        let mut bridge_archive: BridgeChatArchive = serde_json::from_value(value)?;
        self.exported_presentation_sequence = bridge_archive
            .presentation
            .as_ref()
            .and_then(|journal| journal.get("sequence"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        self.presentation_sequence = self
            .presentation_sequence
            .max(self.exported_presentation_sequence)
            .max(bridge_archive.desktop_presentation_sequence.unwrap_or(0));
        let desktop_messages = thread_timeline::resolve_projected_messages(
            bridge_archive.projected_messages.take(),
            bridge_archive.desktop_message_timeline.as_deref(),
        );
        let stored = StoredTimeline {
            turns: bridge_archive
                .desktop_message_timeline
                .take()
                .unwrap_or_default(),
            revision: bridge_archive
                .desktop_message_timeline_revision
                .unwrap_or(0),
        };
        let mut archive = chat_archive_from_bridge(bridge_archive);
        archive.desktop_messages = (!desktop_messages.is_empty()).then_some(desktop_messages);
        Ok((archive, stored))
    }

    // ------------------------------------------------------------ subagents

    pub fn subagent_sessions(&self) -> &[SubagentSessionSummary] {
        &self.sync.child_sessions_cache
    }

    pub fn subagent_session_archive(
        &mut self,
        session_id: &str,
    ) -> Result<Option<SubagentSessionArchiveEntry>> {
        let value = self.call_daemon(
            "session.subagentSessionArchive",
            Some(json!({ "subagentSessionId": session_id })),
        )?;
        if value.is_null() {
            return Ok(None);
        }
        let archive: BridgeSubagentSessionArchiveEntry = serde_json::from_value(value)?;
        Ok(Some(SubagentSessionArchiveEntry {
            summary: SubagentSessionSummary {
                session_id: archive.summary.session_id,
                parent_tool_call_id: archive.summary.parent_tool_call_id,
                title: archive.summary.title,
                status: archive.summary.status,
                started_at_unix_ms: archive.summary.started_at_unix_ms,
                updated_at_unix_ms: archive.summary.updated_at_unix_ms,
                completed_at_unix_ms: archive.summary.completed_at_unix_ms,
                latest_message: archive.summary.latest_message,
                final_output: archive.summary.final_output,
                error: archive.summary.error,
            },
            llm_history: archive.llm_history,
        }))
    }

    pub fn subagent_live_messages(&self, session_id: &str) -> Vec<ThreadMessage> {
        self.sync
            .subagent_message_cache
            .get(session_id)
            .cloned()
            .unwrap_or_default()
    }

    pub fn subagent_pending_aux_state(
        &mut self,
        session_id: &str,
    ) -> Result<Option<PendingAssistantAux>> {
        let value = self.call_daemon(
            "session.subagentPendingAuxState",
            Some(json!({ "subagentSessionId": session_id })),
        )?;
        if value.is_null() {
            return Ok(None);
        }
        Ok(Some(serde_json::from_value(value)?))
    }

    pub fn pending_subagent_approval(&self) -> Option<PendingSubagentApprovalView> {
        let approval = self.sync.current_pending_approval.as_ref()?;
        let session_id = approval.subagent_session_id.clone()?;
        let (_, prompt) = approval_prompt_text(&approval.prompt, &approval.tool_name);
        Some(PendingSubagentApprovalView {
            session_id,
            session_title: approval
                .subagent_title
                .clone()
                .unwrap_or_else(|| "SubAgent".to_string()),
            tool_name: approval.tool_name.clone(),
            prompt,
        })
    }

    // -------------------------------------------------------- trust prompt

    pub fn set_interactive_workspace_trust(&mut self, enabled: bool) {
        self.interactive_workspace_trust = enabled;
    }

    pub fn take_pending_workspace_trust_request(
        &mut self,
    ) -> Option<PendingWorkspaceCapabilityTrustRequest> {
        self.pending_workspace_trust_requests.pop_front()
    }

    pub fn reply_workspace_capability_trust(
        &mut self,
        request_id: &str,
        decision: WorkspaceCapabilityTrustDecision,
    ) {
        if self.daemon_failed {
            return;
        }
        if let Err(err) = self.call_daemon(
            "session.replyWorkspaceCapabilityTrust",
            Some(json!({ "requestId": request_id, "decision": decision.as_str() })),
        ) {
            self.handle_daemon_error(err);
        }
    }

    pub fn deny_all_pending_workspace_trust_requests(&mut self) {
        while let Some(pending) = self.pending_workspace_trust_requests.pop_front() {
            self.reply_workspace_capability_trust(
                &pending.request_id,
                WorkspaceCapabilityTrustDecision::Deny,
            );
        }
    }

    // ------------------------------------------------------------- images

    pub fn add_pending_image(&mut self, path: String) {
        if let Err(err) = self.call_daemon("session.addPendingImage", Some(json!({ "path": path })))
        {
            self.handle_daemon_error(err);
            return;
        }
        if let Err(err) = self.sync_snapshot_remote() {
            self.handle_daemon_error(err);
        }
    }

    pub fn clear_pending_images(&mut self) -> usize {
        let cleared = match self.call_daemon("session.clearPendingImages", None) {
            Ok(value) => value.get("cleared").and_then(Value::as_u64).unwrap_or(0) as usize,
            Err(err) => {
                self.handle_daemon_error(err);
                return 0;
            }
        };
        if let Err(err) = self.sync_snapshot_remote() {
            self.handle_daemon_error(err);
        }
        cleared
    }
}

pub(super) fn chat_archive_from_bridge(archive: BridgeChatArchive) -> ChatArchive {
    ChatArchive {
        messages: archive
            .messages
            .into_iter()
            .map(|message| (message.role, message.content))
            .collect(),
        assistant_aux: archive
            .assistant_aux
            .into_iter()
            .map(|entry| AssistantAuxArchiveEntry {
                message_index: entry.message_index,
                thinking: entry.thinking,
                compaction: entry.compaction,
                finish_task_notice: entry.finish_task_notice,
            })
            .collect(),
        llm_history: archive.llm_history,
        loop_enabled: archive.loop_enabled,
        approval_level: archive.approval_level,
        subagent_sessions: archive
            .subagent_sessions
            .into_iter()
            .map(|entry| SubagentSessionArchiveEntry {
                summary: SubagentSessionSummary {
                    session_id: entry.summary.session_id,
                    parent_tool_call_id: entry.summary.parent_tool_call_id,
                    title: entry.summary.title,
                    status: entry.summary.status,
                    started_at_unix_ms: entry.summary.started_at_unix_ms,
                    updated_at_unix_ms: entry.summary.updated_at_unix_ms,
                    completed_at_unix_ms: entry.summary.completed_at_unix_ms,
                    latest_message: entry.summary.latest_message,
                    final_output: entry.summary.final_output,
                    error: entry.summary.error,
                },
                llm_history: entry.llm_history,
            })
            .collect(),
        desktop_messages: None,
    }
}
