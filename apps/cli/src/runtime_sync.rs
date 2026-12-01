//! Shared runtime-sync state for CLI daemon backend. Projects daemon
//! `BridgeRuntimeEvent` / `BridgeRuntimeSnapshot` shapes into TUI-facing state.

use crate::background_task_display::TaskOutput;
use rust_i18n::t;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};

use crate::{
    host_protocol::{
        BridgeManualToolCommandStartResult, BridgePendingApproval, BridgeRuntimeEvent,
        BridgeRuntimeSnapshot,
    },
    host_runtime::{
        RuntimeEvent, ToolUiRequest, approval_prompt_text, build_tool_preview_block,
        build_tool_result_block, build_tool_running_block, format_tool_ui_message,
        tool_approval_block, tool_failed_block, upsert_tool_message,
    },
    ports::SubagentSessionSummary,
    session::SessionModel,
    tool_ui::{tool_request_from_host_value, tool_request_from_streaming_preview},
    view::{MessageRole, PendingAssistantAux, ThreadMessage},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PendingApprovalKind {
    Tool,
    Manual,
}

pub(crate) struct RuntimeSyncState {
    pub(crate) session: SessionModel,
    pub(crate) pending_aux_state: Option<PendingAssistantAux>,
    pub(crate) pending_approval_kind: Option<PendingApprovalKind>,
    pub(crate) current_pending_approval: Option<BridgePendingApproval>,
    pub(crate) pending_questions_active: bool,
    pub(crate) pending_assistant_has_output: bool,
    pub(crate) is_busy_cache: bool,
    pub(crate) child_sessions_cache: Vec<SubagentSessionSummary>,
    pub(crate) subagent_message_cache: HashMap<String, Vec<ThreadMessage>>,
    /// A `session.desktopTimelineUpdated` arrived; the TUI applies it once idle.
    pub(crate) desktop_timeline_resync_pending: bool,
    /// Latest `session.titleUpdated` title for this session; TUI takes and applies it.
    pub(crate) pending_session_title: Option<String>,
    pub(crate) events: VecDeque<RuntimeEvent>,
    task_output: HashMap<String, TaskOutput>,
}

impl RuntimeSyncState {
    pub(crate) fn clear_task_output(&mut self) {
        self.task_output.clear();
    }

    pub(crate) fn new() -> Self {
        Self {
            session: SessionModel::new(),
            pending_aux_state: None,
            pending_approval_kind: None,
            current_pending_approval: None,
            pending_questions_active: false,
            pending_assistant_has_output: false,
            is_busy_cache: false,
            child_sessions_cache: Vec::new(),
            subagent_message_cache: HashMap::new(),
            desktop_timeline_resync_pending: false,
            pending_session_title: None,
            events: VecDeque::new(),
            task_output: HashMap::new(),
        }
    }

    pub(crate) fn apply_bridge_events(&mut self, events: Vec<BridgeRuntimeEvent>) {
        for event in events {
            match event {
                BridgeRuntimeEvent::BeginAssistantResponse => {
                    self.pending_assistant_has_output = false;
                    self.events.push_back(RuntimeEvent::BeginAssistantResponse);
                }
                BridgeRuntimeEvent::UpdatePendingAssistantThinking { text } => {
                    self.events
                        .push_back(RuntimeEvent::UpdatePendingAssistantThinking(text));
                }
                BridgeRuntimeEvent::AssistantThinkingSegmentFinalized { text } => {
                    self.events
                        .push_back(RuntimeEvent::AssistantThinkingSegmentFinalized(text));
                }
                BridgeRuntimeEvent::UpdatePendingAssistantCompaction { text } => {
                    self.events
                        .push_back(RuntimeEvent::UpdatePendingAssistantCompaction(text));
                }
                BridgeRuntimeEvent::AssistantChunk { text } => {
                    self.pending_assistant_has_output = true;
                    self.events.push_back(RuntimeEvent::AssistantChunk(text));
                }
                BridgeRuntimeEvent::ReplacePendingAssistant { text } => {
                    self.pending_assistant_has_output = !text.trim().is_empty();
                    self.events
                        .push_back(RuntimeEvent::ReplacePendingAssistant(text));
                }
                BridgeRuntimeEvent::AssistantResponseCompleted => {
                    self.pending_assistant_has_output = false;
                    self.events
                        .push_back(RuntimeEvent::AssistantResponseCompleted);
                }
                BridgeRuntimeEvent::RemovePendingAssistant => {
                    self.pending_assistant_has_output = false;
                    self.events.push_back(RuntimeEvent::RemovePendingAssistant);
                }
                BridgeRuntimeEvent::ApprovalRequested { approval } => {
                    if approval.code_mode_inner {
                        continue;
                    }
                    let (_, approval_body) =
                        approval_prompt_text(&approval.prompt, &approval.tool_name);
                    if let Some(session_id) = approval.subagent_session_id.as_deref() {
                        match tool_request_from_host_value(approval.request.clone()) {
                            Ok(_) => self.push_subagent_live_message(
                                session_id,
                                ThreadMessage::with_tool_block(
                                    MessageRole::Agent,
                                    approval_body.clone(),
                                    tool_approval_block(
                                        &approval.tool_name,
                                        approval.tool_call_id.as_deref(),
                                        &approval.prompt,
                                        approval.remember_target.is_some(),
                                        approval.auto_review_block_reason.as_deref(),
                                    ),
                                ),
                            ),
                            Err(err) => self.push_subagent_live_message(
                                session_id,
                                ThreadMessage::new(
                                    MessageRole::Agent,
                                    t!(
                                        "tui.tool.approval_parse_failed",
                                        err = err,
                                        prompt = approval_body
                                    )
                                    .into_owned(),
                                ),
                            ),
                        }
                    } else {
                        self.events.push_back(RuntimeEvent::UpsertToolMessage {
                            message: ThreadMessage::with_tool_block(
                                MessageRole::Agent,
                                approval_body,
                                tool_approval_block(
                                    &approval.tool_name,
                                    approval.tool_call_id.as_deref(),
                                    &approval.prompt,
                                    approval.remember_target.is_some(),
                                    approval.auto_review_block_reason.as_deref(),
                                ),
                            ),
                            insert: true,
                        });
                    }
                }
                BridgeRuntimeEvent::QuestionsRequested { questions } => {
                    self.events.push_back(RuntimeEvent::OpenAskQuestions {
                        request_id: questions.request_id,
                        tool_call_id: questions.tool_call_id,
                        tool_name: questions.tool_name,
                        questions: questions.questions,
                    });
                }
                BridgeRuntimeEvent::ToolCallStarted {
                    tool_call_id,
                    tool_name,
                    request,
                } => {
                    if should_hide_tool_card(&tool_name) {
                        continue;
                    }
                    let parsed_request = tool_request_from_host_value(request)
                        .unwrap_or_else(|_| ToolUiRequest::new(tool_name.clone(), Value::Null));
                    let block =
                        build_tool_running_block(&tool_name, &tool_call_id, &parsed_request);
                    self.events.push_back(RuntimeEvent::UpsertToolMessage {
                        message: ThreadMessage::with_tool_block(
                            MessageRole::Agent,
                            String::new(),
                            block,
                        ),
                        insert: true,
                    });
                }
                BridgeRuntimeEvent::StreamingToolPreview {
                    tool_call_id,
                    tool_name,
                    arguments_json,
                } => {
                    if should_hide_tool_card(&tool_name) {
                        continue;
                    }
                    let request = tool_request_from_streaming_preview(&tool_name, &arguments_json);
                    let block = build_tool_preview_block(&tool_name, &tool_call_id, &request);
                    self.events.push_back(RuntimeEvent::UpsertToolMessage {
                        message: ThreadMessage::with_tool_block(
                            MessageRole::Agent,
                            String::new(),
                            block,
                        ),
                        insert: true,
                    });
                }
                BridgeRuntimeEvent::ApprovalResolved {
                    tool_call_id,
                    tool_name,
                    request,
                    decision_kind,
                    code_mode_inner,
                } => {
                    if code_mode_inner
                        || matches!(decision_kind.as_str(), "deny" | "guidance")
                        || should_hide_tool_card(&tool_name)
                    {
                        continue;
                    }
                    let parsed_request = tool_request_from_host_value(request)
                        .unwrap_or_else(|_| ToolUiRequest::new(tool_name.clone(), Value::Null));
                    let block =
                        build_tool_running_block(&tool_name, &tool_call_id, &parsed_request);
                    self.events.push_back(RuntimeEvent::UpsertToolMessage {
                        message: ThreadMessage::with_tool_block(
                            MessageRole::Agent,
                            String::new(),
                            block,
                        ),
                        insert: true,
                    });
                }
                BridgeRuntimeEvent::HistoryCompacted {
                    dropped_messages,
                    summary_preview,
                } => {
                    let summary = summary_preview
                        .unwrap_or_else(|| t!("tui.session.compact_summary_empty").into_owned());
                    self.events
                        .push_back(RuntimeEvent::PushMessage(ThreadMessage::new(
                            MessageRole::Agent,
                            t!(
                                "tui.session.compacted",
                                count = dropped_messages,
                                summary = summary
                            )
                            .into_owned(),
                        )));
                }
                BridgeRuntimeEvent::BackgroundToolStatus { .. } => {}
                BridgeRuntimeEvent::BackgroundTaskChanged { task } => {
                    if task.get("background").and_then(Value::as_bool) == Some(true) {
                        let output = task
                            .get("id")
                            .and_then(Value::as_str)
                            .and_then(|id| self.task_output.get(id))
                            .cloned()
                            .unwrap_or_default();
                        self.project_task_tool(&task, &output, false, false, None);
                    }
                }
                BridgeRuntimeEvent::BackgroundTaskOutput { task, chunk } => {
                    if let Some(id) = task.get("id").and_then(Value::as_str) {
                        let output = self.task_output.entry(id.to_string()).or_default();
                        output.append(&chunk);
                        let output = output.clone();
                        self.project_task_tool(&task, &output, false, false, None);
                    }
                }
                BridgeRuntimeEvent::BackgroundTaskNotification {
                    task,
                    output,
                    restored,
                    output_error,
                    ..
                } => {
                    match output.map(serde_json::from_value::<TaskOutput>).transpose() {
                        Ok(output) => self.project_task_tool(
                            &task,
                            &output.unwrap_or_default(),
                            true,
                            restored,
                            output_error.as_deref(),
                        ),
                        Err(error) => {
                            self.events
                                .push_back(RuntimeEvent::PushMessage(ThreadMessage::new(
                                    MessageRole::Agent,
                                    error.to_string(),
                                )))
                        }
                    }
                    if let Some(id) = task.get("id").and_then(Value::as_str) {
                        self.task_output.remove(id);
                    }
                }
                BridgeRuntimeEvent::BackgroundTaskError { error } => {
                    self.events
                        .push_back(RuntimeEvent::PushMessage(ThreadMessage::new(
                            MessageRole::Agent,
                            t!("tui.tool.failed", output = error).into_owned(),
                        )));
                }
                BridgeRuntimeEvent::ContextUsageUpdated { .. } => {}
                BridgeRuntimeEvent::ToolExecutionUiUpdated {} => {}
                // TODO(cli): project tool-execution-output-chunk into TUI shell tool cards.
                BridgeRuntimeEvent::ToolExecutionOutputChunk { .. } => {}
                BridgeRuntimeEvent::ToolExecutionFinished { execution } => {
                    if matches!(
                        execution.tool_name.as_str(),
                        "shell" | "subagent" | "execute"
                    ) && let Some(task) = execution
                        .host_ui
                        .as_ref()
                        .and_then(|ui| ui.get("backgroundTask"))
                    {
                        let output = execution
                            .host_ui
                            .as_ref()
                            .and_then(|ui| ui.get("backgroundTaskOutput"))
                            .cloned()
                            .map(serde_json::from_value::<TaskOutput>)
                            .transpose();
                        let output = match output {
                            Ok(output) => output.unwrap_or_default(),
                            Err(error) => {
                                self.events.push_back(RuntimeEvent::PushMessage(
                                    ThreadMessage::new(MessageRole::Agent, error.to_string()),
                                ));
                                continue;
                            }
                        };
                        if let Some(id) = task.get("id").and_then(Value::as_str) {
                            self.task_output.insert(id.to_string(), output.clone());
                        }
                        // The initial call is complete even though its task keeps running.
                        match crate::background_task_display::task_tool_message(
                            task, &output, false, false, None,
                        ) {
                            Ok(message) => self.events.push_back(RuntimeEvent::UpsertToolMessage {
                                message,
                                insert: true,
                            }),
                            Err(error) => self.events.push_back(RuntimeEvent::PushMessage(
                                ThreadMessage::new(MessageRole::Agent, error),
                            )),
                        }
                        continue;
                    }
                    if should_hide_tool_card(&execution.tool_name) {
                        continue;
                    }
                    match tool_request_from_host_value(execution.request) {
                        Ok(request) => {
                            self.events.push_back(RuntimeEvent::UpsertToolMessage {
                                message: ThreadMessage::with_tool_block(
                                    MessageRole::Agent,
                                    if execution.failed {
                                        t!("tui.tool.failed", output = execution.output)
                                            .into_owned()
                                    } else {
                                        format_tool_ui_message(
                                            &request,
                                            &execution.tool_name,
                                            &execution.output,
                                        )
                                    },
                                    if execution.failed {
                                        tool_failed_block(
                                            &execution.tool_name,
                                            Some(execution.tool_call_id.as_str()),
                                            &t!("tui.tool.failed_headline"),
                                            &execution.output,
                                        )
                                    } else {
                                        build_tool_result_block(
                                            &request,
                                            &execution.tool_name,
                                            Some(execution.tool_call_id.as_str()),
                                            &execution.output,
                                        )
                                    },
                                ),
                                insert: true,
                            });
                        }
                        Err(err) => {
                            self.events.push_back(RuntimeEvent::UpsertToolMessage {
                                message: ThreadMessage::with_tool_block(
                                    MessageRole::Agent,
                                    if execution.failed {
                                        t!(
                                            "tui.tool.failed_request_parse",
                                            output = execution.output
                                        )
                                        .into_owned()
                                    } else {
                                        t!(
                                            "tui.tool.done_request_parse_failed",
                                            err = err,
                                            output = execution.output
                                        )
                                        .into_owned()
                                    },
                                    if execution.failed {
                                        tool_failed_block(
                                            &execution.tool_name,
                                            Some(execution.tool_call_id.as_str()),
                                            &t!("tui.tool.failed_headline"),
                                            &execution.output,
                                        )
                                    } else {
                                        tool_failed_block(
                                            &execution.tool_name,
                                            Some(execution.tool_call_id.as_str()),
                                            &t!("tui.tool.done_request_parse_failed_headline"),
                                            &err.to_string(),
                                        )
                                    },
                                ),
                                insert: true,
                            });
                        }
                    }
                }
            }
        }
    }

    pub(crate) fn push_remote_user_turn(&mut self, text: String) {
        self.events
            .push_back(RuntimeEvent::PushMessage(ThreadMessage::new(
                MessageRole::User,
                text,
            )));
    }

    pub(crate) fn apply_subagent_bridge_events(
        &mut self,
        session_id: &str,
        events: Vec<BridgeRuntimeEvent>,
    ) {
        for event in events {
            match event {
                BridgeRuntimeEvent::BeginAssistantResponse => {
                    self.subagent_message_cache
                        .entry(session_id.to_string())
                        .or_default()
                        .push(ThreadMessage::new(MessageRole::Agent, String::new()));
                }
                BridgeRuntimeEvent::AssistantChunk { text } => {
                    let cache = self
                        .subagent_message_cache
                        .entry(session_id.to_string())
                        .or_default();
                    if let Some(last) = cache.last_mut() {
                        if matches!(last.role, MessageRole::Agent) {
                            last.content.push_str(&text);
                            continue;
                        }
                    }
                    cache.push(ThreadMessage::new(MessageRole::Agent, text));
                }
                BridgeRuntimeEvent::ReplacePendingAssistant { text } => {
                    let cache = self
                        .subagent_message_cache
                        .entry(session_id.to_string())
                        .or_default();
                    if let Some(last) = cache.last_mut() {
                        if matches!(last.role, MessageRole::Agent) {
                            last.content = text;
                            continue;
                        }
                    }
                    cache.push(ThreadMessage::new(MessageRole::Agent, text));
                }
                _ => {}
            }
        }
    }

    pub(crate) fn apply_snapshot(&mut self, snapshot: BridgeRuntimeSnapshot) {
        self.session.clear_pending_user_turn();
        self.session.clear_pending_images();
        self.session.clear_pending_mcp_resources();
        self.session.set_loop_enabled(snapshot.loop_enabled);
        self.session
            .set_approval_level(snapshot.approval_level.as_str());
        if let Some(turn) = snapshot.pending_user_turn {
            self.session.set_pending_user_turn(turn);
        }
        for path in snapshot.pending_image_paths {
            self.session.add_pending_image(path);
        }
        for resource in snapshot.pending_mcp_resources {
            self.session.add_pending_mcp_resource(resource);
        }

        self.pending_aux_state = snapshot.pending_aux_state;
        self.current_pending_approval = snapshot.current_pending_approval;
        self.pending_approval_kind = if snapshot.has_pending_approval {
            Some(if snapshot.has_pending_manual_approval {
                PendingApprovalKind::Manual
            } else {
                PendingApprovalKind::Tool
            })
        } else {
            None
        };
        self.child_sessions_cache = snapshot
            .child_sessions
            .into_iter()
            .map(|summary| SubagentSessionSummary {
                session_id: summary.session_id,
                parent_tool_call_id: summary.parent_tool_call_id,
                title: summary.title,
                status: summary.status,
                started_at_unix_ms: summary.started_at_unix_ms,
                updated_at_unix_ms: summary.updated_at_unix_ms,
                completed_at_unix_ms: summary.completed_at_unix_ms,
                latest_message: summary.latest_message,
                final_output: summary.final_output,
                error: summary.error,
            })
            .collect();
        self.subagent_message_cache.retain(|session_id, _| {
            self.child_sessions_cache
                .iter()
                .any(|summary| summary.session_id == *session_id)
        });
        self.pending_questions_active = snapshot.has_pending_questions;
        self.is_busy_cache = snapshot.is_busy;
    }

    pub(crate) fn push_subagent_live_message(&mut self, session_id: &str, message: ThreadMessage) {
        let cache = self
            .subagent_message_cache
            .entry(session_id.to_string())
            .or_default();
        if message.tool_block.is_some() {
            upsert_tool_message(cache, message, true);
        } else {
            cache.push(message);
        }
    }

    pub(crate) fn handle_manual_tool_command_result(
        &mut self,
        result: BridgeManualToolCommandStartResult,
    ) {
        match result {
            BridgeManualToolCommandStartResult::Completed {
                request,
                tool_name,
                output,
                failed,
                background_execution: _,
            } => self.push_manual_tool_command_message(request, &tool_name, &output, failed),
            BridgeManualToolCommandStartResult::StartedBackground {
                request: _,
                tool_name: _,
                status_text: _,
            }
            | BridgeManualToolCommandStartResult::StartedUserTurn { user_message: _ }
            | BridgeManualToolCommandStartResult::RequiresApproval { approval: _ } => {}
            BridgeManualToolCommandStartResult::Denied {
                request: _,
                tool_name: _,
                message,
            } => {
                self.events
                    .push_back(RuntimeEvent::PushMessage(ThreadMessage::new(
                        MessageRole::Agent,
                        message,
                    )));
            }
            BridgeManualToolCommandStartResult::Failed { error, request } => {
                self.push_manual_tool_command_failure(request, &error);
            }
        }
    }

    fn push_manual_tool_command_message(
        &mut self,
        request: Value,
        tool_name: &str,
        output: &str,
        failed: bool,
    ) {
        match tool_request_from_host_value(request) {
            Ok(request) => {
                self.events
                    .push_back(RuntimeEvent::PushMessage(ThreadMessage::with_tool_block(
                        MessageRole::Agent,
                        if failed {
                            t!("tui.tool.failed", output = output).into_owned()
                        } else {
                            format_tool_ui_message(&request, tool_name, output)
                        },
                        if failed {
                            tool_failed_block(
                                tool_name,
                                None,
                                &t!("tui.tool.failed_headline"),
                                output,
                            )
                        } else {
                            build_tool_result_block(&request, tool_name, None, output)
                        },
                    )));
            }
            Err(err) => {
                self.events
                    .push_back(RuntimeEvent::PushMessage(ThreadMessage::new(
                        MessageRole::Agent,
                        if failed {
                            t!("tui.tool.failed_request_parse", output = output).into_owned()
                        } else {
                            t!(
                                "tui.tool.done_request_parse_failed",
                                err = err,
                                output = output
                            )
                            .into_owned()
                        },
                    )));
            }
        }
    }

    fn project_task_tool(
        &mut self,
        task: &Value,
        output: &TaskOutput,
        notice: bool,
        restored: bool,
        error: Option<&str>,
    ) {
        match crate::background_task_display::task_tool_message(
            task, output, notice, restored, error,
        ) {
            Ok(message) => self.events.push_back(RuntimeEvent::UpsertToolMessage {
                message,
                insert: notice,
            }),
            Err(error) => self
                .events
                .push_back(RuntimeEvent::PushMessage(ThreadMessage::new(
                    MessageRole::Agent,
                    error,
                ))),
        }
    }

    fn push_manual_tool_command_failure(&mut self, request: Option<Value>, error: &str) {
        if let Some(request) = request
            && let Ok(request) = tool_request_from_host_value(request)
        {
            self.events
                .push_back(RuntimeEvent::PushMessage(ThreadMessage::with_tool_block(
                    MessageRole::Agent,
                    t!("tui.tool.failed", output = error).into_owned(),
                    tool_failed_block(&request.name, None, &t!("tui.tool.failed_headline"), error),
                )));
            return;
        }

        self.events
            .push_back(RuntimeEvent::PushMessage(ThreadMessage::new(
                MessageRole::Agent,
                t!("tui.tool.failed", output = error).into_owned(),
            )));
    }
}

fn should_hide_tool_card(tool_name: &str) -> bool {
    tool_name.starts_with("todo_")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_protocol::bridge::{
        BridgeToolApprovalPrompt, BridgeToolApprovalRequest, BridgeToolExecution,
    };
    use crate::view::ToolUiPhase;
    use serde_json::json;

    fn drain_into_messages(sync: &mut RuntimeSyncState, messages: &mut Vec<ThreadMessage>) {
        for event in sync.events.drain(..) {
            match event {
                RuntimeEvent::PushMessage(message) => messages.push(message),
                RuntimeEvent::UpsertToolMessage { message, insert } => {
                    upsert_tool_message(messages, message, insert);
                }
                _ => {}
            }
        }
    }

    #[test]
    fn tool_lifecycle_updates_single_card_in_place() {
        let mut sync = RuntimeSyncState::new();
        let mut messages = Vec::new();
        let request = json!({ "name": "read_file", "arguments": { "path": "README.md" } });

        sync.apply_bridge_events(vec![BridgeRuntimeEvent::StreamingToolPreview {
            tool_call_id: "call-1".to_string(),
            tool_name: "read_file".to_string(),
            arguments_json: r#"{"path":"README.md"}"#.to_string(),
        }]);
        drain_into_messages(&mut sync, &mut messages);
        assert_eq!(messages.len(), 1);
        assert_eq!(
            messages[0].tool_block.as_ref().map(|b| b.phase),
            Some(ToolUiPhase::Preview)
        );

        sync.apply_bridge_events(vec![BridgeRuntimeEvent::ToolCallStarted {
            tool_call_id: "call-1".to_string(),
            tool_name: "read_file".to_string(),
            request: request.clone(),
        }]);
        drain_into_messages(&mut sync, &mut messages);
        assert_eq!(messages.len(), 1);
        assert_eq!(
            messages[0].tool_block.as_ref().map(|b| b.phase),
            Some(ToolUiPhase::Running)
        );

        sync.apply_bridge_events(vec![BridgeRuntimeEvent::ToolExecutionFinished {
            execution: BridgeToolExecution {
                host_ui: None,
                tool_call_id: "call-1".to_string(),
                tool_name: "read_file".to_string(),
                request,
                output: "hello".to_string(),
                failed: false,
            },
        }]);
        drain_into_messages(&mut sync, &mut messages);
        assert_eq!(messages.len(), 1);
        assert_eq!(
            messages[0].tool_block.as_ref().map(|b| b.phase),
            Some(ToolUiPhase::Succeeded)
        );
    }

    #[test]
    fn approval_flow_updates_preview_card_in_place() {
        let mut sync = RuntimeSyncState::new();
        let mut messages = Vec::new();
        let request = json!({ "name": "delete_file", "arguments": { "path": "tmp.txt" } });

        sync.apply_bridge_events(vec![
            BridgeRuntimeEvent::StreamingToolPreview {
                tool_call_id: "call-2".to_string(),
                tool_name: "delete_file".to_string(),
                arguments_json: r#"{"path":"tmp.txt"}"#.to_string(),
            },
            BridgeRuntimeEvent::ApprovalRequested {
                approval: Box::new(BridgePendingApproval {
                    request_id: Some("req-1".to_string()),
                    prompt: BridgeToolApprovalPrompt::Tool {
                        request: BridgeToolApprovalRequest::DeleteFile {
                            path: "tmp.txt".to_string(),
                        },
                    },
                    request: request.clone(),
                    remember_target: None,
                    tool_call_id: Some("call-2".to_string()),
                    tool_name: "delete_file".to_string(),
                    subagent_session_id: None,
                    subagent_title: None,
                    auto_review_block_reason: None,
                    code_mode_inner: false,
                }),
            },
        ]);
        drain_into_messages(&mut sync, &mut messages);
        assert_eq!(messages.len(), 1);
        assert_eq!(
            messages[0].tool_block.as_ref().map(|b| b.phase),
            Some(ToolUiPhase::PendingApproval)
        );

        sync.apply_bridge_events(vec![BridgeRuntimeEvent::ApprovalResolved {
            tool_call_id: "call-2".to_string(),
            tool_name: "delete_file".to_string(),
            request: request.clone(),
            decision_kind: "allow".to_string(),
            code_mode_inner: false,
        }]);
        drain_into_messages(&mut sync, &mut messages);
        assert_eq!(messages.len(), 1);
        assert_eq!(
            messages[0].tool_block.as_ref().map(|b| b.phase),
            Some(ToolUiPhase::Running)
        );

        sync.apply_bridge_events(vec![BridgeRuntimeEvent::ToolExecutionFinished {
            execution: BridgeToolExecution {
                host_ui: None,
                tool_call_id: "call-2".to_string(),
                tool_name: "delete_file".to_string(),
                request,
                output: "denied".to_string(),
                failed: true,
            },
        }]);
        drain_into_messages(&mut sync, &mut messages);
        assert_eq!(messages.len(), 1);
        assert_eq!(
            messages[0].tool_block.as_ref().map(|b| b.phase),
            Some(ToolUiPhase::Failed)
        );
    }

    #[test]
    fn code_mode_inner_approvals_do_not_insert_ghost_tool_cards() {
        let mut sync = RuntimeSyncState::new();
        let mut messages = Vec::new();
        let request = json!({ "name": "create_file", "path": "demo.txt", "content": "hi" });

        sync.apply_bridge_events(vec![
            BridgeRuntimeEvent::ApprovalRequested {
                approval: Box::new(BridgePendingApproval {
                    request_id: Some("req-cm-1".to_string()),
                    prompt: BridgeToolApprovalPrompt::Tool {
                        request: BridgeToolApprovalRequest::CreateFile {
                            path: "demo.txt".to_string(),
                            content_chars: 2,
                        },
                    },
                    request: request.clone(),
                    remember_target: None,
                    tool_call_id: Some("call-exec-1#cm1".to_string()),
                    tool_name: "create_file".to_string(),
                    subagent_session_id: None,
                    subagent_title: None,
                    auto_review_block_reason: None,
                    code_mode_inner: true,
                }),
            },
            BridgeRuntimeEvent::ApprovalResolved {
                tool_call_id: "call-exec-1#cm1".to_string(),
                tool_name: "create_file".to_string(),
                request,
                decision_kind: "allow".to_string(),
                code_mode_inner: true,
            },
        ]);
        drain_into_messages(&mut sync, &mut messages);
        assert!(messages.is_empty());
    }

    #[test]
    fn hidden_todo_tool_skips_preview_and_start_cards() {
        let mut sync = RuntimeSyncState::new();
        let mut messages = Vec::new();
        sync.apply_bridge_events(vec![
            BridgeRuntimeEvent::StreamingToolPreview {
                tool_call_id: "call-todo".to_string(),
                tool_name: "todo_write".to_string(),
                arguments_json: "{}".to_string(),
            },
            BridgeRuntimeEvent::ToolCallStarted {
                tool_call_id: "call-todo".to_string(),
                tool_name: "todo_write".to_string(),
                request: json!({ "name": "todo_write", "arguments": {} }),
            },
        ]);
        drain_into_messages(&mut sync, &mut messages);
        assert!(messages.is_empty());
    }
}
