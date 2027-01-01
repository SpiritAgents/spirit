//! Projects daemon events and snapshots into TUI state.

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
        RuntimeEvent, ToolUiRequest, apply_provider_tool_host_ui, approval_prompt_text,
        build_tool_preview_block, build_tool_result_block, build_tool_running_block,
        format_tool_failed_message, format_tool_ui_message, merge_existing_tool_metadata,
        tool_approval_block, tool_failed_block, tool_output_for_message,
    },
    ports::SubagentSessionSummary,
    session::SessionModel,
    tool_ui::{tool_request_from_host_value, tool_request_from_streaming_preview},
    view::{
        AssistantAuxKind, ContextUsageView, MessageRole, MessageSender, PendingAssistantAux,
        ThreadMessage,
    },
};

const STREAMING_TOOL_OUTPUT_TAIL_LINES: usize = 20;

/// Only the final running card in an uninterrupted stream reaches the UI.
/// Different requests can contribute metadata even when the call ID matches.
pub(crate) struct PendingToolOutput {
    tool_call_id: String,
    tool_name: String,
    request: Value,
}

impl PendingToolOutput {
    fn continues_with(&self, event: &BridgeRuntimeEvent) -> bool {
        matches!(event, BridgeRuntimeEvent::ToolExecutionOutputChunk {
            tool_call_id, tool_name, request, ..
        } if !tool_call_id.is_empty()
            && *tool_call_id == self.tool_call_id
            && *tool_name == self.tool_name
            && *request == self.request)
    }
}

fn pending_aux(kind: AssistantAuxKind, detail_text: Option<String>) -> PendingAssistantAux {
    PendingAssistantAux {
        kind,
        status_text: String::new(),
        detail_text,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PendingApprovalKind {
    Tool,
    Manual,
}

/// A turn another client or thread started in a subagent, from `session.subagentEvents`.
#[derive(Clone, Debug, serde::Deserialize)]
pub(crate) struct RemoteUserTurn {
    pub(crate) text: String,
    #[serde(default)]
    pub(crate) sender: Option<MessageSender>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PendingSessionTitle {
    pub(crate) title: String,
    pub(crate) title_source: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PendingWorkspaceChange {
    pub(crate) workspace_root: String,
    pub(crate) workspace_binding: String,
    pub(crate) git_branch: Option<String>,
}

#[derive(Default)]
pub(crate) enum TodoCacheState {
    /// Fresh session with no todo-mutating events or archive load yet.
    #[default]
    FreshEmpty,
    /// Successfully loaded todos for `session_id`.
    Loaded {
        session_id: String,
        todos: Vec<crate::rewind::HostTodoRecord>,
    },
    /// Most recent todo fetch for `session_id` failed; wait for the next dirty trigger before retrying.
    Failed { session_id: String },
}

pub(crate) struct RuntimeSyncState {
    pub(crate) session: SessionModel,
    pub(crate) pending_aux_state: Option<PendingAssistantAux>,
    has_pending_user_turn: bool,
    pub(crate) pending_approval_kind: Option<PendingApprovalKind>,
    pub(crate) current_pending_approval: Option<BridgePendingApproval>,
    pub(crate) pending_questions_active: bool,
    pub(crate) pending_assistant_has_output: bool,
    pub(crate) is_busy_cache: bool,
    pub(crate) child_sessions_cache: Vec<SubagentSessionSummary>,
    pub(crate) subagent_message_cache: HashMap<String, Vec<ThreadMessage>>,
    /// A `session.desktopTimelineUpdated` arrived; the TUI applies it once idle.
    pub(crate) desktop_timeline_resync_pending: bool,
    /// Latest `session.titleUpdated` update for this session; TUI takes and applies it.
    pub(crate) pending_session_title: Option<PendingSessionTitle>,
    /// Latest `session.workspaceChanged` notification for this session; TUI takes and applies it.
    pub(crate) pending_workspace_change: Option<PendingWorkspaceChange>,
    pub(crate) events: VecDeque<RuntimeEvent>,
    /// True once a session load, todo-mutating tool, or turn completion requires
    /// refreshing session todos from the daemon.
    pub(crate) todos_dirty: bool,
    pub(crate) todo_cache: TodoCacheState,
    task_output: HashMap<String, TaskOutput>,
    tool_output_stream: HashMap<String, TaskOutput>,
}

impl RuntimeSyncState {
    pub(crate) fn clear_task_output(&mut self) {
        self.task_output.clear();
        self.tool_output_stream.clear();
    }

    pub(crate) fn new() -> Self {
        Self {
            session: SessionModel::new(),
            pending_aux_state: None,
            has_pending_user_turn: false,
            pending_approval_kind: None,
            current_pending_approval: None,
            pending_questions_active: false,
            pending_assistant_has_output: false,
            is_busy_cache: false,
            child_sessions_cache: Vec::new(),
            subagent_message_cache: HashMap::new(),
            desktop_timeline_resync_pending: false,
            pending_session_title: None,
            pending_workspace_change: None,
            events: VecDeque::new(),
            todos_dirty: false,
            todo_cache: TodoCacheState::FreshEmpty,
            task_output: HashMap::new(),
            tool_output_stream: HashMap::new(),
        }
    }

    pub(crate) fn apply_bridge_events(&mut self, events: Vec<BridgeRuntimeEvent>) {
        let mut pending = None;
        self.apply_buffered_bridge_events(events, &mut pending);
        self.flush_tool_output(&mut pending);
    }

    pub(crate) fn apply_buffered_bridge_events(
        &mut self,
        events: Vec<BridgeRuntimeEvent>,
        pending: &mut Option<PendingToolOutput>,
    ) {
        for event in events {
            if pending
                .as_ref()
                .is_some_and(|prev| !prev.continues_with(&event))
            {
                self.flush_tool_output(pending);
            }
            match event {
                BridgeRuntimeEvent::BeginAssistantResponse { aux_kind } => {
                    if let Some(kind) = aux_kind {
                        self.pending_aux_state = Some(pending_aux(kind, None));
                    }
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
                BridgeRuntimeEvent::BackgroundCompactionCompleted { text } => {
                    self.events
                        .push_back(RuntimeEvent::BackgroundCompactionCompleted(text));
                }
                BridgeRuntimeEvent::UpdatePendingAssistantCompaction { text, finalized } => {
                    // Automatic compaction resumes the same response without another begin event.
                    self.pending_aux_state = if finalized {
                        self.has_pending_user_turn
                            .then(|| pending_aux(AssistantAuxKind::Thinking, None))
                    } else {
                        (!text.is_empty())
                            .then(|| pending_aux(AssistantAuxKind::Compacting, Some(text.clone())))
                    };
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
                BridgeRuntimeEvent::AssistantResponseCompleted
                | BridgeRuntimeEvent::RemovePendingAssistant => {
                    self.pending_assistant_has_output = false;
                    // A failed or skipped compaction may complete without a final summary.
                    if self
                        .pending_aux_state
                        .as_ref()
                        .is_some_and(|aux| aux.kind == AssistantAuxKind::Compacting)
                    {
                        self.pending_aux_state = None;
                    }
                    if matches!(event, BridgeRuntimeEvent::AssistantResponseCompleted) {
                        self.todos_dirty = true;
                        self.events
                            .push_back(RuntimeEvent::AssistantResponseCompleted);
                    } else {
                        self.events.push_back(RuntimeEvent::RemovePendingAssistant);
                    }
                }
                BridgeRuntimeEvent::ApprovalRequested { approval } => {
                    let (_, approval_body) =
                        approval_prompt_text(&approval.prompt, &approval.tool_name);
                    let mut block = tool_approval_block(
                        &approval.tool_name,
                        approval.tool_call_id.as_deref(),
                        &approval.prompt,
                        approval.remember_target.is_some(),
                    );
                    apply_provider_tool_host_ui(&mut block, approval.host_ui.as_ref());
                    self.events.push_back(RuntimeEvent::UpsertToolMessage {
                        message: ThreadMessage::with_tool_block(
                            MessageRole::Agent,
                            approval_body,
                            block,
                        ),
                        insert: true,
                    });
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
                    host_ui,
                    tool_call_id,
                    tool_name,
                    request,
                    parent_tool_call_id,
                } => {
                    self.tool_output_stream.remove(&tool_call_id);
                    if should_hide_tool_card(&tool_name) {
                        continue;
                    }
                    let parsed_request = tool_request_from_host_value(request)
                        .unwrap_or_else(|_| ToolUiRequest::new(tool_name.clone(), Value::Null));
                    let mut block = build_tool_running_block(
                        &tool_name,
                        &tool_call_id,
                        parent_tool_call_id,
                        &parsed_request,
                    );
                    apply_provider_tool_host_ui(&mut block, host_ui.as_ref());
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
                } => {
                    if matches!(decision_kind.as_str(), "deny" | "guidance")
                        || should_hide_tool_card(&tool_name)
                    {
                        continue;
                    }
                    let parsed_request = tool_request_from_host_value(request)
                        .unwrap_or_else(|_| ToolUiRequest::new(tool_name.clone(), Value::Null));
                    let block =
                        build_tool_running_block(&tool_name, &tool_call_id, None, &parsed_request);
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
                    self.todos_dirty = true;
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
                        let empty = TaskOutput::default();
                        let output = task
                            .get("id")
                            .and_then(Value::as_str)
                            .and_then(|id| self.task_output.get(id))
                            .unwrap_or(&empty);
                        push_task_tool_event(&mut self.events, &task, output, false, false, None);
                    }
                }
                BridgeRuntimeEvent::BackgroundTaskOutput { task, chunk } => {
                    if let Some(id) = task.get("id").and_then(Value::as_str) {
                        let output = self.task_output.entry(id.to_string()).or_default();
                        output.append(&chunk);
                        push_task_tool_event(&mut self.events, &task, output, false, false, None);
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
                        Ok(output) => push_task_tool_event(
                            &mut self.events,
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
                BridgeRuntimeEvent::ContextUsageUpdated { usage } => {
                    self.events
                        .push_back(RuntimeEvent::ContextUsageUpdated(ContextUsageView {
                            context_window: usage.context_window,
                            input_tokens: usage.input_tokens,
                            output_tokens: usage.output_tokens,
                            total_tokens: usage.total_tokens,
                        }));
                }
                BridgeRuntimeEvent::ProvidersChanged {
                    reason,
                    instance_id,
                } => {
                    self.events.push_back(RuntimeEvent::ProvidersChanged {
                        reason,
                        instance_id,
                    });
                }
                BridgeRuntimeEvent::PlanUpdated {} => self.todos_dirty = true,
                BridgeRuntimeEvent::ToolExecutionUiUpdated {
                    tool_call_id,
                    tool_name,
                    arguments_json,
                    host_ui,
                } => {
                    let Some(progress) = host_ui.get("nativeProgress") else {
                        continue;
                    };
                    if should_hide_tool_card(&tool_name) {
                        continue;
                    }
                    let Ok(request) = serde_json::from_str::<Value>(&arguments_json) else {
                        continue;
                    };
                    let parsed = tool_request_from_host_value(request)
                        .unwrap_or_else(|_| ToolUiRequest::new(tool_name.clone(), Value::Null));
                    let mut block =
                        build_tool_running_block(&tool_name, &tool_call_id, None, &parsed);
                    apply_provider_tool_host_ui(&mut block, Some(&host_ui));
                    if let Some(text) = progress.get("output").and_then(Value::as_str) {
                        block.output_excerpt = Some(text.to_owned());
                    }
                    push_or_coalesce_tool_upsert(
                        &mut self.events,
                        ThreadMessage::with_tool_block(MessageRole::Agent, String::new(), block),
                        true,
                    );
                }
                BridgeRuntimeEvent::ToolExecutionOutputChunk {
                    tool_call_id,
                    tool_name,
                    request,
                    chunk,
                } => {
                    if should_hide_tool_card(&tool_name) {
                        continue;
                    }
                    let output = self
                        .tool_output_stream
                        .entry(tool_call_id.clone())
                        .or_default();
                    output.append(&chunk);
                    *pending = Some(PendingToolOutput {
                        tool_call_id,
                        tool_name,
                        request,
                    });
                }
                BridgeRuntimeEvent::Unknown => {
                    crate::logging::log_event(
                        "[runtime-sync] ignored unrecognized BridgeRuntimeEvent variant (protocol drift)",
                    );
                }
                BridgeRuntimeEvent::ToolExecutionFinished { execution } => {
                    self.tool_output_stream.remove(&execution.tool_call_id);
                    if is_todo_mutating_tool(&execution.tool_name) {
                        self.todos_dirty = true;
                    }
                    if execution.tool_name == "execute"
                        && let Some(task) = execution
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
                            let mut block = if execution.failed {
                                tool_failed_block(
                                    &execution.tool_name,
                                    Some(execution.tool_call_id.as_str()),
                                    Some(&request),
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
                            };
                            if let Some(kind) = block.artifact {
                                let paths = match kind {
                                    crate::view::ToolArtifactKind::Image => &mut block.image_paths,
                                    crate::view::ToolArtifactKind::Video => &mut block.video_paths,
                                };
                                for artifact in execution.artifacts {
                                    if artifact.kind == kind
                                        && !artifact.path.trim().is_empty()
                                        && !paths.contains(&artifact.path)
                                    {
                                        paths.push(artifact.path);
                                    }
                                }
                                // MCP calls can have the same card and artifacts. Only the host
                                // marks a direct turn on the request, outside argumentsJson.
                                if request.arguments.get("directModelTurn")
                                    == Some(&Value::Bool(true))
                                {
                                    let result = if execution.failed {
                                        Err(execution.output.clone())
                                    } else {
                                        Ok(paths.clone())
                                    };
                                    self.events
                                        .push_back(RuntimeEvent::DirectModelTurnFinished(result));
                                }
                            }
                            apply_provider_tool_host_ui(&mut block, execution.host_ui.as_ref());
                            self.events.push_back(RuntimeEvent::UpsertToolMessage {
                                message: ThreadMessage::with_tool_block(
                                    MessageRole::Agent,
                                    if execution.failed {
                                        format_tool_failed_message(
                                            &execution.tool_name,
                                            &execution.output,
                                        )
                                    } else {
                                        format_tool_ui_message(
                                            &request,
                                            &execution.tool_name,
                                            &execution.output,
                                        )
                                    },
                                    block,
                                ),
                                insert: true,
                            });
                        }
                        Err(err) => {
                            let mut block = if execution.failed {
                                tool_failed_block(
                                    &execution.tool_name,
                                    Some(execution.tool_call_id.as_str()),
                                    None,
                                    &t!("tui.tool.failed_headline"),
                                    &execution.output,
                                )
                            } else {
                                tool_failed_block(
                                    &execution.tool_name,
                                    Some(execution.tool_call_id.as_str()),
                                    None,
                                    &t!("tui.tool.done_request_parse_failed_headline"),
                                    &err.to_string(),
                                )
                            };
                            apply_provider_tool_host_ui(&mut block, execution.host_ui.as_ref());
                            self.events.push_back(RuntimeEvent::UpsertToolMessage {
                                message: ThreadMessage::with_tool_block(
                                    MessageRole::Agent,
                                    if execution.failed {
                                        t!(
                                            "tui.tool.failed_request_parse",
                                            output = tool_output_for_message(
                                                &execution.tool_name,
                                                &execution.output,
                                                true
                                            )
                                        )
                                        .into_owned()
                                    } else {
                                        t!(
                                            "tui.tool.done_request_parse_failed",
                                            err = err,
                                            output = tool_output_for_message(
                                                &execution.tool_name,
                                                &execution.output,
                                                false
                                            )
                                        )
                                        .into_owned()
                                    },
                                    block,
                                ),
                                insert: true,
                            });
                        }
                    }
                }
            }
        }
    }

    pub(crate) fn flush_tool_output(&mut self, pending: &mut Option<PendingToolOutput>) {
        let Some(PendingToolOutput {
            tool_call_id,
            tool_name,
            request,
        }) = pending.take()
        else {
            return;
        };
        let output = &self.tool_output_stream[&tool_call_id];
        let excerpt = streaming_tool_output_excerpt(output);
        let parsed_request = tool_request_from_host_value(request)
            .unwrap_or_else(|_| ToolUiRequest::new(tool_name.clone(), Value::Null));
        let mut block = build_tool_running_block(&tool_name, &tool_call_id, None, &parsed_request);
        block.output_excerpt = excerpt;
        push_or_coalesce_tool_upsert(
            &mut self.events,
            ThreadMessage::with_tool_block(MessageRole::Agent, String::new(), block),
            true,
        );
    }

    pub(crate) fn push_remote_user_turn(&mut self, text: String, sender: Option<MessageSender>) {
        self.events
            .push_back(RuntimeEvent::PushMessage(ThreadMessage::from_sender(
                text, sender,
            )));
    }

    pub(crate) fn apply_subagent_bridge_events(
        &mut self,
        session_id: &str,
        events: Vec<BridgeRuntimeEvent>,
        user_turn: Option<RemoteUserTurn>,
    ) {
        let cache = self
            .subagent_message_cache
            .entry(session_id.to_string())
            .or_default();
        for event in events {
            match event {
                BridgeRuntimeEvent::BeginAssistantResponse { .. } => {
                    cache.push(ThreadMessage::new(MessageRole::Agent, String::new()));
                }
                BridgeRuntimeEvent::AssistantChunk { text } => {
                    if let Some(last) = cache.last_mut()
                        && matches!(last.role, MessageRole::Agent)
                    {
                        last.content.push_str(&text);
                        continue;
                    }
                    cache.push(ThreadMessage::new(MessageRole::Agent, text));
                }
                BridgeRuntimeEvent::ReplacePendingAssistant { text } => {
                    if let Some(last) = cache.last_mut()
                        && matches!(last.role, MessageRole::Agent)
                    {
                        last.content = text;
                        continue;
                    }
                    cache.push(ThreadMessage::new(MessageRole::Agent, text));
                }
                BridgeRuntimeEvent::Unknown => {
                    crate::logging::log_event(&format!(
                        "[runtime-sync] ignored unrecognized subagent BridgeRuntimeEvent variant session={session_id}"
                    ));
                }
                _ => {}
            }
        }
        // The batch drains the previous turn before the daemon starts this one.
        if let Some(turn) = user_turn.filter(|turn| !turn.text.trim().is_empty()) {
            cache.push(ThreadMessage::from_sender(turn.text, turn.sender));
        }
    }

    pub(crate) fn apply_snapshot(&mut self, snapshot: BridgeRuntimeSnapshot) {
        self.session.clear_pending_images();
        self.session.clear_pending_mcp_resources();
        self.session.set_approval_level(snapshot.approval_level);
        for path in snapshot.pending_image_paths {
            self.session.add_pending_image(path);
        }
        for resource in snapshot.pending_mcp_resources {
            self.session.add_pending_mcp_resource(resource);
        }

        self.pending_aux_state = snapshot.pending_aux_state;
        self.has_pending_user_turn = snapshot.pending_user_turn.is_some();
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
        if self.is_busy_cache && !snapshot.is_busy {
            self.todos_dirty = true;
        }
        self.is_busy_cache = snapshot.is_busy;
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
            } => {
                if is_todo_mutating_tool(&tool_name) {
                    self.todos_dirty = true;
                }
                self.push_manual_tool_command_message(request, &tool_name, &output, failed);
            }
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
                            format_tool_failed_message(tool_name, output)
                        } else {
                            format_tool_ui_message(&request, tool_name, output)
                        },
                        if failed {
                            tool_failed_block(
                                tool_name,
                                None,
                                Some(&request),
                                &t!("tui.tool.failed_headline"),
                                output,
                            )
                        } else {
                            build_tool_result_block(&request, tool_name, None, output)
                        },
                    )));
            }
            Err(err) => {
                let display = tool_output_for_message(tool_name, output, failed);
                self.events
                    .push_back(RuntimeEvent::PushMessage(ThreadMessage::new(
                        MessageRole::Agent,
                        if failed {
                            t!("tui.tool.failed_request_parse", output = display).into_owned()
                        } else {
                            t!(
                                "tui.tool.done_request_parse_failed",
                                err = err,
                                output = display
                            )
                            .into_owned()
                        },
                    )));
            }
        }
    }

    fn push_manual_tool_command_failure(&mut self, request: Option<Value>, error: &str) {
        if let Some(request) = request
            && let Ok(request) = tool_request_from_host_value(request)
        {
            self.events
                .push_back(RuntimeEvent::PushMessage(ThreadMessage::with_tool_block(
                    MessageRole::Agent,
                    format_tool_failed_message(&request.name, error),
                    tool_failed_block(
                        &request.name,
                        None,
                        Some(&request),
                        &t!("tui.tool.failed_headline"),
                        error,
                    ),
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

fn push_task_tool_event(
    events: &mut VecDeque<RuntimeEvent>,
    task: &Value,
    output: &TaskOutput,
    notice: bool,
    restored: bool,
    error: Option<&str>,
) {
    match crate::background_task_display::task_tool_message(task, output, notice, restored, error) {
        Ok(message) => push_or_coalesce_tool_upsert(events, message, notice),
        Err(error) => events.push_back(RuntimeEvent::PushMessage(ThreadMessage::new(
            MessageRole::Agent,
            error,
        ))),
    }
}

fn push_or_coalesce_tool_upsert(
    events: &mut VecDeque<RuntimeEvent>,
    mut message: ThreadMessage,
    insert: bool,
) {
    if let Some(target_id) = message
        .tool_block
        .as_ref()
        .and_then(|block| block.tool_call_id.as_deref())
        .filter(|id| !id.is_empty())
        && let Some(RuntimeEvent::UpsertToolMessage {
            message: prev_message,
            insert: prev_insert,
        }) = events.back_mut()
        && prev_message
            .tool_block
            .as_ref()
            .and_then(|block| block.tool_call_id.as_deref())
            == Some(target_id)
    {
        merge_existing_tool_metadata(prev_message, &mut message);
        *prev_message = message;
        *prev_insert |= insert;
        return;
    }
    events.push_back(RuntimeEvent::UpsertToolMessage { message, insert });
}

fn streaming_tool_output_excerpt(output: &TaskOutput) -> Option<String> {
    if output.text.trim().is_empty() {
        return None;
    }
    let body = output
        .text
        .strip_suffix("\r\n")
        .or_else(|| output.text.strip_suffix('\n'))
        .unwrap_or(output.text.as_str());

    let mut tail_rev = [""; STREAMING_TOOL_OUTPUT_TAIL_LINES];
    let mut count = 0usize;
    let mut remaining = body;
    let mut has_earlier_lines = false;

    loop {
        let (prefix, raw_line) = match remaining.rfind('\n') {
            Some(nl) => (Some(&remaining[..nl]), &remaining[nl + 1..]),
            None => (None, remaining),
        };
        let line_no_cr = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        let cleaned = line_no_cr
            .rsplit('\r')
            .find(|segment| !segment.is_empty())
            .unwrap_or("");
        tail_rev[count] = cleaned;
        count += 1;

        match prefix {
            Some(rest) if count < STREAMING_TOOL_OUTPUT_TAIL_LINES => {
                remaining = rest;
            }
            Some(_) => {
                has_earlier_lines = true;
                break;
            }
            None => break,
        }
    }

    let trimmed_head = output.truncated || has_earlier_lines;
    let estimated_len = tail_rev[..count]
        .iter()
        .map(|line| line.len() + 1)
        .sum::<usize>()
        + if trimmed_head { "…\n".len() } else { 0 };
    let mut joined = String::with_capacity(estimated_len);
    if trimmed_head {
        joined.push('…');
    }
    for (idx, line) in tail_rev[..count].iter().rev().enumerate() {
        if trimmed_head || idx > 0 {
            joined.push('\n');
        }
        joined.push_str(line);
    }
    (!joined.trim().is_empty()).then_some(joined)
}

fn should_hide_tool_card(tool_name: &str) -> bool {
    tool_name == "todo_write"
}

fn is_todo_mutating_tool(tool_name: &str) -> bool {
    matches!(tool_name, "todo_write" | "execute")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ask_questions::{
        AskQuestionsOptionSpec, AskQuestionsQuestionSpec, AskQuestionsRequest,
    };
    use crate::host_protocol::bridge::{
        BridgePendingQuestions, BridgeToolApprovalPrompt, BridgeToolApprovalRequest,
        BridgeToolExecution,
    };
    use crate::host_runtime::upsert_tool_message;
    use crate::view::ToolUiPhase;
    use serde_json::json;

    fn drain_into_messages(
        sync: &mut RuntimeSyncState,
        messages: &mut Vec<ThreadMessage>,
    ) -> Vec<RuntimeEvent> {
        let mut other = Vec::new();
        for event in sync.events.drain(..) {
            match event {
                RuntimeEvent::PushMessage(message) => messages.push(message),
                RuntimeEvent::UpsertToolMessage { message, insert } => {
                    upsert_tool_message(messages, message, insert);
                }
                ev => other.push(ev),
            }
        }
        other
    }

    #[test]
    fn background_compaction_preserves_pending_response_state() {
        let mut sync = RuntimeSyncState::new();
        sync.apply_bridge_events(vec![
            serde_json::from_value(json!({"kind":"begin-assistant-response","auxKind":"thinking"}))
                .unwrap(),
            serde_json::from_value(
                json!({"kind":"background-compaction-completed","text":"Ready"}),
            )
            .unwrap(),
        ]);
        assert_eq!(
            sync.pending_aux_state.as_ref().unwrap().kind,
            AssistantAuxKind::Thinking
        );
        assert!(
            matches!(sync.events.back(),Some(RuntimeEvent::BackgroundCompactionCompleted(text)) if text=="Ready")
        );
    }

    #[test]
    fn manual_compaction_streams_into_the_pending_row_and_keeps_the_final_summary() {
        let mut sync = RuntimeSyncState::new();
        let apply = |sync: &mut RuntimeSyncState, event| {
            sync.apply_bridge_events(vec![serde_json::from_value(event).unwrap()]);
        };
        apply(
            &mut sync,
            json!({"kind": "begin-assistant-response", "auxKind": "compacting"}),
        );
        let aux = sync.pending_aux_state.as_ref().unwrap();
        assert_eq!(aux.kind, AssistantAuxKind::Compacting);
        assert!(aux.detail_text.is_none());
        apply(
            &mut sync,
            json!({"kind": "update-pending-assistant-compaction", "text": "Partial"}),
        );
        let aux = sync.pending_aux_state.as_ref().unwrap();
        assert_eq!(aux.detail_text.as_deref(), Some("Partial"));
        apply(
            &mut sync,
            json!({"kind": "update-pending-assistant-compaction", "text": "Done", "finalized": true}),
        );
        assert!(sync.pending_aux_state.is_none());
        assert!(matches!(
            sync.events.back(),
            Some(RuntimeEvent::UpdatePendingAssistantCompaction(text)) if text == "Done"
        ));
    }

    #[test]
    fn automatic_compaction_resumes_thinking_after_a_partial_snapshot() {
        let mut sync = RuntimeSyncState::new();
        let snapshot = json!({
            "pendingUserTurn": "Continue",
            "pendingImagePaths": [],
            "pendingMcpResources": [],
            "pendingAuxState": {"kind": "compacting", "statusText": "", "detailText": "Partial"},
            "isBusy": true,
            "hasPendingApproval": false,
            "hasPendingManualApproval": false,
            "hasPendingQuestions": false,
        });
        sync.apply_snapshot(serde_json::from_value(snapshot).unwrap());
        sync.apply_bridge_events(vec![BridgeRuntimeEvent::UpdatePendingAssistantCompaction {
            text: "Final summary".to_string(),
            finalized: true,
        }]);
        let aux = sync.pending_aux_state.as_ref().unwrap();
        assert_eq!(aux.kind, AssistantAuxKind::Thinking);
        assert!(aux.detail_text.is_none());
    }

    #[test]
    fn tool_lifecycle_updates_single_card_in_place() {
        let mut sync = RuntimeSyncState::new();
        let mut messages = Vec::new();
        let request =
            json!({ "name": "execute", "code": "await tools.read_file({ path: 'README.md' })" });

        sync.apply_bridge_events(vec![BridgeRuntimeEvent::StreamingToolPreview {
            tool_call_id: "call-1".to_string(),
            tool_name: "execute".to_string(),
            arguments_json: r#"{"code":"await tools.read_file({ path: 'README.md' })"}"#
                .to_string(),
        }]);
        drain_into_messages(&mut sync, &mut messages);
        assert_eq!(messages.len(), 1);
        assert_eq!(
            messages[0].tool_block.as_ref().map(|b| b.phase),
            Some(ToolUiPhase::Preview)
        );

        sync.apply_bridge_events(vec![BridgeRuntimeEvent::ToolCallStarted {
            host_ui: None,
            tool_call_id: "call-1".to_string(),
            tool_name: "execute".to_string(),
            request: request.clone(),
            parent_tool_call_id: None,
        }]);
        drain_into_messages(&mut sync, &mut messages);
        assert_eq!(messages.len(), 1);
        assert_eq!(
            messages[0].tool_block.as_ref().map(|b| b.phase),
            Some(ToolUiPhase::Running)
        );

        sync.apply_bridge_events(vec![BridgeRuntimeEvent::ToolExecutionFinished {
            execution: BridgeToolExecution {
                artifacts: Vec::new(),
                host_ui: None,
                tool_call_id: "call-1".to_string(),
                tool_name: "execute".to_string(),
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
    fn generated_assets_and_localized_cards_follow_the_host_through_restore() {
        use crate::view::ToolArtifactKind;

        for (kind, wire) in [
            (ToolArtifactKind::Image, "image"),
            (ToolArtifactKind::Video, "video"),
        ] {
            let mut sync = RuntimeSyncState::new();
            let mut messages = Vec::new();
            let request = json!({
                "name": "tool_call",
                "kind": "lazyToolGateway",
                "argumentsJson": r#"{"provider":"mcp","server":"studio","tool":"render","arguments":{"aspect_ratio":"3:2"}}"#,
                "mcpToolCard": {
                    "artifact": wire,
                    "headlines": { "en-US": { "default": "Render", "running": "Rendering", "succeeded": "Rendered" } }
                }
            });
            sync.apply_bridge_events(vec![BridgeRuntimeEvent::ToolCallStarted {
                host_ui: None,
                tool_call_id: "call".into(),
                tool_name: "tool_call".into(),
                request: request.clone(),
                parent_tool_call_id: Some("parent".into()),
            }]);
            drain_into_messages(&mut sync, &mut messages);
            let running = messages[0].tool_block.as_ref().unwrap();
            assert_eq!(running.artifact, Some(kind));
            assert_eq!(running.headline, "Rendering");
            sync.apply_bridge_events(vec![
                serde_json::from_value(json!({
                    "kind": "tool-execution-finished",
                    "execution": {
                        "toolCallId": "call",
                        "toolName": "tool_call",
                        "request": request,
                        "failed": false,
                        "output": "path: /untrusted",
                        "artifacts": [
                            {"kind":wire,"path":"/first"},
                            {"kind":wire,"path":"/second"}
                        ]
                    }
                }))
                .unwrap(),
            ]);
            drain_into_messages(&mut sync, &mut messages);
            let saved = crate::rewind::conversation_snapshots(&messages, &Default::default(), None);
            let (restored, _) = crate::rewind::restore_conversation(&saved);
            assert_eq!(restored.len(), 1);
            let result = restored[0].tool_block.as_ref().unwrap();
            assert_eq!(result.artifact, Some(kind));
            assert_eq!(result.headline, "Rendered");
            let target =
                serde_json::from_str::<Value>(result.args_excerpt.as_deref().unwrap()).unwrap();
            assert_eq!(target["arguments"]["aspect_ratio"], "3:2");
            assert_eq!(result.parent_tool_call_id.as_deref(), Some("parent"));
            let paths = match kind {
                ToolArtifactKind::Image => &result.image_paths,
                ToolArtifactKind::Video => &result.video_paths,
            };
            assert_eq!(paths, &["/first", "/second"]);
        }
    }

    #[test]
    fn mcp_access_approval_shows_run_level_and_one_time_choices() {
        let event: BridgeRuntimeEvent = serde_json::from_value(json!({
            "kind": "approval-requested",
            "approval": {
                "toolCallId": "exec-1#cm1",
                "toolName": "schedule",
                "request": {},
                "prompt": {
                    "kind": "tool",
                    "request": {
                        "kind": "mcp_access",
                        "server": "tasks",
                        "title": "Schedule a daily review?",
                        "body": "Summarize recent changes.",
                        "notificationBody": "Review requested.",
                        "requestedApprovalLevel": "bypass-approval"
                    }
                }
            }
        }))
        .expect("per-call approval");
        let mut sync = RuntimeSyncState::new();
        let mut messages = Vec::new();
        sync.apply_bridge_events(vec![event]);
        drain_into_messages(&mut sync, &mut messages);

        let block = messages[0].tool_block.as_ref().expect("approval card");
        assert_eq!(block.phase, ToolUiPhase::PendingApproval);
        assert_eq!(block.tool_call_id.as_deref(), Some("exec-1#cm1"));
        assert_eq!(
            block.detail_lines,
            [
                "Schedule a daily review?".to_string(),
                "Summarize recent changes.".to_string(),
                t!(
                    "tui.tool.approval.field.run_approval",
                    level = t!("tui.tool.approval.level.bypass")
                )
                .into_owned(),
                t!("tui.tool.approval.shortcuts").into_owned()
            ]
        );
    }

    #[test]
    fn approval_flow_updates_inner_card_in_place_and_keeps_parent_link() {
        let mut sync = RuntimeSyncState::new();
        let mut messages = Vec::new();
        let exec_req =
            json!({ "name": "execute", "code": "await tools.delete_file({ path: 'tmp.txt' })" });
        let delete_req = json!({ "name": "delete_file", "path": "tmp.txt" });

        sync.apply_bridge_events(vec![
            BridgeRuntimeEvent::ToolCallStarted {
                host_ui: None,
                tool_call_id: "exec-1".to_string(),
                tool_name: "execute".to_string(),
                request: exec_req,
                parent_tool_call_id: None,
            },
            BridgeRuntimeEvent::ToolCallStarted {
                host_ui: None,
                tool_call_id: "exec-1#cm1".to_string(),
                tool_name: "delete_file".to_string(),
                request: delete_req.clone(),
                parent_tool_call_id: Some("exec-1".to_string()),
            },
            BridgeRuntimeEvent::ApprovalRequested {
                approval: Box::new(BridgePendingApproval {
                    host_ui: None,
                    request_id: Some("req-1".to_string()),
                    prompt: BridgeToolApprovalPrompt::Tool {
                        request: BridgeToolApprovalRequest::DeleteFile {
                            path: "tmp.txt".to_string(),
                        },
                    },
                    request: delete_req.clone(),
                    remember_target: None,
                    tool_call_id: Some("exec-1#cm1".to_string()),
                    tool_name: "delete_file".to_string(),
                    subagent_session_id: None,
                    subagent_title: None,
                }),
            },
        ]);
        drain_into_messages(&mut sync, &mut messages);
        assert_eq!(messages.len(), 2);
        let inner = messages[1].tool_block.as_ref().expect("inner block");
        assert_eq!(inner.tool_call_id.as_deref(), Some("exec-1#cm1"));
        assert_eq!(inner.parent_tool_call_id.as_deref(), Some("exec-1"));
        assert_eq!(inner.phase, ToolUiPhase::PendingApproval);

        sync.apply_bridge_events(vec![BridgeRuntimeEvent::ApprovalResolved {
            tool_call_id: "exec-1#cm1".to_string(),
            tool_name: "delete_file".to_string(),
            request: delete_req.clone(),
            decision_kind: "allow".to_string(),
        }]);
        drain_into_messages(&mut sync, &mut messages);
        assert_eq!(messages.len(), 2);
        let inner = messages[1].tool_block.as_ref().expect("inner block");
        assert_eq!(inner.parent_tool_call_id.as_deref(), Some("exec-1"));
        assert_eq!(inner.phase, ToolUiPhase::Running);

        sync.apply_bridge_events(vec![BridgeRuntimeEvent::ToolExecutionFinished {
            execution: BridgeToolExecution {
                artifacts: Vec::new(),
                host_ui: None,
                tool_call_id: "exec-1#cm1".to_string(),
                tool_name: "delete_file".to_string(),
                request: delete_req,
                output: "denied".to_string(),
                failed: true,
            },
        }]);
        drain_into_messages(&mut sync, &mut messages);
        assert_eq!(messages.len(), 2);
        let inner = messages[1].tool_block.as_ref().expect("inner block");
        assert_eq!(inner.parent_tool_call_id.as_deref(), Some("exec-1"));
        assert_eq!(inner.phase, ToolUiPhase::Failed);
    }

    #[test]
    fn inner_questions_open_ask_questions_form() {
        let mut sync = RuntimeSyncState::new();
        let mut messages = Vec::new();
        let questions = AskQuestionsRequest {
            title: Some("Choose target".to_string()),
            questions: vec![AskQuestionsQuestionSpec {
                id: "q1".to_string(),
                title: "Target".to_string(),
                allow_multiple: false,
                allow_custom_text: None,
                options: vec![AskQuestionsOptionSpec {
                    id: "opt1".to_string(),
                    label: "Debug".to_string(),
                    summary: None,
                }],
            }],
        };

        sync.apply_bridge_events(vec![BridgeRuntimeEvent::QuestionsRequested {
            questions: BridgePendingQuestions {
                request_id: Some("qreq-1".to_string()),
                request: json!({ "name": "ask_questions" }),
                tool_call_id: "exec-1#cm1".to_string(),
                tool_name: "ask_questions".to_string(),
                questions,
            },
        }]);
        let other = drain_into_messages(&mut sync, &mut messages);
        assert!(matches!(
            other.as_slice(),
            [RuntimeEvent::OpenAskQuestions {
                request_id: Some(req_id),
                tool_call_id,
                tool_name,
                ..
            }] if req_id == "qreq-1" && tool_call_id == "exec-1#cm1" && tool_name == "ask_questions"
        ));
    }

    #[test]
    fn native_approval_without_a_start_keeps_the_warning_and_localized_card() {
        let mut sync = RuntimeSyncState::new();
        let mut messages = Vec::new();
        sync.apply_bridge_events(vec![
            serde_json::from_value(json!({
                "kind":"approval-requested","approval":{
                    "toolCallId":"lookup","toolName":"external","request":{"name":"external"},
                    "prompt":{"kind":"hook","message":"Review project access"},
                    "hostUi":{"providerTool":{"headlines":{"en-US":{"default":"Inspect"}}}}
                }
            }))
            .unwrap(),
        ]);
        drain_into_messages(&mut sync, &mut messages);
        let block = messages[0].tool_block.as_ref().unwrap();
        assert_eq!(block.phase, ToolUiPhase::PendingApproval);
        assert!(
            block
                .tool_card_headlines
                .as_ref()
                .unwrap()
                .contains_key("en-US")
        );
        assert!(
            block
                .detail_lines
                .iter()
                .any(|line| line.contains("Review project access"))
        );
    }

    #[test]
    fn native_tool_keeps_running_detail_through_streaming_and_updates_it_on_success() {
        let mut sync = RuntimeSyncState::new();
        let mut messages = Vec::new();
        let request = json!({"name":"external","title":"Inspect","input":{"query":"docs"}});
        let headlines =
            json!({"en-US":{"default":"Inspect","running":"Inspecting","succeeded":"Inspected"}});
        sync.apply_bridge_events(vec![
            serde_json::from_value(json!({
                "kind":"tool-call-started", "toolCallId":"lookup", "toolName":"external",
                "request":request,
                "hostUi":{"providerTool":{"headlines":headlines,"detail":"docs"}}
            }))
            .unwrap(),
        ]);
        sync.apply_bridge_events(vec![BridgeRuntimeEvent::ToolExecutionOutputChunk {
            tool_call_id: "lookup".into(),
            tool_name: "external".into(),
            request: request.clone(),
            chunk: "Reading".into(),
        }]);
        drain_into_messages(&mut sync, &mut messages);
        let block = messages[0].tool_block.as_ref().unwrap();
        assert_eq!(block.detail_lines, ["docs"]);
        assert_eq!(block.output_excerpt.as_deref(), Some("Reading"));
        assert_eq!(
            block.tool_card_headlines.as_ref().unwrap()["en-US"]
                .running
                .as_deref(),
            Some("Inspecting")
        );

        sync.apply_bridge_events(vec![BridgeRuntimeEvent::ToolExecutionFinished {
            execution: BridgeToolExecution {
                artifacts: Vec::new(),
                host_ui: Some(
                    json!({"providerTool":{"headlines":headlines,"detail":"docs/index.md"}}),
                ),
                tool_call_id: "lookup".into(),
                tool_name: "external".into(),
                request,
                output: "Found".into(),
                failed: false,
            },
        }]);
        drain_into_messages(&mut sync, &mut messages);
        assert_eq!(messages.len(), 1);
        let block = messages[0].tool_block.as_ref().unwrap();
        assert_eq!(block.phase, ToolUiPhase::Succeeded);
        assert_eq!(block.detail_lines, ["docs/index.md"]);
        assert_eq!(block.output_excerpt.as_deref(), Some("Found"));
        assert!(block.args_excerpt.as_deref().unwrap().contains("query"));
    }

    #[test]
    fn native_tool_shows_late_detail_alongside_expandable_failure() {
        let mut sync = RuntimeSyncState::new();
        let mut messages = Vec::new();
        sync.apply_bridge_events(vec![BridgeRuntimeEvent::ToolExecutionFinished {
            execution: BridgeToolExecution {
                artifacts: Vec::new(),
                host_ui: Some(json!({"providerTool":{
                    "headlines":{"en-US":{"default":"Inspect"}},
                    "detail":"docs/index.md",
                    "suppressExpand":true
                }})),
                tool_call_id: "lookup".into(),
                tool_name: "external".into(),
                request: json!({"name":"external","title":"Inspect"}),
                output: "Permission denied".into(),
                failed: true,
            },
        }]);
        drain_into_messages(&mut sync, &mut messages);
        let block = messages[0].tool_block.as_ref().unwrap();
        assert_eq!(block.phase, ToolUiPhase::Failed);
        assert_eq!(block.detail_lines, ["docs/index.md"]);
        assert_eq!(block.output_excerpt.as_deref(), Some("Permission denied"));
        assert_eq!(block.suppress_expand, None);
    }

    #[test]
    fn failed_provider_tool_keeps_its_error_expandable() {
        let mut sync = RuntimeSyncState::new();
        let mut messages = Vec::new();
        sync.apply_bridge_events(vec![BridgeRuntimeEvent::ToolExecutionFinished {
            execution: BridgeToolExecution {
                artifacts: Vec::new(),
                host_ui: Some(json!({
                    "providerTool": {
                        "headlines": { "en-US": { "default": "Search", "running": "Searching", "succeeded": "Searched" } },
                        "suppressExpand": true
                    }
                })),
                tool_call_id: "exec-1#cm1".to_string(),
                tool_name: "web_search".to_string(),
                request: json!({ "name": "web_search", "query": "q" }),
                output: "search quota exceeded".to_string(),
                failed: true,
            },
        }]);
        drain_into_messages(&mut sync, &mut messages);

        let block = messages[0].tool_block.as_ref().expect("tool card");
        assert_eq!(
            block
                .tool_card_headlines
                .as_ref()
                .and_then(|map| map.get("en-US"))
                .map(|copy| copy.default.as_str()),
            Some("Search")
        );
        assert_eq!(block.suppress_expand, None);
    }

    #[test]
    fn inner_provider_tool_propagates_label_and_suppress_expand() {
        let mut sync = RuntimeSyncState::new();
        let mut messages = Vec::new();
        let req = json!({ "name": "web_search", "query": "rust 2026" });

        sync.apply_bridge_events(vec![
            BridgeRuntimeEvent::ToolCallStarted {
                    host_ui: None,
                tool_call_id: "exec-1".to_string(),
                tool_name: "execute".to_string(),
                request: json!({ "name": "execute", "code": "await tools.web_search({ query: 'rust 2026' })" }),
                parent_tool_call_id: None,
            },
            BridgeRuntimeEvent::ToolCallStarted {
                    host_ui: None,
                tool_call_id: "exec-1#cm1".to_string(),
                tool_name: "web_search".to_string(),
                request: req.clone(),
                parent_tool_call_id: Some("exec-1".to_string()),
            },
            BridgeRuntimeEvent::ToolExecutionFinished {
                execution: BridgeToolExecution {
                    artifacts: Vec::new(),
                    host_ui: Some(json!({
                        "providerTool": {
                            "headlines": { "en-US": { "default": "Search", "running": "Searching", "succeeded": "Searched" } },
                            "suppressExpand": true
                        }
                    })),
                    tool_call_id: "exec-1#cm1".to_string(),
                    tool_name: "web_search".to_string(),
                    request: req,
                    output: "search results".to_string(),
                    failed: false,
                },
            },
        ]);
        drain_into_messages(&mut sync, &mut messages);
        assert_eq!(messages.len(), 2);
        let inner = messages[1]
            .tool_block
            .as_ref()
            .expect("inner provider tool");
        assert_eq!(inner.parent_tool_call_id.as_deref(), Some("exec-1"));
        assert_eq!(
            inner
                .tool_card_headlines
                .as_ref()
                .and_then(|map| map.get("en-US"))
                .map(|copy| copy.default.as_str()),
            Some("Search")
        );
        assert_eq!(inner.suppress_expand, Some(true));
    }

    #[test]
    fn shell_tool_execution_finished_parses_succeeded_failed_and_plain_outputs() {
        let mut sync = RuntimeSyncState::new();
        let mut messages = Vec::new();

        let succeeded_output = json!({
            "terminal": "zsh",
            "workspace": "/repo",
            "command": "printf 'a\\nb\\n'",
            "exitCode": 0,
            "output": "a\nb\n",
        })
        .to_string();
        let failed_output = json!({
            "terminal": "zsh",
            "workspace": "/repo",
            "command": "cargo check",
            "exitCode": 101,
            "output": "error: expected `;`\n  --> src/main.rs:4",
            "truncated": true,
        })
        .to_string();

        sync.apply_bridge_events(vec![
            BridgeRuntimeEvent::ToolExecutionFinished {
                execution: BridgeToolExecution {
                    artifacts: Vec::new(),
                    host_ui: None,
                    tool_call_id: "shell-ok".to_string(),
                    tool_name: "shell".to_string(),
                    request: json!({ "name": "shell", "command": "printf 'a\\nb\\n'" }),
                    output: succeeded_output,
                    failed: false,
                },
            },
            BridgeRuntimeEvent::ToolExecutionFinished {
                execution: BridgeToolExecution {
                    artifacts: Vec::new(),
                    host_ui: None,
                    tool_call_id: "shell-fail".to_string(),
                    tool_name: "shell".to_string(),
                    request: json!({ "name": "shell", "command": "cargo check" }),
                    output: failed_output,
                    failed: true,
                },
            },
            BridgeRuntimeEvent::ToolExecutionFinished {
                execution: BridgeToolExecution {
                    artifacts: Vec::new(),
                    host_ui: None,
                    tool_call_id: "shell-err".to_string(),
                    tool_name: "shell".to_string(),
                    request: json!({ "name": "shell", "command": "rm -rf /" }),
                    output: "Command denied by policy".to_string(),
                    failed: true,
                },
            },
        ]);
        drain_into_messages(&mut sync, &mut messages);
        assert_eq!(messages.len(), 3);

        let ok_block = messages[0].tool_block.as_ref().expect("succeeded block");
        assert_eq!(ok_block.phase, ToolUiPhase::Succeeded);
        assert_eq!(ok_block.output_excerpt.as_deref(), Some("a\nb\n"));
        assert!(!messages[0].content.contains("\"terminal\""));

        let fail_block = messages[1].tool_block.as_ref().expect("failed block");
        assert_eq!(fail_block.phase, ToolUiPhase::Failed);
        assert_eq!(
            fail_block.output_excerpt.as_deref(),
            Some("error: expected `;`\n  --> src/main.rs:4")
        );
        assert!(messages[1].content.contains("error: expected `;`"));
        assert!(!messages[1].content.contains("\"exitCode\""));

        let plain_block = messages[2].tool_block.as_ref().expect("plain error block");
        assert_eq!(plain_block.phase, ToolUiPhase::Failed);
        assert!(
            plain_block
                .detail_lines
                .iter()
                .any(|line| line.contains("rm -rf /"))
        );
        assert_eq!(
            plain_block.output_excerpt.as_deref(),
            Some("Command denied by policy")
        );
    }

    #[test]
    fn manual_shell_command_parses_shell_tool_result_for_success_and_failure() {
        let mut sync = RuntimeSyncState::new();
        let mut messages = Vec::new();

        sync.handle_manual_tool_command_result(BridgeManualToolCommandStartResult::Completed {
            request: json!({ "name": "shell", "command": "git status -s" }),
            tool_name: "shell".to_string(),
            output: json!({
                "terminal": "zsh",
                "workspace": "/repo",
                "command": "git status -s",
                "exitCode": 0,
                "output": " M apps/cli/src/host_runtime.rs\n",
            })
            .to_string(),
            failed: false,
            background_execution: false,
        });
        sync.handle_manual_tool_command_result(BridgeManualToolCommandStartResult::Completed {
            request: json!({ "name": "shell", "command": "ls /missing" }),
            tool_name: "shell".to_string(),
            output: json!({
                "terminal": "zsh",
                "workspace": "/repo",
                "command": "ls /missing",
                "exitCode": 2,
                "output": "ls: /missing: No such file or directory\n",
            })
            .to_string(),
            failed: true,
            background_execution: false,
        });
        drain_into_messages(&mut sync, &mut messages);
        assert_eq!(messages.len(), 2);

        let ok_block = messages[0].tool_block.as_ref().expect("manual ok block");
        assert_eq!(ok_block.phase, ToolUiPhase::Succeeded);
        assert_eq!(
            ok_block.output_excerpt.as_deref(),
            Some(" M apps/cli/src/host_runtime.rs\n")
        );
        assert!(!messages[0].content.contains("\"terminal\""));

        let fail_block = messages[1].tool_block.as_ref().expect("manual fail block");
        assert_eq!(fail_block.phase, ToolUiPhase::Failed);
        assert_eq!(
            fail_block.output_excerpt.as_deref(),
            Some("ls: /missing: No such file or directory\n")
        );
        assert!(!messages[1].content.contains("\"terminal\""));
    }

    #[test]
    fn streamed_cards_keep_metadata_and_order_across_output_runs() {
        let mut sync = RuntimeSyncState::new();
        let chunk =
            |id: &str, request: Value, text: &str| BridgeRuntimeEvent::ToolExecutionOutputChunk {
                tool_call_id: id.into(),
                tool_name: "shell".into(),
                request,
                chunk: text.into(),
            };
        let plain = json!({"name": "shell", "command": "check"});
        let mut with_card = plain.clone();
        with_card["_spiritUi"] = json!({"suppressExpand": true});
        sync.apply_bridge_events(vec![
            BridgeRuntimeEvent::ToolCallStarted {
                tool_call_id: "first".into(),
                tool_name: "shell".into(),
                request: plain.clone(),
                host_ui: None,
                parent_tool_call_id: Some("parent".into()),
            },
            chunk("first", with_card, "one\r"),
            chunk("first", plain.clone(), "two\r"),
            chunk("first", plain.clone(), "\n"),
            BridgeRuntimeEvent::AssistantChunk {
                text: "middle".into(),
            },
            chunk("second", Value::Null, "other"),
            chunk("first", plain.clone(), "three"),
            chunk("", plain.clone(), "a"),
            chunk("", plain, "b"),
        ]);

        let events: Vec<_> = sync.events.drain(..).collect();
        let [
            first,
            RuntimeEvent::AssistantChunk(text),
            second,
            resumed,
            a,
            b,
        ] = events.as_slice()
        else {
            panic!("expected independent output runs around the assistant event");
        };
        assert_eq!(text, "middle");
        fn card(event: &RuntimeEvent) -> &crate::view::ToolUiBlock {
            let RuntimeEvent::UpsertToolMessage {
                message,
                insert: true,
            } = event
            else {
                panic!("expected an insertable tool card");
            };
            message.tool_block.as_ref().unwrap()
        }
        let first = card(first);
        assert_eq!(first.parent_tool_call_id.as_deref(), Some("parent"));
        assert_eq!(first.suppress_expand, Some(true));
        assert_eq!(first.output_excerpt.as_deref(), Some("two"));
        assert_eq!(card(second).output_excerpt.as_deref(), Some("other"));
        assert_eq!(card(resumed).output_excerpt.as_deref(), Some("two\nthree"));
        assert_eq!(card(a).output_excerpt.as_deref(), Some("a"));
        assert_eq!(card(b).output_excerpt.as_deref(), Some("ab"));
    }

    #[test]
    fn tool_execution_output_chunks_stream_rolling_tail_and_clear_on_finish() {
        let mut sync = RuntimeSyncState::new();
        let mut messages = Vec::new();

        sync.apply_bridge_events(vec![BridgeRuntimeEvent::ToolCallStarted {
            host_ui: None,
            tool_call_id: "shell-1".to_string(),
            tool_name: "shell".to_string(),
            request: json!({ "name": "shell", "command": "cargo test" }),
            parent_tool_call_id: None,
        }]);
        for idx in 1..=25 {
            sync.apply_bridge_events(vec![BridgeRuntimeEvent::ToolExecutionOutputChunk {
                tool_call_id: "shell-1".to_string(),
                tool_name: "shell".to_string(),
                request: json!({ "name": "shell", "command": "cargo test" }),
                chunk: format!("line-{idx}\n"),
            }]);
        }
        drain_into_messages(&mut sync, &mut messages);
        assert_eq!(messages.len(), 1);
        let running = messages[0].tool_block.as_ref().expect("running shell card");
        assert_eq!(running.phase, ToolUiPhase::Running);
        let excerpt = running
            .output_excerpt
            .as_deref()
            .expect("streaming output excerpt");
        assert!(excerpt.starts_with("…\n"));
        assert!(!excerpt.contains("line-1\n"));
        assert!(excerpt.contains("line-6"));
        assert!(excerpt.ends_with("line-25"));
        assert!(sync.tool_output_stream.contains_key("shell-1"));

        sync.apply_bridge_events(vec![BridgeRuntimeEvent::ToolExecutionFinished {
            execution: BridgeToolExecution {
                artifacts: Vec::new(),
                host_ui: None,
                tool_call_id: "shell-1".to_string(),
                tool_name: "shell".to_string(),
                request: json!({ "name": "shell", "command": "cargo test" }),
                output: json!({
                    "terminal": "zsh",
                    "workspace": "/repo",
                    "command": "cargo test",
                    "exitCode": 0,
                    "output": "ok\n",
                })
                .to_string(),
                failed: false,
            },
        }]);
        drain_into_messages(&mut sync, &mut messages);
        assert!(!sync.tool_output_stream.contains_key("shell-1"));
        let finished = messages[0]
            .tool_block
            .as_ref()
            .expect("finished shell card");
        assert_eq!(finished.phase, ToolUiPhase::Succeeded);
        assert_eq!(finished.output_excerpt.as_deref(), Some("ok\n"));
    }

    #[test]
    fn streaming_tool_output_excerpt_handles_crlf_bare_cr_and_blank_edges() {
        let cases = [
            ("", false, None),
            ("   \r\n\t ", false, None),
            ("alpha\r\nbeta\r\n", false, Some("alpha\nbeta")),
            ("10%\r50%\r100%\r\n", false, Some("100%")),
            ("keep\r\r\nnext", false, Some("keep\nnext")),
            ("\nhello", false, Some("\nhello")),
            ("a\r\n\r\n", false, Some("a\n")),
            ("a\n\r", false, Some("a\n")),
            ("single\r\n", true, Some("…\nsingle")),
        ];
        for (text, truncated, expected) in cases {
            let output = TaskOutput {
                text: text.to_string(),
                truncated,
            };
            assert_eq!(
                streaming_tool_output_excerpt(&output).as_deref(),
                expected,
                "input={text:?} truncated={truncated}"
            );
        }

        let many_crlf: String = (1..=30).map(|i| format!("row-{i}\r\n")).collect();
        let excerpt = streaming_tool_output_excerpt(&TaskOutput {
            text: many_crlf,
            truncated: false,
        })
        .expect("tail excerpt");
        assert!(excerpt.starts_with("…\nrow-11\n"));
        assert!(excerpt.ends_with("\nrow-30"));
        assert!(!excerpt.contains("row-10\n"));
    }

    #[test]
    fn todos_dirty_flag_ignores_streaming_chunks_and_triggers_on_todo_tools_or_completion() {
        let mut sync = RuntimeSyncState::new();
        assert!(!sync.todos_dirty);

        sync.apply_bridge_events(vec![
            BridgeRuntimeEvent::BeginAssistantResponse { aux_kind: None },
            BridgeRuntimeEvent::UpdatePendingAssistantThinking {
                text: "thinking".to_string(),
            },
            BridgeRuntimeEvent::AssistantChunk {
                text: "hello".to_string(),
            },
            BridgeRuntimeEvent::ToolExecutionFinished {
                execution: BridgeToolExecution {
                    artifacts: Vec::new(),
                    host_ui: None,
                    tool_call_id: "read-1".to_string(),
                    tool_name: "read_file".to_string(),
                    request: json!({ "name": "read_file", "path": "README.md" }),
                    output: "ok".to_string(),
                    failed: false,
                },
            },
        ]);
        assert!(
            !sync.todos_dirty,
            "streaming chunks and read-only tools must not mark todos dirty"
        );

        sync.apply_bridge_events(vec![BridgeRuntimeEvent::ToolExecutionFinished {
            execution: BridgeToolExecution {
                artifacts: Vec::new(),
                host_ui: None,
                tool_call_id: "todo-1".to_string(),
                tool_name: "todo_write".to_string(),
                request: json!({ "name": "todo_write", "todos": [] }),
                output: "ok".to_string(),
                failed: false,
            },
        }]);
        assert!(
            sync.todos_dirty,
            "todo_write completion must mark todos dirty"
        );

        sync.todos_dirty = false;
        sync.apply_bridge_events(vec![BridgeRuntimeEvent::AssistantResponseCompleted]);
        assert!(sync.todos_dirty, "turn completion must mark todos dirty");
    }
}
