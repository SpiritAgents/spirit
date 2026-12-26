use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    ask_questions::AskQuestionsRequest,
    ports::ArchivedLlmMessage,
    session::PendingMcpResource,
    view::{AssistantAuxKind, PendingAssistantAux},
};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceCapabilityTrustHookEntry {
    pub event: String,
    pub command: String,
    pub resolved_path: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceCapabilityTrustMcpEntry {
    pub name: String,
    pub transport: String,
    pub detail: String,
    pub source_path: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceCapabilityTrustMcpSection {
    pub content_hash: String,
    pub hash_changed: bool,
    pub items: Vec<WorkspaceCapabilityTrustMcpEntry>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceCapabilityTrustRequest {
    pub workspace_root: String,
    #[serde(default)]
    pub content_hash: String,
    #[serde(default)]
    pub hash_changed: bool,
    #[serde(default)]
    pub hooks: Vec<WorkspaceCapabilityTrustHookEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp: Option<WorkspaceCapabilityTrustMcpSection>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkspaceCapabilityTrustDecision {
    AllowOnce,
    Deny,
    AlwaysTrust,
}

impl WorkspaceCapabilityTrustDecision {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::AllowOnce => "allowOnce",
            Self::Deny => "deny",
            Self::AlwaysTrust => "alwaysTrust",
        }
    }
}

use crate::ports::{ApprovalLevel, deserialize_approval_level_or_default};

#[derive(Clone, Debug)]
pub struct PendingWorkspaceCapabilityTrustRequest {
    pub request_id: String,
    pub request: WorkspaceCapabilityTrustRequest,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionAbortRequest {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_turn_id: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SessionAbortOutcome {
    AbortedActive,
    CancelledQueued,
    NoOp,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionAbortResponse {
    pub ok: bool,
    pub outcome: SessionAbortOutcome,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_turn_id: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SessionTurnStopReason {
    Completed,
    Failed,
    Cancelled,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTurnResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTurnFinishedNotification {
    pub session_id: String,
    pub stop_reason: SessionTurnStopReason,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<SessionTurnResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_turn_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queued: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct BridgeThreadModel {
    #[serde(flatten)]
    pub(crate) model: crate::model_registry::ModelRef,
    pub(crate) options: Option<super::provider::ProviderModelPreferences>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeRuntimeSnapshot {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) thread_model: Option<BridgeThreadModel>,
    pub(crate) pending_user_turn: Option<String>,
    pub(crate) pending_image_paths: Vec<String>,
    pub(crate) pending_mcp_resources: Vec<PendingMcpResource>,
    pub(crate) pending_aux_state: Option<PendingAssistantAux>,
    pub(crate) has_pending_approval: bool,
    pub(crate) has_pending_manual_approval: bool,
    pub(crate) has_pending_questions: bool,
    pub(crate) current_pending_approval: Option<BridgePendingApproval>,
    #[serde(default)]
    pub(crate) child_sessions: Vec<BridgeSubagentSessionSummary>,
    pub(crate) current_pending_questions: Option<BridgePendingQuestions>,
    pub(crate) is_busy: bool,
    #[serde(default, deserialize_with = "deserialize_approval_level_or_default")]
    pub(crate) approval_level: ApprovalLevel,
    pub(crate) background_tool_status: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeExportState {
    pub(crate) api_messages: Vec<Value>,
    pub(crate) request_trace: Vec<Value>,
    pub(crate) system_prompts: Value,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeChatArchive {
    #[serde(default)]
    pub(crate) presentation: Option<Value>,
    #[serde(default)]
    pub(crate) background_task_notifications: Vec<Value>,
    pub(crate) messages: Vec<BridgeChatMessage>,
    pub(crate) assistant_aux: Vec<BridgeAssistantAuxEntry>,
    pub(crate) llm_history: Vec<ArchivedLlmMessage>,
    #[serde(default, deserialize_with = "deserialize_approval_level_or_default")]
    pub(crate) approval_level: ApprovalLevel,
    #[serde(default)]
    pub(crate) subagent_sessions: Vec<BridgeSubagentSessionArchiveEntry>,
    /// Daemon-stored timeline of the session; absent when no client has pushed
    /// one for it.
    #[serde(default)]
    pub(crate) desktop_message_timeline: Option<Vec<crate::thread_timeline::PersistedTimelineTurn>>,
    #[serde(default)]
    pub(crate) desktop_message_timeline_revision: Option<u64>,
    /// Presentation sequence the stored timeline reflects.
    #[serde(default)]
    pub(crate) desktop_presentation_sequence: Option<u64>,
    /// Canonical conversation messages projected by the daemon.
    #[serde(default)]
    pub(crate) projected_messages: Option<Vec<crate::rewind::ConversationMessageSnapshot>>,
}

/// `session.getDesktopTimeline` result (null when the session has none).
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeDesktopTimelineResult {
    pub(crate) revision: u64,
    pub(crate) timeline: Vec<crate::thread_timeline::PersistedTimelineTurn>,
    /// Canonical conversation messages projected by the daemon from `timeline`.
    #[serde(default)]
    pub(crate) projected_messages: Option<Vec<crate::rewind::ConversationMessageSnapshot>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeSubagentSessionSummary {
    pub(crate) session_id: String,
    pub(crate) parent_tool_call_id: String,
    pub(crate) title: String,
    pub(crate) status: crate::ports::SubagentSessionStatus,
    pub(crate) started_at_unix_ms: u64,
    pub(crate) updated_at_unix_ms: u64,
    pub(crate) completed_at_unix_ms: Option<u64>,
    pub(crate) latest_message: Option<String>,
    pub(crate) final_output: Option<String>,
    pub(crate) error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeSubagentSessionArchiveEntry {
    pub(crate) summary: BridgeSubagentSessionSummary,
    #[serde(default)]
    pub(crate) llm_history: Vec<ArchivedLlmMessage>,
    #[serde(default)]
    pub(crate) external_senders: std::collections::HashMap<String, crate::view::SenderThread>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeChatMessage {
    pub(crate) role: String,
    pub(crate) content: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeAssistantAuxEntry {
    pub(crate) message_index: usize,
    pub(crate) thinking: Option<String>,
    pub(crate) compaction: Option<String>,
}

/// Target the user can remember when approving a tool call (wire field
/// `rememberTarget`); tagged union mirroring the daemon's `PermissionMemoryTarget`.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind")]
pub(crate) enum BridgePermissionMemoryTarget {
    #[serde(rename = "shell")]
    Shell { command: String },
    #[serde(rename = "read_file")]
    ReadFile { path: String },
}

/// Structured approval description produced by the tool executor; the TUI builds
/// its own (localized) display strings from it. Tagged union mirroring the daemon's
/// `ToolApprovalRequest`.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind")]
pub(crate) enum BridgeToolApprovalRequest {
    #[serde(rename = "shell")]
    Shell {
        command: String,
        #[serde(default)]
        reason: Option<String>,
        terminal: String,
    },
    #[serde(rename = "web_fetch")]
    WebFetch { url: String },
    #[serde(rename = "read_path")]
    ReadPath {
        operation: String,
        path: String,
        #[serde(
            rename = "workspaceExternal",
            default,
            skip_serializing_if = "Option::is_none"
        )]
        workspace_external: Option<bool>,
    },
    #[serde(rename = "create_file")]
    CreateFile {
        path: String,
        #[serde(rename = "contentChars")]
        content_chars: u64,
    },
    #[serde(rename = "edit_file")]
    EditFile {
        path: String,
        #[serde(rename = "oldChars")]
        old_chars: u64,
        #[serde(rename = "newChars")]
        new_chars: u64,
    },
    #[serde(rename = "delete_file")]
    DeleteFile { path: String },
    #[serde(rename = "apply_patch")]
    ApplyPatch {
        operation: String,
        path: String,
        #[serde(rename = "diffLines", default)]
        diff_lines: Option<u64>,
    },
    /// Approval for a `spirit/access` MCP tool call with server-provided localized copy.
    #[serde(rename = "mcp_access")]
    McpAccess {
        #[serde(
            rename = "primaryText",
            default,
            skip_serializing_if = "Option::is_none"
        )]
        primary_text: Option<String>,
        server: String,
        title: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        body: Option<String>,
        #[serde(
            rename = "requestedApprovalLevel",
            default,
            skip_serializing_if = "Option::is_none"
        )]
        requested_approval_level: Option<String>,
        #[serde(
            rename = "serverTitle",
            default,
            skip_serializing_if = "Option::is_none"
        )]
        server_title: Option<String>,
    },
    #[serde(rename = "lazy_tool_call")]
    LazyToolCall {
        provider: String,
        server: String,
        tool: String,
        #[serde(default)]
        arguments: Option<Value>,
        /// MCP `serverInfo.title`, when the server advertises one.
        #[serde(
            rename = "serverTitle",
            default,
            skip_serializing_if = "Option::is_none"
        )]
        server_title: Option<String>,
        /// MCP tool `title` (else `annotations.title`), when advertised.
        #[serde(rename = "toolTitle", default, skip_serializing_if = "Option::is_none")]
        tool_title: Option<String>,
    },
    #[serde(other)]
    Unknown,
}

/// A hook can carry the same approval preview as a direct tool request.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind")]
pub(crate) enum BridgeToolApprovalPrompt {
    #[serde(rename = "tool")]
    Tool { request: BridgeToolApprovalRequest },
    #[serde(rename = "hook")]
    Hook {
        #[serde(default)]
        message: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request: Option<BridgeToolApprovalRequest>,
    },
    #[serde(other)]
    Unknown,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgePendingApproval {
    pub(crate) request_id: Option<String>,
    pub(crate) prompt: BridgeToolApprovalPrompt,
    pub(crate) request: Value,
    pub(crate) remember_target: Option<BridgePermissionMemoryTarget>,
    pub(crate) tool_call_id: Option<String>,
    pub(crate) tool_name: String,
    pub(crate) subagent_session_id: Option<String>,
    pub(crate) subagent_title: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgePendingQuestions {
    pub(crate) request_id: Option<String>,
    pub(crate) request: Value,
    pub(crate) tool_call_id: String,
    pub(crate) tool_name: String,
    pub(crate) questions: AskQuestionsRequest,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeWorkspaceFileReferenceQuery {
    pub(crate) start: usize,
    pub(crate) end: usize,
    pub(crate) raw: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeWorkspaceFileReferenceSuggestions {
    pub(crate) query: BridgeWorkspaceFileReferenceQuery,
    pub(crate) suggestions: Vec<String>,
    #[serde(default)]
    pub(crate) index_ready: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct BridgeToolArtifact {
    pub(crate) kind: crate::view::ToolArtifactKind,
    pub(crate) path: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeToolExecution {
    #[serde(default)]
    pub(crate) artifacts: Vec<BridgeToolArtifact>,
    #[serde(default)]
    pub(crate) host_ui: Option<Value>,
    pub(crate) tool_call_id: String,
    pub(crate) tool_name: String,
    pub(crate) request: Value,
    pub(crate) output: String,
    pub(crate) failed: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind")]
pub(crate) enum BridgeManualToolCommandStartResult {
    #[serde(rename = "completed")]
    Completed {
        request: Value,
        #[serde(alias = "toolName")]
        tool_name: String,
        output: String,
        failed: bool,
        #[serde(alias = "backgroundExecution")]
        background_execution: bool,
    },
    #[serde(rename = "started-background")]
    StartedBackground {
        request: Value,
        #[serde(alias = "toolName")]
        tool_name: String,
        #[serde(alias = "statusText")]
        status_text: Option<String>,
    },
    #[serde(rename = "started-user-turn")]
    StartedUserTurn {
        #[serde(alias = "userMessage")]
        user_message: String,
    },
    #[serde(rename = "requires-approval")]
    RequiresApproval {
        approval: Box<BridgePendingApproval>,
    },
    #[serde(rename = "denied")]
    Denied {
        request: Value,
        #[serde(alias = "toolName")]
        tool_name: String,
        message: String,
    },
    #[serde(rename = "failed")]
    Failed {
        error: String,
        request: Option<Value>,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeLlmTokenUsage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) context_window: Option<crate::view::ContextWindow>,
    pub(crate) input_tokens: u64,
    pub(crate) output_tokens: u64,
    pub(crate) total_tokens: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind")]
pub(crate) enum BridgeRuntimeEvent {
    #[serde(rename = "begin-assistant-response")]
    BeginAssistantResponse {
        #[serde(rename = "auxKind", skip_serializing_if = "Option::is_none")]
        aux_kind: Option<AssistantAuxKind>,
    },
    #[serde(rename = "update-pending-assistant-thinking")]
    UpdatePendingAssistantThinking { text: String },
    #[serde(rename = "assistant-thinking-segment-finalized")]
    AssistantThinkingSegmentFinalized { text: String },
    #[serde(rename = "background-compaction-completed")]
    BackgroundCompactionCompleted { text: String },
    #[serde(rename = "update-pending-assistant-compaction")]
    UpdatePendingAssistantCompaction {
        text: String,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        finalized: bool,
    },
    #[serde(rename = "assistant-chunk")]
    AssistantChunk { text: String },
    #[serde(rename = "replace-pending-assistant")]
    ReplacePendingAssistant { text: String },
    #[serde(rename = "assistant-response-completed")]
    AssistantResponseCompleted,
    #[serde(rename = "remove-pending-assistant")]
    RemovePendingAssistant,
    #[serde(rename = "approval-requested")]
    ApprovalRequested {
        approval: Box<BridgePendingApproval>,
    },
    #[serde(rename = "questions-requested")]
    QuestionsRequested { questions: BridgePendingQuestions },
    #[serde(rename = "tool-call-started")]
    ToolCallStarted {
        #[serde(alias = "toolCallId")]
        tool_call_id: String,
        #[serde(alias = "toolName")]
        tool_name: String,
        request: Value,
        #[serde(default, alias = "parentToolCallId")]
        parent_tool_call_id: Option<String>,
    },
    #[serde(rename = "streaming-tool-preview")]
    StreamingToolPreview {
        #[serde(alias = "toolCallId")]
        tool_call_id: String,
        #[serde(alias = "toolName")]
        tool_name: String,
        #[serde(alias = "argumentsJson")]
        arguments_json: String,
    },
    #[serde(rename = "approval-resolved")]
    ApprovalResolved {
        #[serde(alias = "toolCallId")]
        tool_call_id: String,
        #[serde(alias = "toolName")]
        tool_name: String,
        request: Value,
        #[serde(alias = "decisionKind")]
        decision_kind: String,
    },
    #[serde(rename = "history-compacted")]
    HistoryCompacted {
        #[serde(alias = "droppedMessages")]
        dropped_messages: usize,
        #[serde(alias = "summaryPreview")]
        summary_preview: Option<String>,
    },
    #[serde(rename = "background-tool-status")]
    BackgroundToolStatus {
        phase: String,
        #[serde(alias = "toolName")]
        tool_name: Option<String>,
        request: Option<Value>,
        #[serde(alias = "statusText")]
        status_text: Option<String>,
        failed: Option<bool>,
    },
    #[serde(rename = "background-task-changed")]
    BackgroundTaskChanged { task: Value },
    #[serde(rename = "background-task-output")]
    BackgroundTaskOutput { task: Value, chunk: String },
    #[serde(rename = "background-task-notification")]
    BackgroundTaskNotification {
        task: Value,
        content: String,
        restored: bool,
        #[serde(default)]
        output: Option<Value>,
        #[serde(default, rename = "outputError")]
        output_error: Option<String>,
    },
    #[serde(rename = "background-task-error")]
    BackgroundTaskError { error: String },
    #[serde(rename = "tool-execution-finished")]
    ToolExecutionFinished { execution: BridgeToolExecution },
    #[serde(rename = "tool-execution-ui-updated")]
    ToolExecutionUiUpdated {},
    /// Incremental shell stdout/stderr while `shell` runs.
    #[serde(rename = "tool-execution-output-chunk")]
    ToolExecutionOutputChunk {
        #[serde(alias = "toolCallId")]
        tool_call_id: String,
        #[serde(alias = "toolName")]
        tool_name: String,
        request: Value,
        chunk: String,
    },
    #[serde(rename = "context-usage-updated")]
    ContextUsageUpdated { usage: BridgeLlmTokenUsage },
    #[serde(rename = "providers-changed")]
    ProvidersChanged {
        reason: String,
        #[serde(default, alias = "instanceId")]
        instance_id: Option<String>,
    },
    #[serde(other)]
    Unknown,
}

#[cfg(test)]
mod tests {
    use super::BridgeToolApprovalRequest;
    use serde_json::Value;

    #[test]
    fn mcp_access_approval_fixtures_deserialize() {
        let raw = include_str!("../../../../packages/api/src/protocol-contract-fixtures.json");
        let root: Value = serde_json::from_str(raw).expect("parse protocol-contract-fixtures.json");
        let items: Vec<BridgeToolApprovalRequest> =
            serde_json::from_value(root["interaction"]["mcpAccessApprovalRequests"].clone())
                .expect("deserialize mcpAccessApprovalRequests");
        assert_eq!(items.len(), 2);
        match &items[0] {
            BridgeToolApprovalRequest::McpAccess {
                server,
                title,
                body,
                server_title,
                ..
            } => {
                assert_eq!(server, "browser");
                assert_eq!(title, "Allow Spirit to use https://example.invalid?");
                assert_eq!(body.as_deref(), None);
                assert_eq!(server_title.as_deref(), Some("Browser"));
            }
            other => panic!("expected McpAccess, got {other:?}"),
        }
        match &items[1] {
            BridgeToolApprovalRequest::McpAccess {
                server,
                title,
                body,
                server_title,
                ..
            } => {
                assert_eq!(server, "spirit");
                assert_eq!(
                    title,
                    "Allow Spirit to move this session to /workspace/sample-project?"
                );
                assert_eq!(body.as_deref(), Some("/workspace/sample-project"));
                assert_eq!(server_title.as_deref(), None);
            }
            other => panic!("expected McpAccess, got {other:?}"),
        }
    }
}
