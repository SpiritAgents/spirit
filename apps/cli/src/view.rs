use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::ask_questions::AskQuestionsRequest;
use crate::host_protocol::{
    ConnectFormFieldKind, ConnectFormFieldTarget, ProviderContributionSummary,
};
use crate::model_registry::AppConfig;
use crate::ports::SubagentSessionStatus;
use crate::session::PendingMcpResource;

/// Clickable inner edge of the conversation panel from the previous frame (matches the text area inside the Block), used for mouse hit testing.
#[derive(Clone, Copy, Debug, Default)]
pub struct ConversationPanelHit {
    pub x: u16,
    pub y: u16,
    pub w: u16,
    pub h: u16,
    pub scroll: usize,
    pub total_lines: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InputSuggestionKind {
    Slash,
    FileReference,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum MainInputMode {
    #[default]
    Agent,
    Plan,
    Ask,
    Debug,
}

impl MainInputMode {
    pub const ALL: [Self; 4] = [Self::Agent, Self::Plan, Self::Ask, Self::Debug];

    pub fn agent_mode(self) -> &'static str {
        match self {
            Self::Agent => "agent",
            Self::Plan => "plan",
            Self::Ask => "ask",
            Self::Debug => "debug",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "agent" => Some(Self::Agent),
            "plan" => Some(Self::Plan),
            "ask" => Some(Self::Ask),
            "debug" => Some(Self::Debug),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct InputSuggestion {
    pub label: String,
    pub replacement: String,
    pub summary: String,
    pub details: Vec<String>,
}

impl InputSuggestion {
    pub fn simple(value: impl Into<String>) -> Self {
        let value = value.into();
        Self {
            label: value.clone(),
            replacement: value,
            summary: String::new(),
            details: Vec::new(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AssistantAuxKind {
    Thinking,
    Compacting,
}

#[derive(Clone, Debug, Default)]
pub struct AssistantAuxData {
    pub thinking: Option<String>,
    pub compaction: Option<String>,
    pub finish_task_notice: Option<String>,
    pub turn_error: Option<bool>,
    pub turn_error_detail: Option<crate::rewind::TurnErrorDetailSnapshot>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingAssistantAux {
    pub kind: AssistantAuxKind,
    pub status_text: String,
    pub detail_text: Option<String>,
}

#[derive(Clone, Debug)]
pub struct McpPromptArgumentBinding {
    pub name: String,
    pub required: bool,
}

#[derive(Clone, Debug)]
pub struct WorkspaceCapabilityTrustHookView {
    pub event: String,
    pub command: String,
    pub resolved_path: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ModelAddFieldBinding {
    ProviderSelect,
    AddMode,
    ConnectField {
        key: String,
        kind: ConnectFormFieldKind,
        target: ConnectFormFieldTarget,
    },
    ManualModelName,
    ManualContextLength,
    AuthNotice,
}

#[derive(Clone, Debug)]
pub enum BottomFormKind {
    McpAdd,
    ModelAdd {
        catalog: Vec<ProviderContributionSummary>,
        provider_index: usize,
        values: HashMap<String, serde_json::Value>,
        add_mode_bulk: bool,
        manual_model_name: String,
        manual_context_length: String,
        bindings: Vec<ModelAddFieldBinding>,
    },
    ProviderAuth {
        session_id: String,
        provider_display_name: String,
    },
    AskQuestions {
        request_id: Option<String>,
        tool_call_id: String,
        tool_name: String,
        request: AskQuestionsRequest,
        submit_selected: bool,
        validation_message: Option<String>,
    },
    WorkspaceCapabilityTrust {
        request_id: String,
        hash_changed: bool,
        hooks: Vec<WorkspaceCapabilityTrustHookView>,
        /// 0 = allow once, 1 = deny, 2 = always trust
        selected_row: usize,
    },
    McpPrompt {
        server: String,
        prompt: String,
        arguments: Vec<McpPromptArgumentBinding>,
    },
    Rules,
    Skills,
    Extensions,
    HookAdd,
    RemotePair {
        pairing_id: String,
        awaiting_approval: bool,
    },
}

#[derive(Clone, Debug)]
pub struct BottomFormView {
    pub kind: BottomFormKind,
    pub title: String,
    pub fields: Vec<BottomFormFieldView>,
    pub selected_field: usize,
    pub scroll_offset: usize,
    pub footer_hint: String,
}

#[derive(Clone, Debug)]
pub struct BottomFormFieldView {
    pub label: String,
    pub help: String,
    pub editor: BottomFormFieldEditorView,
}

#[derive(Clone, Debug)]
pub struct AskQuestionsOptionView {
    pub id: String,
    pub label: String,
    pub summary: Option<String>,
    pub selected: bool,
}

#[derive(Clone, Debug)]
pub struct AskQuestionsInputFieldView {
    pub label: String,
    pub placeholder: String,
    pub value: String,
    pub cursor: usize,
}

#[derive(Clone, Debug)]
pub struct AskQuestionsQuestionView {
    pub id: String,
    pub allow_multiple: bool,
    pub options: Vec<AskQuestionsOptionView>,
    pub selected_row: usize,
    pub custom_input: AskQuestionsInputFieldView,
}

#[derive(Clone, Debug)]
pub enum BottomFormFieldEditorView {
    Section {
        text: String,
    },
    Text {
        value: String,
        placeholder: String,
        cursor: usize,
        /// When true, the TUI renders the value masked (e.g. API keys).
        mask: bool,
        /// When true, field is shown read-only and skipped in field navigation.
        disabled: bool,
    },
    Choice {
        options: Vec<String>,
        selected: usize,
    },
    Checkbox {
        id: String,
        checked: bool,
        disabled: bool,
        path: Option<String>,
    },
    AskQuestion {
        question: AskQuestionsQuestionView,
    },
}

/// Lifecycle phase of a tool card in the conversation (used for TUI coloring and labels).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ToolUiPhase {
    Preview,
    PendingApproval,
    Running,
    Succeeded,
    Failed,
}

/// Structured tool call display block; `content` still keeps a plain-text copy for archiving and export.
#[derive(Clone, Debug)]
pub struct ToolUiBlock {
    pub metadata: serde_json::Map<String, serde_json::Value>,
    pub tool_call_id: Option<String>,
    /// Outer `execute` tool call that issued this call from its Code Mode script.
    pub parent_tool_call_id: Option<String>,
    pub tool_name: String,
    /// Display label for declared provider tools (shown instead of raw `tool_name`).
    pub provider_tool_label: Option<String>,
    pub phase: ToolUiPhase,
    pub headline: String,
    pub detail_lines: Vec<String>,
    /// Local image paths associated with the tool result; used for stable collapsed display and later image rendering.
    pub image_paths: Vec<String>,
    /// Local or hosted video paths/URIs associated with the tool result.
    pub video_paths: Vec<String>,
    /// Optional: compact JSON of the arguments (multi-line), colored separately in the TUI.
    pub args_excerpt: Option<String>,
    /// Optional: output excerpt (already truncated).
    pub output_excerpt: Option<String>,
    /// Declared provider tool UI restriction: expanding details is forbidden.
    pub suppress_expand: Option<bool>,
}

#[derive(Clone, Debug)]
pub struct ThreadMessage {
    pub role: MessageRole,
    pub content: String,
    pub tool_block: Option<ToolUiBlock>,
}

impl ThreadMessage {
    pub fn new(role: MessageRole, content: impl Into<String>) -> Self {
        Self {
            role,
            content: content.into(),
            tool_block: None,
        }
    }

    pub fn with_tool_block(
        role: MessageRole,
        content: impl Into<String>,
        tool_block: ToolUiBlock,
    ) -> Self {
        Self {
            role,
            content: content.into(),
            tool_block: Some(tool_block),
        }
    }
}

#[derive(Clone, Debug)]
pub struct SubagentSessionSummaryView {
    pub session_id: String,
    pub title: String,
    pub status: SubagentSessionStatus,
    pub updated_at_unix_ms: u64,
    pub latest_message: Option<String>,
}

#[derive(Clone, Debug)]
pub struct SubagentSessionDetailView {
    pub summary: SubagentSessionSummaryView,
    pub messages: Vec<ThreadMessage>,
    pub pending_aux: Option<PendingAssistantAux>,
    pub final_output: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone, Debug)]
pub struct PendingSubagentApprovalView {
    pub session_id: String,
    pub session_title: String,
    pub tool_name: String,
    pub prompt: String,
}

#[derive(Clone, Debug)]
pub struct SubagentApprovalInputView {
    pub value: String,
    pub cursor: usize,
}

#[derive(Clone, Debug)]
pub struct RewindPickerView {
    pub selected_message_id: usize,
    pub selectable_message_ids: Vec<usize>,
}

#[derive(Clone, Debug)]
pub struct ForkPickerView {
    pub selected_message_id: usize,
    pub selectable_message_ids: Vec<usize>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MessageRole {
    User,
    Agent,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum CliUiHookSlot {
    MessageUser,
    MessageAssistant,
    MessageTool,
    AssistantThinking,
    InputFrame,
    BottomForm,
    BottomFormSection,
    SlashSuggestions,
    ApprovalPanel,
    QuestionsPanel,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CliUiHookVariant {
    Default,
    Accented,
    Muted,
    Warning,
    Success,
    Danger,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CliUiHookTokenRole {
    Default,
    Primary,
    Secondary,
    Muted,
    Accent,
    Success,
    Warning,
    Danger,
}

#[derive(Clone, Debug, Default)]
pub struct CliUiHookTokensView {
    pub foreground: Option<CliUiHookTokenRole>,
    pub border: Option<CliUiHookTokenRole>,
    pub accent: Option<CliUiHookTokenRole>,
}

#[derive(Clone, Debug)]
pub struct CliUiHookView {
    pub slot: CliUiHookSlot,
    pub variant: Option<CliUiHookVariant>,
    pub tokens: CliUiHookTokensView,
    pub prefix: Option<String>,
    pub suffix: Option<String>,
}

#[derive(Clone, Debug)]
pub struct TodoStripItemView {
    pub id: String,
    pub title: String,
    pub status: String,
}

#[derive(Clone, Debug)]
pub struct TodoStripView {
    pub items: Vec<TodoStripItemView>,
    pub expanded: bool,
    pub completed_count: usize,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ModelPickerItemView {
    pub provider_id: String,
    pub provider_label: String,
    pub name: String,
    pub display_title: String,
    pub instance_status: String,
    pub unavailable_reason: Option<String>,
    pub profile_source: String,
    pub delisted: bool,
    pub effort: Option<String>,
    pub supported_efforts: Vec<String>,
    pub thinking_enabled: Option<bool>,
    pub thinking_switchable: bool,
    pub thinking_default_on: bool,
    pub service_tier: Option<String>,
    pub supported_service_tiers: Vec<String>,
    pub mode: Option<String>,
    pub supported_modes: Vec<String>,
    pub knobs_error: Option<String>,
}

#[derive(Clone, Debug)]
pub struct TuiViewModel {
    pub input: String,
    pub input_cursor: usize,
    pub input_mode: MainInputMode,
    pub shell_mode_active: bool,
    pub pending_image_paths: Vec<String>,
    pub pending_mcp_resources: Vec<PendingMcpResource>,
    pub loop_enabled: bool,
    pub approval_level: String,
    pub history_truncated_before: usize,
    pub messages: Vec<ThreadMessage>,
    pub assistant_aux_by_message: HashMap<usize, AssistantAuxData>,
    pub config: AppConfig,
    pub show_aux_details: bool,
    pub input_suggestion_kind: Option<InputSuggestionKind>,
    pub input_suggestion_loading: bool,
    pub slash_suggestions: Vec<InputSuggestion>,
    pub selected_suggestion: usize,
    pub rewind_picker: Option<RewindPickerView>,
    pub fork_picker: Option<ForkPickerView>,
    pub model_picker_active: bool,
    pub model_picker_index: usize,
    pub model_picker_items: Vec<ModelPickerItemView>,
    pub language_picker_active: bool,
    pub language_picker_index: usize,
    pub approval_picker_active: bool,
    pub approval_picker_index: usize,
    pub tui_picker_active: bool,
    pub tui_picker_index: usize,
    pub mode_picker_active: bool,
    pub mode_picker_index: usize,
    pub thread_picker_active: bool,
    pub thread_picker_index: usize,
    pub thread_picker_sessions: Vec<crate::ports::ThreadSessionListItem>,
    pub subagent_picker_active: bool,
    pub subagent_picker_index: usize,
    pub subagent_sessions: Vec<SubagentSessionSummaryView>,
    pub subagent_view: Option<SubagentSessionDetailView>,
    pub subagent_history_offset_from_bottom: usize,
    pub pending_subagent_approval: Option<PendingSubagentApprovalView>,
    pub subagent_approval_input: Option<SubagentApprovalInputView>,
    pub image_picker_active: bool,
    pub image_picker_index: usize,
    pub image_picker_files: Vec<String>,
    pub marketplace_view: Option<MarketplaceViewModel>,
    pub bottom_form: Option<BottomFormView>,
    pub history_offset_from_bottom: usize,
    pub pending_response_active: bool,
    pub move_background_hint_visible: bool,
    pub pending_assistant_msg_index: Option<usize>,
    pub pending_aux: Option<PendingAssistantAux>,
    pub thinking_spinner_index: u8,
    pub persisted_standalone_pending_aux: Option<PendingAssistantAux>,
    pub persisted_standalone_pending_aux_anchor: Option<usize>,
    pub cli_ui_hooks: Vec<CliUiHookView>,
    pub todo_strip: Option<TodoStripView>,
    /// Conversation selection: global line number after wrapping + display column (consistent with WordWrapper).
    pub conversation_sel_anchor: Option<(usize, usize)>,
    pub conversation_sel_head: Option<(usize, usize)>,
    /// Inline TUI: completed lines go to the system scrollback; ratatui only draws the uncommitted live tail.
    pub inline_mode: bool,
    pub committed_history_lines: usize,
}

impl TuiViewModel {
    pub fn assistant_aux_for_message(&self, message_index: usize) -> Option<&AssistantAuxData> {
        self.assistant_aux_by_message.get(&message_index)
    }

    pub fn is_rewind_selectable_message(&self, message_id: usize) -> bool {
        self.rewind_picker
            .as_ref()
            .is_some_and(|rewind_picker| rewind_picker.selectable_message_ids.contains(&message_id))
    }

    pub fn is_rewind_selected_message(&self, message_id: usize) -> bool {
        self.rewind_picker
            .as_ref()
            .is_some_and(|rewind_picker| rewind_picker.selected_message_id == message_id)
    }

    pub fn is_fork_selectable_message(&self, message_id: usize) -> bool {
        self.fork_picker
            .as_ref()
            .is_some_and(|fork_picker| fork_picker.selectable_message_ids.contains(&message_id))
    }

    pub fn is_fork_selected_message(&self, message_id: usize) -> bool {
        self.fork_picker
            .as_ref()
            .is_some_and(|fork_picker| fork_picker.selected_message_id == message_id)
    }

    pub fn is_pending_assistant_message(&self, message_index: usize) -> bool {
        self.pending_response_active && self.pending_assistant_msg_index == Some(message_index)
    }

    pub fn pending_aux_state(&self) -> Option<&PendingAssistantAux> {
        self.pending_aux.as_ref()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MarketplaceFlowStep {
    CatalogPicker,
    DetailActions,
    UnverifiedConfirm,
}

#[derive(Clone, Debug)]
pub struct MarketplaceSourceTabView {
    pub id: String,
    pub label: String,
}

#[derive(Clone, Debug)]
pub struct MarketplaceCatalogItemView {
    /// Composite identity: `<sourceId>/<name>`.
    pub id: String,
    pub name: String,
    pub display_name: String,
    pub description: String,
    pub author: Option<String>,
    pub review_status: String,
    pub version: String,
    pub installed: bool,
    pub enabled: bool,
    pub installed_version: Option<String>,
    pub update_available: bool,
}

#[derive(Clone, Debug)]
pub struct MarketplaceDetailView {
    pub id: String,
    pub name: String,
    pub display_name: String,
    pub description: String,
    pub author: Option<String>,
    pub email: Option<String>,
    pub review_status: String,
    pub version: String,
    pub installed: bool,
    pub enabled: bool,
    pub update_available: bool,
    pub installed_version: Option<String>,
    pub supported_hosts: Vec<String>,
    pub requested_capabilities: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct SlashFlowItemView {
    pub label: String,
    pub summary: String,
    pub details: Vec<String>,
    pub disabled: bool,
    pub muted: bool,
}

#[derive(Clone, Debug)]
pub struct SlashFlowSearchView {
    pub value: String,
    pub placeholder: String,
}

#[derive(Clone, Debug)]
pub struct SlashFlowView {
    pub title: String,
    pub subtitle: Option<String>,
    pub search: Option<SlashFlowSearchView>,
    pub empty_text: String,
    pub selected_index: usize,
    pub items: Vec<SlashFlowItemView>,
    pub compact_items: bool,
    pub footer_hint: String,
}

#[derive(Clone, Debug)]
pub struct MarketplaceViewModel {
    pub step: MarketplaceFlowStep,
    pub query: String,
    pub error: Option<String>,
    pub sources: Vec<MarketplaceSourceTabView>,
    pub active_source_index: usize,
    pub catalog_items: Vec<MarketplaceCatalogItemView>,
    pub selected_item: Option<MarketplaceCatalogItemView>,
    pub detail: Option<MarketplaceDetailView>,
    pub slash: SlashFlowView,
}
