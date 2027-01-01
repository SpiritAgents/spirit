use anyhow::{Result, anyhow};
use rust_i18n::t;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::time::Duration;

use crate::{
    host_protocol::{
        BridgeRuntimeEvent, BridgeRuntimeSnapshot, PendingWorkspaceCapabilityTrustRequest,
        SessionTurnFinishedNotification, WorkspaceCapabilityTrustDecision,
        WorkspaceCapabilityTrustRequest,
    },
    host_runtime::RuntimeEvent,
    logging,
    ports::WorkspaceBinding,
    runtime_sync::PendingToolOutput,
    view::ThreadMessage,
};

use super::{DaemonRuntime, RpcScope};
use crate::daemon::client::is_transport_failure;

impl DaemonRuntime {
    /// Calls a host-level or stored-session RPC directly over the active daemon
    /// WebSocket without injecting the current `self.session_id`.
    pub(crate) fn call_host_rpc(&mut self, method: &str, params: Value) -> Result<Value> {
        self.call_rpc(RpcScope::Host, method, params)
    }

    pub(super) fn call_raw_checked(&mut self, method: &str, params: Value) -> Result<Value> {
        match self.client.call(method, params) {
            Ok(value) => Ok(value),
            Err(failure) => {
                if failure.is_transport() {
                    self.daemon_failed = true;
                }
                Err(failure.into())
            }
        }
    }

    pub(crate) fn call_rpc(
        &mut self,
        scope: RpcScope,
        method: &str,
        mut params: Value,
    ) -> Result<Value> {
        if self.daemon_failed {
            self.try_reconnect(true)?;
        }
        match scope {
            RpcScope::Session => {
                if method.starts_with("session.") {
                    let session_id = self
                        .session_id
                        .as_deref()
                        .ok_or_else(|| anyhow!("current connection has no session (host-only)"))?;
                    if let Value::Object(ref mut map) = params {
                        map.insert("sessionId".to_string(), json!(session_id));
                    } else {
                        params = json!({ "sessionId": session_id });
                    }
                }
            }
            RpcScope::Host => {
                if let Some(obj) = params.as_object_mut()
                    && !obj.contains_key("workspaceRoot")
                {
                    obj.insert(
                        "workspaceRoot".to_string(),
                        Value::String(self.session_workspace_root.to_string_lossy().into_owned()),
                    );
                }
            }
            RpcScope::Direct => {}
        }
        self.call_raw_checked(method, params)
    }

    pub(crate) fn call_daemon(&mut self, method: &str, params: Option<Value>) -> Result<Value> {
        self.call_rpc(RpcScope::Session, method, params.unwrap_or(Value::Null))
    }

    pub(crate) fn take_remote_control_confirmation(&mut self) -> Option<Value> {
        self.remote_control_confirmation.take()
    }

    pub(crate) fn is_daemon_failed(&self) -> bool {
        self.daemon_failed
    }

    pub(crate) fn take_daemon_error(&mut self) -> Option<String> {
        self.last_daemon_error.take()
    }

    pub(crate) fn handle_daemon_error(&mut self, err: anyhow::Error) {
        let fatal = is_transport_failure(&err);
        let summary = err.to_string();
        if fatal {
            self.daemon_failed = true;
        }
        let message = if fatal {
            t!("tui.daemon.connection_failed", error = summary).into_owned()
        } else {
            t!("tui.daemon.execution_failed", error = summary).into_owned()
        };
        self.last_daemon_error = Some(message.clone());
        logging::log_event(&format!(
            "[daemon-runtime] {}: {}",
            if fatal {
                "fatal error"
            } else {
                "runtime error"
            },
            summary
        ));
        let had_inflight_response =
            self.sync.is_busy_cache || self.sync.pending_aux_state.is_some();
        let had_pending_output = self.sync.pending_assistant_has_output;
        self.sync.is_busy_cache = false;
        self.sync.pending_aux_state = None;
        self.sync.pending_approval_kind = None;
        self.sync.pending_assistant_has_output = false;
        if had_inflight_response {
            self.sync.events.push_back(if had_pending_output {
                RuntimeEvent::AssistantResponseCompleted
            } else {
                RuntimeEvent::RemovePendingAssistant
            });
        }
        self.sync
            .events
            .push_back(RuntimeEvent::PushMessage(ThreadMessage::new(
                crate::view::MessageRole::Agent,
                message,
            )));
    }

    pub(crate) fn composer_prediction(&self) -> Option<(&str, &str)> {
        self.composer_prediction.as_ref().map(|prediction| {
            (
                prediction.source_turn_id.as_str(),
                prediction.suggestion.as_str(),
            )
        })
    }

    /// Changes the subscription without waiting for inference or even an RPC response.
    /// A fresh attach (including reconnect) resets the connection-local subscription.
    pub(crate) fn set_composer_prediction_interest(&mut self, active: bool) {
        let Some(session_id) = self.session_id.as_deref() else {
            return;
        };
        let active = active && self.session_has_turn;
        if self.daemon_failed || self.composer_prediction_interest == active {
            return;
        }
        match self.client.send_request(
            "session.setComposerPredictionInterest",
            json!({ "sessionId":session_id, "active":active }),
        ) {
            Ok(id) => {
                self.client.discard_response(id);
                self.composer_prediction_interest = active;
            }
            Err(_) => self.daemon_failed = true,
        }
    }

    /// Drains every buffered daemon notification into the sync projection.
    /// Called from `poll` / `drain_events` — the TUI's existing 50ms loop.
    pub(super) fn pump_notifications(&mut self) -> bool {
        let mut received = false;
        let mut pending = None;
        let failure = loop {
            match self.client.next_notification(Duration::ZERO) {
                Ok(Some(message)) => {
                    received = true;
                    self.handle_buffered_notification(message, &mut pending);
                }
                Ok(None) => break None,
                Err(failure) => break Some(failure),
            }
        };
        self.sync.flush_tool_output(&mut pending);
        if let Some(failure) = failure {
            received = true;
            self.handle_daemon_error(failure.into());
        }
        if self.poll_pending_session_start() {
            received = true;
        }
        received
    }

    fn poll_pending_session_start(&mut self) -> bool {
        let Some(rpc_id) = self.pending_session_start_rpc_id else {
            return false;
        };
        let Some(result) = self.client.try_take_response(rpc_id) else {
            return false;
        };
        self.pending_session_start_rpc_id = None;
        match result {
            Ok(_) => {
                if let Err(err) = self.sync_snapshot_remote() {
                    self.handle_daemon_error(err);
                }
            }
            Err(failure) => {
                self.handle_daemon_error(failure.into());
            }
        }
        true
    }

    pub(super) fn handle_notification(&mut self, message: Value) {
        let mut pending = None;
        self.handle_buffered_notification(message, &mut pending);
        self.sync.flush_tool_output(&mut pending);
    }

    fn handle_buffered_notification(
        &mut self,
        mut message: Value,
        pending: &mut Option<PendingToolOutput>,
    ) {
        let Some(obj) = message.as_object_mut() else {
            return;
        };
        let method = match obj.remove("method") {
            Some(Value::String(method)) => method,
            _ => String::new(),
        };
        let mut params = obj.remove("params").unwrap_or(Value::Null);
        let for_this_session =
            params.get("sessionId").and_then(Value::as_str) == self.session_id.as_deref();
        if for_this_session
            && matches!(
                method.as_str(),
                "runtime.event" | "session.userTurnSubmitted"
            )
            && let Some(sequence) = params.get("presentationSequence").and_then(Value::as_u64)
        {
            self.presentation_sequence = self.presentation_sequence.max(sequence);
            // The recovered conversation contains messages, but cannot open
            // question forms or present pending approval decisions.
            if sequence <= self.recovered_presentation_sequence
                && !matches!(
                    params["event"]["kind"].as_str(),
                    Some("questions-requested" | "approval-requested" | "approval-resolved")
                )
            {
                return;
            }
        }

        // Non-runtime notifications can enqueue their own messages or change the session.
        if method != "runtime.event" {
            self.sync.flush_tool_output(pending);
        }
        match method.as_str() {
            "remote.confirmationRequested" => {
                self.remote_control_confirmation = Some(params);
            }
            "provider.changed" => {
                match serde_json::from_value::<crate::host_protocol::ProviderChangedNotification>(
                    params,
                ) {
                    Ok(notification) => {
                        self.sync
                            .apply_bridge_events(vec![BridgeRuntimeEvent::ProvidersChanged {
                                reason: notification.reason,
                                instance_id: notification.instance_id,
                            }]);
                    }
                    Err(err) => logging::log_event(&format!(
                        "[daemon-runtime] failed to parse provider.changed: {err}"
                    )),
                }
            }
            "runtime.event" if for_this_session => {
                let event_value = params
                    .as_object_mut()
                    .and_then(|o| o.remove("event"))
                    .unwrap_or(Value::Null);
                let raw_kind = event_value
                    .get("kind")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                match serde_json::from_value::<BridgeRuntimeEvent>(event_value) {
                    Ok(BridgeRuntimeEvent::Unknown) => logging::log_event(&format!(
                        "[daemon-runtime] unrecognized runtime.event kind={}",
                        raw_kind.as_deref().unwrap_or("<missing>")
                    )),
                    Ok(event) => self.sync.apply_buffered_bridge_events(vec![event], pending),
                    Err(err) => logging::log_event(&format!(
                        "[daemon-runtime] failed to parse runtime.event: {err}"
                    )),
                }
            }
            "session.snapshot" if for_this_session => {
                let snapshot_value = params
                    .as_object_mut()
                    .and_then(|o| o.remove("snapshot"))
                    .unwrap_or(Value::Null);
                match serde_json::from_value::<BridgeRuntimeSnapshot>(snapshot_value) {
                    Ok(snapshot) => self.apply_runtime_snapshot(snapshot),
                    Err(err) => logging::log_event(&format!(
                        "[daemon-runtime] failed to parse session.snapshot: {err}"
                    )),
                }
            }
            "session.turnFinished" if for_this_session => {
                let finished =
                    match serde_json::from_value::<SessionTurnFinishedNotification>(params) {
                        Ok(finished) => finished,
                        Err(err) => {
                            self.handle_daemon_error(anyhow!(
                                "invalid session.turnFinished: {err}"
                            ));
                            return;
                        }
                    };
                let queued = finished.queued == Some(true);
                if let Some(id) = &finished.client_turn_id {
                    self.pending_local_client_turn_ids.remove(id);
                }
                self.sync
                    .events
                    .push_back(RuntimeEvent::TurnFinished(finished));
                if queued {
                    return;
                }
                // Terminal state is also reflected in the pushed snapshot; a
                // turnFinished without a fresh snapshot still forces a resync.
                if let Err(err) = self.sync_snapshot_remote() {
                    self.handle_daemon_error(err);
                }
            }
            "session.desktopTimelineUpdated" if for_this_session => {
                let revision = params.get("revision").and_then(Value::as_u64);
                if params["reset"] == true {
                    // A reset invalidates the whole view regardless of its revision.
                    self.timeline_revision = 0;
                    self.sync.desktop_timeline_resync_pending = true;
                } else if revision.is_none_or(|revision| revision > self.timeline_revision) {
                    self.sync.desktop_timeline_resync_pending = true;
                }
            }
            "workspace.trustRequested" if for_this_session => {
                self.handle_trust_request(params);
            }
            "session.titleUpdated" if for_this_session => {
                let title = params
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_string);
                if let Some(title) = title {
                    let title_source = params
                        .get("titleSource")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|value| !value.is_empty())
                        .map(str::to_string);
                    self.sync.pending_session_title =
                        Some(crate::runtime_sync::PendingSessionTitle {
                            title,
                            title_source,
                        });
                }
            }
            "session.workspaceChanged" if for_this_session => {
                let workspace_root = params
                    .get("workspaceRoot")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_string);
                if let Some(workspace_root) = workspace_root {
                    let next_path = PathBuf::from(&workspace_root);
                    let workspace_binding = params
                        .get("workspaceBinding")
                        .and_then(Value::as_str)
                        .unwrap_or("project")
                        .to_string();
                    self.session_workspace_root = next_path;
                    self.session_workspace_binding = if workspace_binding == "none" {
                        WorkspaceBinding::None
                    } else {
                        WorkspaceBinding::Project
                    };
                    let git_branch = params
                        .get("gitBranch")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|value| !value.is_empty())
                        .map(str::to_string);
                    self.sync.pending_workspace_change =
                        Some(crate::runtime_sync::PendingWorkspaceChange {
                            workspace_root,
                            workspace_binding,
                            git_branch,
                        });
                }
            }
            "session.composerPrediction" if for_this_session => {
                // Notifications can also arrive during drain_events, between poll and draw.
                self.composer_prediction_dirty = true;
                self.composer_prediction = serde_json::from_value::<super::ComposerPrediction>(
                    params["prediction"].take(),
                )
                .ok()
                .filter(|prediction| {
                    !prediction.source_turn_id.is_empty()
                        && !prediction.suggestion.trim().is_empty()
                        && !prediction.suggestion.chars().any(char::is_control)
                });
            }
            "session.userTurnSubmitted" if for_this_session => {
                self.composer_prediction = None;
                if let Some(client_turn_id) = params.get("clientTurnId").and_then(Value::as_str)
                    && self.pending_local_client_turn_ids.remove(client_turn_id)
                {
                    return;
                }
                let text = params
                    .as_object_mut()
                    .and_then(|o| o.remove("text"))
                    .and_then(|v| match v {
                        Value::String(s) => Some(s),
                        _ => None,
                    })
                    .unwrap_or_default();
                let sender = serde_json::from_value(params["sender"].take()).ok();
                self.drives_turns = false;
                self.session_has_turn = true;
                self.sync.push_remote_user_turn(text, sender);
            }
            "session.subagentEvents" if for_this_session => {
                if let Some(Value::Array(drains)) =
                    params.as_object_mut().and_then(|o| o.remove("drains"))
                {
                    for mut drain in drains {
                        let Some(drain_obj) = drain.as_object_mut() else {
                            continue;
                        };
                        let child_session_id = match drain_obj.remove("sessionId") {
                            Some(Value::String(id)) if !id.is_empty() => id,
                            _ => continue,
                        };
                        let events_value = drain_obj.remove("events").unwrap_or(Value::Null);
                        let user_turn = drain_obj
                            .remove("userTurn")
                            .and_then(|turn| serde_json::from_value(turn).ok());
                        match serde_json::from_value::<Vec<BridgeRuntimeEvent>>(events_value) {
                            Ok(events) => self.sync.apply_subagent_bridge_events(
                                &child_session_id,
                                events,
                                user_turn,
                            ),
                            Err(err) => logging::log_event(&format!(
                                "[daemon-runtime] failed to parse session.subagentEvents: {err}"
                            )),
                        }
                    }
                }
            }
            _ => {}
        }
        // Follow-up turns from background task notifications are this client's to store.
        if for_this_session && self.drives_turns && self.sync.is_busy_cache {
            self.timeline.mark_due();
        }
    }

    fn handle_trust_request(&mut self, mut params: Value) {
        let Some(obj) = params.as_object_mut() else {
            return;
        };
        let request_id = match obj.remove("requestId") {
            Some(Value::String(id)) if !id.is_empty() => id,
            _ => return,
        };
        let request_value = obj.remove("request").unwrap_or(Value::Null);
        let request: WorkspaceCapabilityTrustRequest = match serde_json::from_value(request_value) {
            Ok(request) => request,
            Err(err) => {
                logging::log_event(&format!(
                    "[daemon-runtime] failed to parse workspace.trustRequested: {err}"
                ));
                return;
            }
        };
        if self.interactive_workspace_trust {
            self.pending_workspace_trust_requests.push_back(
                PendingWorkspaceCapabilityTrustRequest {
                    request_id,
                    request,
                },
            );
            return;
        }
        logging::log_event("[workspace-trust] no interactive prompter registered; denying");
        self.reply_workspace_capability_trust(&request_id, WorkspaceCapabilityTrustDecision::Deny);
    }

    pub(super) fn sync_snapshot_remote(&mut self) -> Result<()> {
        let mut value = self.call_daemon("session.poll", None)?;
        let snapshot = value
            .as_object_mut()
            .and_then(|o| o.remove("snapshot"))
            .unwrap_or(Value::Null);
        self.apply_runtime_snapshot(serde_json::from_value(snapshot)?);
        Ok(())
    }

    /// Returns true if the daemon reader thread has pushed unread frames or there are queued
    /// events awaiting UI drain.
    pub fn has_pending_activity(&self) -> bool {
        !self.daemon_failed
            && (self.client.has_pending_frames()
                || !self.sync.events.is_empty()
                || self.remote_control_confirmation.is_some())
    }

    pub fn has_pending_manual_tool_command(&self) -> bool {
        !self.daemon_failed && self.manual_tool_command_pending
    }

    /// The daemon pumps server-side; the client-side loop only drains pushes
    /// and picks up completed manual tool results. When the daemon connection
    /// dropped, retries reconnecting asynchronously with exponential backoff.
    pub fn poll(&mut self) -> bool {
        if self.daemon_failed {
            return self.poll_background_reconnect();
        }
        let mut changed = self.pump_notifications();
        changed |= std::mem::take(&mut self.composer_prediction_dirty);
        if self.manual_tool_command_pending {
            match self.consume_completed_manual_tool_command_result() {
                Ok(consumed) => {
                    if consumed {
                        changed = true;
                    }
                }
                Err(err) => {
                    changed = true;
                    self.handle_daemon_error(err);
                }
            }
        }
        changed
    }

    pub fn drain_events(&mut self) -> Vec<RuntimeEvent> {
        if !self.daemon_failed {
            let _ = self.pump_notifications();
        }
        self.sync.events.drain(..).collect()
    }

    pub fn handle_stream_stall_timeout(&mut self) -> bool {
        if self.daemon_failed {
            return false;
        }
        // Stream stall detection runs inside the daemon's session pump.
        self.pump_notifications()
    }
}
