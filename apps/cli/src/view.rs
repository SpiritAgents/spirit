use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap};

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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContextWindow {
    pub used: u64,
    pub size: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ContextUsageView {
    pub context_window: Option<ContextWindow>,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub total_tokens: u64,
}

#[derive(Clone, Debug, Default)]
pub struct AssistantAuxData {
    pub thinking: Option<String>,
    pub compaction: Option<String>,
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

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ModelAddFieldBinding {
    ProviderSelect,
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
        manual_model_name: String,
        manual_context_length: String,
        bindings: Vec<ModelAddFieldBinding>,
    },
    ModelAddManual {
        instance_id: String,
    },
    ProviderAuth {
        session_id: String,
        install_request: Option<String>,
        url: Option<String>,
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
    pub error_message: Option<String>,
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
    pub allow_custom_text: bool,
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
        /// When true, field is shown read-only and skipped in field navigation.
        disabled: bool,
        /// When true, field value is masked on screen (e.g. API keys / tokens).
        secret: bool,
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ToolUiPhase {
    Preview,
    PendingApproval,
    Running,
    Succeeded,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCardHeadlineCopy {
    pub default: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub running: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub succeeded: Option<String>,
}

pub type LocalizedToolCardHeadlines = BTreeMap<String, ToolCardHeadlineCopy>;

pub fn resolve_tool_card_headline<'a>(
    headlines: &'a LocalizedToolCardHeadlines,
    locale: &str,
    phase: ToolUiPhase,
) -> Option<&'a str> {
    let pick_locale = || -> Option<&'a ToolCardHeadlineCopy> {
        if let Some(exact) = headlines.get(locale) {
            return Some(exact);
        }
        let lower = locale.to_ascii_lowercase();
        if let Some((_, copy)) = headlines
            .iter()
            .find(|(key, _)| key.to_ascii_lowercase() == lower)
        {
            return Some(copy);
        }
        let lang = lower.split('-').next().unwrap_or("");
        if !lang.is_empty()
            && let Some((_, copy)) = headlines.iter().find(|(key, _)| {
                let k = key.to_ascii_lowercase();
                k == lang || k.starts_with(&format!("{lang}-"))
            })
        {
            return Some(copy);
        }
        headlines
            .get("en-US")
            .or_else(|| headlines.get("en"))
            .or_else(|| headlines.values().next())
    };
    let copy = pick_locale()?;
    match phase {
        ToolUiPhase::Preview | ToolUiPhase::Running => {
            copy.running.as_deref().or(Some(copy.default.as_str()))
        }
        ToolUiPhase::Succeeded => copy.succeeded.as_deref().or(Some(copy.default.as_str())),
        ToolUiPhase::PendingApproval | ToolUiPhase::Failed => Some(copy.default.as_str()),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolArtifactKind {
    Image,
    Video,
}

/// Structured tool call display block; `content` still keeps a plain-text copy for archiving and export.
#[derive(Clone, Debug)]
pub struct ToolUiBlock {
    pub metadata: serde_json::Map<String, serde_json::Value>,
    pub tool_call_id: Option<String>,
    /// Outer `execute` tool call that issued this call from its Code Mode script.
    pub parent_tool_call_id: Option<String>,
    pub tool_name: String,
    /// Localized phase-aware headlines declared by a provider built-in tool or MCP `spirit/toolCard`.
    pub tool_card_headlines: Option<LocalizedToolCardHeadlines>,
    pub artifact: Option<ToolArtifactKind>,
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

#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SenderThread {
    pub thread_id: String,
    /// Unset while the thread has no title.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

/// Origin of a user-role message that another thread sent, as resolved by the daemon.
#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum MessageSender {
    /// Sent on behalf of a different user thread.
    Thread(SenderThread),
    /// Traffic between a user thread and its own subagents. Kept in the data but not shown.
    Internal,
}

#[derive(Clone, Debug)]
pub struct ThreadMessage {
    pub role: MessageRole,
    pub content: String,
    pub sender: Option<MessageSender>,
    pub tool_block: Option<ToolUiBlock>,
}

impl ThreadMessage {
    pub fn new(role: MessageRole, content: impl Into<String>) -> Self {
        Self {
            role,
            content: content.into(),
            sender: None,
            tool_block: None,
        }
    }

    pub fn from_sender(content: impl Into<String>, sender: Option<MessageSender>) -> Self {
        Self {
            sender,
            ..Self::new(MessageRole::User, content)
        }
    }

    pub fn is_internal(&self) -> bool {
        self.sender == Some(MessageSender::Internal)
    }

    pub fn with_tool_block(
        role: MessageRole,
        content: impl Into<String>,
        tool_block: ToolUiBlock,
    ) -> Self {
        Self {
            role,
            content: content.into(),
            sender: None,
            tool_block: Some(tool_block),
        }
    }
}

#[derive(Clone, Debug)]
pub struct SubagentSessionSummaryView {
    pub session_id: String,
    pub title: String,
    pub status: SubagentSessionStatus,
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
pub struct RewindPickerView<'a> {
    pub selected_message_id: usize,
    pub selectable_message_ids: Cow<'a, [usize]>,
}

#[derive(Clone, Debug)]
pub struct ForkPickerView<'a> {
    pub selected_message_id: usize,
    pub selectable_message_ids: Cow<'a, [usize]>,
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
pub struct TodoStripView<'a> {
    pub items: Cow<'a, [crate::rewind::HostTodoRecord]>,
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
pub struct TuiViewModel<'a> {
    pub input: Cow<'a, str>,
    pub input_cursor: usize,
    pub composer_prediction_hint: Option<String>,
    pub shell_mode_active: bool,
    pub pending_image_paths: Cow<'a, [String]>,
    pub pending_mcp_resources: Cow<'a, [PendingMcpResource]>,
    pub approval_level: crate::ports::ApprovalLevel,
    pub history_truncated_before: usize,
    pub messages: Cow<'a, [ThreadMessage]>,
    pub assistant_aux_by_message: Cow<'a, HashMap<usize, AssistantAuxData>>,
    pub config: Cow<'a, AppConfig>,
    pub workspace_root: Option<&'a std::path::Path>,
    pub model_effort: Option<&'a str>,
    pub show_aux_details: bool,
    pub input_suggestion_kind: Option<InputSuggestionKind>,
    pub input_suggestion_loading: bool,
    pub slash_suggestions: Cow<'a, [InputSuggestion]>,
    pub selected_suggestion: usize,
    pub rewind_picker: Option<RewindPickerView<'a>>,
    pub fork_picker: Option<ForkPickerView<'a>>,
    pub model_picker_active: bool,
    pub model_picker_index: usize,
    pub model_picker_items: Cow<'a, [ModelPickerItemView]>,
    pub language_picker_active: bool,
    pub language_picker_index: usize,
    pub approval_picker_active: bool,
    pub approval_picker_index: usize,
    pub tui_picker_active: bool,
    pub tui_picker_index: usize,
    pub thread_picker_active: bool,
    pub thread_picker_index: usize,
    pub thread_picker_sessions: Cow<'a, [crate::ports::ThreadSessionListItem]>,
    pub subagent_picker_active: bool,
    pub subagent_picker_index: usize,
    pub subagent_sessions: Vec<SubagentSessionSummaryView>,
    pub subagent_view: Option<Cow<'a, SubagentSessionDetailView>>,
    pub subagent_history_offset_from_bottom: usize,
    pub pending_subagent_approval: Option<PendingSubagentApprovalView>,
    pub subagent_approval_input: Option<SubagentApprovalInputView>,
    pub image_picker_active: bool,
    pub image_picker_index: usize,
    pub image_picker_files: Cow<'a, [String]>,
    pub marketplace_view: Option<MarketplaceViewModel<'a>>,
    pub bottom_form: Option<Cow<'a, BottomFormView>>,
    pub history_offset_from_bottom: usize,
    pub pending_response_active: bool,
    pub move_background_hint_visible: bool,
    pub pending_assistant_msg_index: Option<usize>,
    pub pending_aux: Option<PendingAssistantAux>,
    pub thinking_spinner_index: u8,
    pub persisted_standalone_pending_aux: Option<Cow<'a, PendingAssistantAux>>,
    pub persisted_standalone_pending_aux_anchor: Option<usize>,
    pub cli_ui_hooks: Cow<'a, [CliUiHookView]>,
    pub todo_strip: Option<TodoStripView<'a>>,
    /// Conversation selection: global line number after wrapping + display column (consistent with WordWrapper).
    pub conversation_sel_anchor: Option<(usize, usize)>,
    pub conversation_sel_head: Option<(usize, usize)>,
    /// Inline TUI: completed lines go to the system scrollback; ratatui only draws the uncommitted live tail.
    pub inline_mode: bool,
    pub committed_history_messages: usize,
    pub committed_trailing_standalone_aux: bool,
    pub context_usage: Option<ContextUsageView>,
    pub daemon_reconnecting: bool,
    pub direction: crate::locale::TextDirection,
}

impl<'a> TuiViewModel<'a> {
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
}

#[derive(Clone, Debug)]
pub struct MarketplaceSourceTabView<'a> {
    pub label: Cow<'a, str>,
}

#[derive(Clone, Debug)]
pub struct MarketplaceDetailView<'a> {
    pub display_name: Cow<'a, str>,
    pub description: Cow<'a, str>,
    pub author: Option<Cow<'a, str>>,
    pub email: Option<Cow<'a, str>>,
    pub version: Cow<'a, str>,
    pub installed_version: Option<Cow<'a, str>>,
    pub supported_hosts: Cow<'a, [String]>,
    pub requested_capabilities: Cow<'a, [String]>,
}

#[derive(Clone, Debug)]
pub struct SlashFlowItemView<'a> {
    pub label: Cow<'a, str>,
    pub summary: Cow<'a, str>,
    pub details: Cow<'a, [String]>,
    pub disabled: bool,
    pub muted: bool,
}

#[derive(Clone, Debug)]
pub struct SlashFlowSearchView<'a> {
    pub value: Cow<'a, str>,
    pub placeholder: Cow<'a, str>,
}

#[derive(Clone, Debug)]
pub struct SlashFlowView<'a> {
    pub search: Option<SlashFlowSearchView<'a>>,
    pub empty_text: Cow<'a, str>,
    pub selected_index: usize,
    pub items: Vec<SlashFlowItemView<'a>>,
    pub compact_items: bool,
}

#[derive(Clone, Debug)]
pub struct MarketplaceViewModel<'a> {
    pub step: MarketplaceFlowStep,
    pub error: Option<Cow<'a, str>>,
    pub sources: Vec<MarketplaceSourceTabView<'a>>,
    pub active_source_index: usize,
    pub detail: Option<MarketplaceDetailView<'a>>,
    pub slash: SlashFlowView<'a>,
}
