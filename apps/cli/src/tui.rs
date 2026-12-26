use anyhow::{Context, Result, anyhow};
use rust_i18n::t;
use std::{
    collections::{BTreeMap, HashMap},
    env, fs,
    path::Path,
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use crate::{
    adapters::{DaemonConfigStore, DefaultAppPaths},
    ask_questions::AskQuestionsResult,
    host_protocol::{
        CliExtensionCliUiHookEntry, CliExtensionEntry, CliExtensionSkillSlashEntry,
        CliMarketplaceCatalogEntry, CliMarketplaceSource,
    },
    host_runtime::{
        RuntimeEvent, ToolMessageIndex, ToolUiRequest, build_tool_result_block,
        format_tool_ui_message,
    },
    locale, logging,
    mcp_types::{ManagedMcpServer, McpDiscoveredPrompt},
    move_background::MoveBackgroundHintState,
    ports::{
        AppPaths, ApprovalLevel, ConfigStore, OpenSessionOutcome, SessionLookup,
        SubagentSessionArchiveEntry, SubagentSessionSummary, TuiMode, WorkspaceBinding,
        find_session_by_id_or_title,
    },
    rewind::{self, ConversationMessageSnapshot, MessageIds, PersistedRow, TurnRewindTarget},
    rules::RuleEntry,
    runtime_handle::RuntimeHandle,
    shell::{
        ask_questions, bottom_form, file_reference, manual_shell, slash,
        workspace_trust as workspace_trust_form,
    },
    skills::{self, SkillEntry, SkillPreview, SkillRootKind, SkillScope, SkillSource},
    subagent_display::parse_pending_subagent_status_text,
    thread_timeline::{build_persisted_timeline, count_persisted_timeline_turns_from_view},
    ui::UiRuntimeState,
    view::{
        AssistantAuxData, BottomFormKind, CliUiHookSlot, CliUiHookTokenRole, CliUiHookTokensView,
        CliUiHookVariant, CliUiHookView, InputSuggestion, InputSuggestionKind,
        MarketplaceDetailView, MarketplaceFlowStep, MarketplaceSourceTabView, MarketplaceViewModel,
        MessageRole, MessageSender, PendingAssistantAux, PendingSubagentApprovalView, SenderThread,
        SlashFlowItemView, SlashFlowView, SubagentApprovalInputView, SubagentSessionDetailView,
        SubagentSessionSummaryView, ThreadMessage, TuiViewModel,
    },
};

pub mod clipboard;
mod commands;
mod conversation;
mod forms;
mod hooks_actions;
mod host_actions;
mod image_paths;
mod inline;
mod input;
mod marketplace;
mod mcp_actions;
mod overlay;
pub mod paste_replay;
mod pickers;
mod projection;
mod runtime_events;
mod subagent;
mod terminal_guard;
mod workspace_trust;

pub use inline::{
    INLINE_BOOTSTRAP_HEIGHT, InlineBackend, InlineRecreate, leave_inline_prompt,
    next_inline_viewport_height,
};
pub use input::ClipboardPasteResult;
pub use terminal_guard::TerminalGuard;

use conversation::ConversationUiState;
use forms::BottomFormUiState;
use input::InputState;
use overlay::ActiveOverlay;
use subagent::SubagentUiState;

const VIEW_MODEL_MESSAGE_LIMIT: usize = 180;

pub struct TuiShell {
    input: InputState,
    dismissed_predictions: HashMap<String, String>,
    messages: Vec<ThreadMessage>,
    /// Rewind ids of the stored conversation. Rows of `messages` reach them
    /// through `persisted_rows`, which leaves the session notices out.
    message_ids: MessageIds,
    /// Monotonic counter bumped on conversation/notice/restore mutations so cached
    /// rewind and fork picker targets never serve stale entries across same-length changes.
    conversation_revision: u64,
    assistant_aux_by_message: HashMap<usize, AssistantAuxData>,
    persisted_standalone_pending_aux: Option<PendingAssistantAux>,
    persisted_standalone_pending_aux_anchor: Option<usize>,
    show_aux_details: bool,
    pending_assistant_msg_index: Option<usize>,
    thinking_spinner_index: u8,
    last_spinner_tick: Instant,
    move_background_hint: MoveBackgroundHintState,
    tool_index: ToolMessageIndex,
    last_move_bg_hint_visible: bool,
    last_completed_assistant_msg_index: Option<usize>,
    mcp_status_sync: mcp_actions::McpStatusSyncState,
    workspace_trust_form_was_active: bool,
    was_reconnecting: bool,
    slash: slash::SlashState,
    session_display_name: Option<String>,
    session_title_source: Option<String>,
    overlay: ActiveOverlay,
    subagent: SubagentUiState,
    marketplace: marketplace::MarketplaceState,
    forms: BottomFormUiState,
    conversation: ConversationUiState,
    interrupt_escape_armed_at: Option<Instant>,
    last_turn_can_continue: bool,
    todo_strip_expanded: bool,
    todo_items: Vec<rewind::HostTodoRecord>,
    should_quit: bool,
    runtime: RuntimeHandle,
    app_paths: Arc<dyn AppPaths>,
    rule_entries: Vec<RuleEntry>,
    skill_entries: Vec<SkillEntry>,
    extension_skill_entries: Vec<SkillEntry>,
    extension_entries: Vec<CliExtensionEntry>,
    cli_ui_hooks: Vec<CliUiHookView>,
    ui_runtime_state: UiRuntimeState,
    /// Mirrors Desktop `workspaceBinding`; CLI defaults to project.
    workspace_binding: WorkspaceBinding,
    file_reference_index_loading: bool,
    /// Session lifecycle notices (load/fork confirmations); re-appended after a
    /// live desktop timeline resync rebuilds the conversation and never stored
    /// in the session timeline.
    session_notices: Vec<ThreadMessage>,
    inline_mode: bool,
    inline_scrollback: inline::InlineScrollback,
    pending_tui_mode: Option<TuiMode>,
    /// True when a `provider.changed` event arrived while a turn was busy;
    /// synced once idle so `session.replaceConfig` never aborts an active turn.
    pending_provider_config_sync: bool,
    context_usage: Option<crate::view::ContextUsageView>,
}

impl TuiShell {
    pub fn apply_cli_approval_level(&mut self, level: ApprovalLevel) -> Result<()> {
        crate::cli_bootstrap::apply_approval_level(&mut self.runtime, level)
    }

    pub fn new_with_mode(inline: bool) -> Result<Self> {
        Self::create(inline, None)
    }

    pub fn new_with_config(inline: bool, config: crate::model_registry::AppConfig) -> Result<Self> {
        Self::create(inline, Some(config))
    }

    #[cfg(test)]
    pub(crate) fn test_over_client(
        client: crate::daemon::client::DaemonClient,
        session_id: &str,
    ) -> Self {
        let runtime = RuntimeHandle::from_test_runtime(
            crate::daemon::runtime::DaemonRuntime::test_over_client(client, session_id),
        );
        let workspace_binding = runtime.session_workspace_binding();
        Self {
            input: InputState::new(),
            dismissed_predictions: HashMap::new(),
            messages: Vec::new(),
            message_ids: MessageIds::default(),
            conversation_revision: 0,
            assistant_aux_by_message: HashMap::new(),
            persisted_standalone_pending_aux: None,
            persisted_standalone_pending_aux_anchor: None,
            show_aux_details: true,
            pending_assistant_msg_index: None,
            thinking_spinner_index: 0,
            last_spinner_tick: Instant::now(),
            move_background_hint: MoveBackgroundHintState::default(),
            tool_index: ToolMessageIndex::default(),
            last_move_bg_hint_visible: false,
            last_completed_assistant_msg_index: None,
            mcp_status_sync: mcp_actions::McpStatusSyncState::default(),
            workspace_trust_form_was_active: false,
            was_reconnecting: false,
            slash: slash::SlashState::default(),
            session_display_name: None,
            session_title_source: None,
            overlay: ActiveOverlay::None,
            subagent: SubagentUiState::default(),
            marketplace: marketplace::MarketplaceState::default(),
            forms: BottomFormUiState::default(),
            conversation: ConversationUiState::default(),
            interrupt_escape_armed_at: None,
            last_turn_can_continue: false,
            todo_strip_expanded: false,
            todo_items: Vec::new(),
            should_quit: false,
            runtime,
            app_paths: Arc::new(DefaultAppPaths::new()),
            rule_entries: Vec::new(),
            skill_entries: Vec::new(),
            extension_skill_entries: Vec::new(),
            extension_entries: Vec::new(),
            cli_ui_hooks: Vec::new(),
            ui_runtime_state: UiRuntimeState::placeholder(),
            workspace_binding,
            file_reference_index_loading: false,
            session_notices: Vec::new(),
            inline_mode: false,
            inline_scrollback: inline::InlineScrollback::new(),
            pending_tui_mode: None,
            pending_provider_config_sync: false,
            context_usage: None,
        }
    }

    #[cfg(test)]
    pub(crate) fn set_test_prompt_slash_commands(
        &mut self,
        commands: Vec<slash::PromptSlashCommand>,
    ) {
        self.slash.prompt_commands = commands;
    }

    #[cfg(test)]
    pub(crate) fn set_test_skill_entries(&mut self, entries: Vec<SkillEntry>) {
        self.skill_entries = entries;
    }

    fn create(
        inline_mode: bool,
        initial_config: Option<crate::model_registry::AppConfig>,
    ) -> Result<Self> {
        clipboard::cleanup_stale_clipboard_images();
        let app_paths: Arc<dyn AppPaths> = Arc::new(DefaultAppPaths::new());
        let config = match initial_config {
            Some(config) => config,
            None => {
                let config_store = DaemonConfigStore;
                let config_path = app_paths.config_file();
                config_store.load().with_context(|| {
                    t!("tui.config.read_failed", path = config_path.display()).into_owned()
                })?
            }
        };
        locale::apply_ui_locale(&config);
        let workspace_root = app_paths.workspace_root();
        let mut runtime = RuntimeHandle::new(config.clone(), workspace_root.clone())
            .context("Failed to initialize TypeScript runtime bridge")?;
        let cli_metadata = match runtime.load_cli_host_metadata() {
            Ok(metadata) => metadata,
            Err(err) => {
                runtime.close_session();
                return Err(err.context("Failed to read shared host metadata"));
            }
        };
        let rule_entries = cli_metadata.rule_entries;
        let skill_entries = cli_metadata.skill_entries;
        let extension_skill_entries = cli_metadata
            .extension_skill_entries
            .into_iter()
            .map(skill_entry_from_extension_slash)
            .collect();
        let extension_entries = runtime.list_extensions().unwrap_or_else(|err| {
            logging::log_event(&format!("[extensions] failed to initialize list: {err:#}"));
            Vec::new()
        });
        let cli_ui_hooks = compile_cli_ui_hooks(&extension_entries);
        let initial_mcp_status = runtime.mcp_status_snapshot();
        let workspace_binding = runtime.session_workspace_binding();
        let now = Instant::now();
        let mcp_status_sync = match &initial_mcp_status {
            Ok(snapshot) => mcp_actions::McpStatusSyncState::from_initial_snapshot(snapshot, now),
            Err(_) => {
                let mut sync = mcp_actions::McpStatusSyncState::default();
                sync.request_sync(now);
                sync
            }
        };

        let mut shell = Self {
            input: InputState::new(),
            dismissed_predictions: HashMap::new(),
            messages: Vec::new(),
            message_ids: MessageIds::default(),
            conversation_revision: 0,
            assistant_aux_by_message: HashMap::new(),
            persisted_standalone_pending_aux: None,
            persisted_standalone_pending_aux_anchor: None,
            show_aux_details: true,
            pending_assistant_msg_index: None,
            thinking_spinner_index: 0,
            last_spinner_tick: now,
            move_background_hint: MoveBackgroundHintState::default(),
            tool_index: ToolMessageIndex::default(),
            last_move_bg_hint_visible: false,
            last_completed_assistant_msg_index: None,
            mcp_status_sync,
            workspace_trust_form_was_active: false,
            was_reconnecting: false,
            slash: slash::SlashState::default(),
            session_display_name: None,
            session_title_source: None,
            overlay: ActiveOverlay::None,
            subagent: SubagentUiState::default(),
            marketplace: marketplace::MarketplaceState::default(),
            forms: BottomFormUiState::default(),
            conversation: ConversationUiState::default(),
            interrupt_escape_armed_at: None,
            last_turn_can_continue: false,
            todo_strip_expanded: false,
            todo_items: Vec::new(),
            should_quit: false,
            runtime,
            app_paths,
            rule_entries,
            skill_entries,
            extension_skill_entries,
            extension_entries,
            cli_ui_hooks,
            // The inline TUI draws on the main screen and must not probe image protocols (that would emit kitty/sixel queries to stdout).
            ui_runtime_state: if inline_mode {
                UiRuntimeState::default()
            } else {
                UiRuntimeState::from_terminal_query()
            },
            workspace_binding,
            file_reference_index_loading: false,
            session_notices: Vec::new(),
            inline_mode,
            inline_scrollback: inline::InlineScrollback::new(),
            pending_tui_mode: None,
            pending_provider_config_sync: false,
            context_usage: None,
        };

        if shell.workspace_binding != WorkspaceBinding::None
            && let Err(err) = shell.runtime.prime_workspace_file_reference_index()
        {
            logging::log_event(&format!(
                "[file-reference] failed to warm up index: {err:#}"
            ));
        }

        if let Ok(snapshot) = initial_mcp_status {
            shell.refresh_prompt_slash_commands(&snapshot);
        } else {
            shell.refresh_prompt_slash_commands(&crate::ports::McpStatusSnapshot::default());
        }
        Ok(shell)
    }

    pub fn ui_runtime_state_mut(&mut self) -> &mut UiRuntimeState {
        &mut self.ui_runtime_state
    }

    pub fn extension_entries(&self) -> &[CliExtensionEntry] {
        &self.extension_entries
    }

    pub(crate) fn enabled_skill_entries(&self) -> impl Iterator<Item = &SkillEntry> {
        self.skill_entries
            .iter()
            .filter(|entry| entry.enabled)
            .chain(self.extension_skill_entries.iter())
    }

    pub(crate) fn find_enabled_skill_entry(&self, name: &str) -> Option<&SkillEntry> {
        self.enabled_skill_entries()
            .find(|entry| entry.source.name == name)
    }

    pub fn refresh_rules_from_disk(&mut self) -> Result<()> {
        self.runtime
            .reload_host_metadata()
            .context("Failed to refresh shared rule runtime metadata")?;
        let metadata = self
            .runtime
            .load_cli_host_metadata()
            .context("Failed to read shared rule metadata")?;
        self.rule_entries = metadata.rule_entries;
        self.skill_entries = metadata.skill_entries;
        self.extension_skill_entries = metadata
            .extension_skill_entries
            .into_iter()
            .map(skill_entry_from_extension_slash)
            .collect();
        Ok(())
    }

    pub fn refresh_skills_from_disk(&mut self) -> Result<()> {
        self.runtime
            .reload_host_metadata()
            .context("Failed to refresh shared skill runtime metadata")?;
        let metadata = self
            .runtime
            .load_cli_host_metadata()
            .context("Failed to read shared skill metadata")?;
        self.rule_entries = metadata.rule_entries;
        self.skill_entries = metadata.skill_entries;
        self.extension_skill_entries = metadata
            .extension_skill_entries
            .into_iter()
            .map(skill_entry_from_extension_slash)
            .collect();
        if self.current_slash_query().is_some() {
            self.refresh_suggestions();
        }
        self.mcp_status_sync.request_sync(Instant::now());
        Ok(())
    }

    pub fn refresh_extensions_from_disk(&mut self) -> Result<()> {
        self.extension_entries = self
            .runtime
            .list_extensions()
            .context("Failed to read extension list")?;
        self.cli_ui_hooks = compile_cli_ui_hooks(&self.extension_entries);
        if let Ok(metadata) = self.runtime.load_cli_host_metadata() {
            self.extension_skill_entries = metadata
                .extension_skill_entries
                .into_iter()
                .map(skill_entry_from_extension_slash)
                .collect();
        }
        if self.current_slash_query().is_some() {
            self.refresh_suggestions();
        }
        self.mcp_status_sync.request_sync(Instant::now());
        Ok(())
    }

    pub fn refresh_suggestions(&mut self) {
        if self.input.value.is_empty() {
            self.input.prediction_draft = false;
        }
        if self.is_suggestions_dismissed() {
            self.slash.suggestions.clear();
            self.slash.selected_suggestion = 0;
            self.file_reference_index_loading = false;
            return;
        }
        self.slash.dismissed_input = None;

        if self.input.shell_mode_active {
            self.slash.suggestions.clear();
            self.slash.selected_suggestion = 0;
            return;
        }

        if self.current_file_reference_query().is_some() {
            if self.workspace_binding == WorkspaceBinding::None {
                self.file_reference_index_loading = false;
                self.slash.suggestions.clear();
                self.slash.selected_suggestion = 0;
                return;
            }
            match self
                .runtime
                .list_workspace_file_reference_suggestions(&self.input.value, self.input.cursor)
            {
                Ok((suggestions, index_ready)) => {
                    self.file_reference_index_loading = !index_ready;
                    self.slash.suggestions = suggestions
                        .into_iter()
                        .map(InputSuggestion::simple)
                        .collect();
                }
                Err(err) => {
                    self.file_reference_index_loading = false;
                    logging::log_event(&format!(
                        "[file-reference] failed to query candidates: {err:#}"
                    ));
                    self.slash.suggestions.clear();
                }
            };

            if self.slash.selected_suggestion >= self.slash.suggestions.len() {
                self.slash.selected_suggestion = 0;
            }
            return;
        }

        self.file_reference_index_loading = false;

        let Some(query) = self.current_slash_query().map(ToString::to_string) else {
            self.slash.suggestions.clear();
            self.slash.selected_suggestion = 0;
            return;
        };

        self.slash.suggestions = slash::compute_suggestions(self, &query);

        if self.slash.selected_suggestion >= self.slash.suggestions.len() {
            self.slash.selected_suggestion = 0;
        }
    }

    pub fn has_pending_runtime_activity(&self) -> bool {
        self.runtime.has_pending_activity()
    }

    pub fn needs_active_polling(&self) -> bool {
        self.runtime.is_busy()
            || self.runtime.has_pending_manual_tool_command()
            || self.file_reference_index_loading
            || self.has_pending_provider_auth()
            || self.subagent.view.is_some()
            || self.interrupt_escape_armed_at.is_some()
            || self.pending_provider_config_sync
    }

    pub fn poll_runtime(&mut self) -> bool {
        let runtime_polled = self.runtime.poll();
        let mut changed = runtime_polled;
        if self.apply_runtime_events() || (runtime_polled && self.refresh_todo_items()) {
            changed = true;
        }
        if self.poll_pending_provider_auth() {
            changed = true;
        }
        if self.sync_workspace_capability_trust_prompt() {
            changed = true;
        }
        let now = Instant::now();
        let reconnecting = self.runtime.is_reconnecting();
        if self.was_reconnecting && !reconnecting {
            self.mcp_status_sync.request_sync(now);
        }
        self.was_reconnecting = reconnecting;
        let trust_form_active = matches!(
            self.forms.active.as_ref().map(|form| &form.kind),
            Some(BottomFormKind::WorkspaceCapabilityTrust { .. })
        );
        if self.workspace_trust_form_was_active && !trust_form_active {
            self.mcp_status_sync.request_sync(now);
        }
        self.workspace_trust_form_was_active = trust_form_active;
        if !reconnecting && self.maybe_poll_mcp_status(now) {
            changed = true;
        }
        if self.sync_remote_control_confirmation() {
            changed = true;
        }
        if self.subagent.view.is_some()
            && (changed || self.runtime.is_busy())
            && self.refresh_active_subagent_view()
        {
            changed = true;
        }
        if self.file_reference_index_loading && self.current_file_reference_query().is_some() {
            self.refresh_suggestions();
            changed = true;
        }
        if !self.can_interrupt_current_turn() && self.interrupt_escape_armed_at.is_some() {
            self.clear_interrupt_escape_arm();
            changed = true;
        }
        self.runtime
            .set_composer_prediction_interest(self.can_show_composer_prediction());
        changed
    }

    pub fn handle_stream_stall_timeout(&mut self) -> bool {
        if !self.runtime.is_busy() && !self.runtime.has_pending_activity() {
            return false;
        }
        let mut changed = self.runtime.handle_stream_stall_timeout();
        if self.apply_runtime_events() {
            changed = true;
        }
        if self.sync_workspace_capability_trust_prompt() {
            changed = true;
        }
        if !self.can_interrupt_current_turn() && self.interrupt_escape_armed_at.is_some() {
            self.clear_interrupt_escape_arm();
            changed = true;
        }
        changed
    }

    pub(super) fn push_message(&mut self, message: ThreadMessage) {
        let idx = self.messages.len();
        self.tool_index.on_push(idx, &message);
        self.messages.push(message);
        self.bump_conversation_revision();
    }

    pub(super) fn pop_message(&mut self) -> Option<ThreadMessage> {
        let popped = self.messages.pop()?;
        let popped_idx = self.messages.len();
        self.tool_index.on_pop(popped_idx, &popped);
        self.bump_conversation_revision();
        Some(popped)
    }

    pub(super) fn remove_message(&mut self, idx: usize) -> ThreadMessage {
        let removed = self.messages.remove(idx);
        self.tool_index.on_remove(idx, &removed);
        self.bump_conversation_revision();
        removed
    }

    pub(super) fn clear_messages(&mut self) {
        self.messages.clear();
        self.tool_index.clear();
        self.bump_conversation_revision();
    }

    pub(super) fn replace_messages(&mut self, messages: Vec<ThreadMessage>) {
        self.messages = messages;
        self.tool_index.rebuild(&self.messages);
        self.bump_conversation_revision();
    }

    pub(super) fn upsert_tool_message(&mut self, message: ThreadMessage, insert: bool) {
        self.tool_index.upsert(&mut self.messages, message, insert);
        self.bump_conversation_revision();
    }

    fn reset_mcp_status_sync_from_runtime(&mut self) {
        let now = Instant::now();
        match self.runtime.mcp_status_snapshot() {
            Ok(snapshot) => {
                self.mcp_status_sync =
                    mcp_actions::McpStatusSyncState::from_initial_snapshot(&snapshot, now);
                self.refresh_prompt_slash_commands(&snapshot);
            }
            Err(_) => {
                let mut sync = mcp_actions::McpStatusSyncState::default();
                sync.request_sync(now);
                self.mcp_status_sync = sync;
                self.refresh_prompt_slash_commands(&crate::ports::McpStatusSnapshot::default());
            }
        }
    }

    pub fn tick(&mut self) -> bool {
        let now = Instant::now();
        let mut changed = false;
        if self.flush_pending_provider_config_sync() {
            changed = true;
        }
        let target_id = self
            .tool_index
            .moveable_execute_target(&self.messages)
            .map(|(_, id)| id);
        self.move_background_hint.sync_target(target_id, now);
        let hint_visible = self.move_background_hint.visible(now);
        if hint_visible != self.last_move_bg_hint_visible {
            self.last_move_bg_hint_visible = hint_visible;
            changed = true;
        }
        if self.runtime.is_busy() {
            if now.duration_since(self.last_spinner_tick) >= Duration::from_millis(100) {
                self.last_spinner_tick = now;
                self.thinking_spinner_index = (self.thinking_spinner_index + 1) % 4;
                changed = true;
            }
        } else if self.thinking_spinner_index != 0 {
            self.thinking_spinner_index = 0;
            changed = true;
        }
        changed
    }

    pub fn should_quit(&self) -> bool {
        self.should_quit
    }

    pub fn request_quit(&mut self) {
        self.should_quit = true;
    }

    /// Leaves the daemon session when the TUI exits, so a session that never
    /// received a turn does not stay behind in the session store.
    pub fn shutdown(&mut self) {
        self.cancel_pending_provider_auth();
        self.deny_pending_workspace_trust_on_shutdown();
        self.push_pending_timeline();
        self.runtime.close_session();
    }

    pub fn move_foreground_tool_to_background(&mut self) {
        let Some((_, tool_call_id)) = self.tool_index.moveable_execute_target(&self.messages)
        else {
            return;
        };
        let tool_call_id = tool_call_id.to_string();
        if let Err(err) = self.runtime.move_to_background(&tool_call_id) {
            self.push_session_notice(
                t!("tui.session.move_to_background_failed", err = err).into_owned(),
            );
        }
        self.apply_runtime_events();
    }

    pub(super) fn bump_conversation_revision(&mut self) {
        self.conversation_revision = self.conversation_revision.wrapping_add(1);
    }

    pub fn push_agent_message(&mut self, content: impl Into<String>) {
        self.messages.push(ThreadMessage {
            role: MessageRole::Agent,
            content: content.into(),
            sender: None,
            tool_block: None,
        });
        self.bump_conversation_revision();
    }

    pub(crate) fn start_new_session_for_slash(&mut self) {
        if self.runtime.is_busy() {
            self.runtime.abort();
            self.apply_runtime_events();
        }
        self.push_pending_timeline();
        let previous_root = self.runtime.session_workspace_root().to_path_buf();
        let previous_binding = self.workspace_binding;
        if let Err(err) = self.runtime.start_new_session() {
            self.push_agent_message(t!("tui.session.new_failed", err = err).into_owned());
            return;
        }
        self.resync_workspace_after_session_switch(&previous_root, previous_binding);
        self.reset_conversation_ui_for_new_session();
        self.apply_runtime_events();
    }

    fn resync_workspace_after_session_switch(
        &mut self,
        previous_root: &Path,
        previous_binding: WorkspaceBinding,
    ) {
        self.workspace_binding = self.runtime.session_workspace_binding();
        let current_root = self.runtime.session_workspace_root();
        if current_root != previous_root || self.workspace_binding != previous_binding {
            if let Ok(metadata) = self.runtime.load_cli_host_metadata() {
                self.rule_entries = metadata.rule_entries;
                self.skill_entries = metadata.skill_entries;
                self.extension_skill_entries = metadata
                    .extension_skill_entries
                    .into_iter()
                    .map(skill_entry_from_extension_slash)
                    .collect();
            }
            if self.workspace_binding != WorkspaceBinding::None {
                let _ = self.runtime.prime_workspace_file_reference_index();
            }
        }
    }

    fn reset_conversation_ui_for_new_session(&mut self) {
        self.reset_primary_picker_overlay();
        self.clear_messages();
        self.message_ids = MessageIds::default();
        self.bump_conversation_revision();
        self.assistant_aux_by_message.clear();
        self.clear_input_history();
        self.session_notices.clear();
        self.persisted_standalone_pending_aux = None;
        self.persisted_standalone_pending_aux_anchor = None;
        self.close_subagent_view();
        self.session_display_name = None;
        self.session_title_source = None;
        self.todo_items.clear();
        self.todo_strip_expanded = false;
        self.pending_assistant_msg_index = None;
        self.last_completed_assistant_msg_index = None;
        self.last_turn_can_continue = false;
        self.todo_items.clear();
        self.todo_strip_expanded = false;
        self.context_usage = None;
        if self.inline_mode {
            self.inline_scrollback.reset();
        }
        self.reset_mcp_status_sync_from_runtime();
        self.scroll_history_to_bottom();
    }

    pub(crate) fn compact_history_for_slash(&mut self) {
        self.runtime.compact_history();
        self.apply_runtime_events();
    }

    pub(crate) fn prompt_slash_commands(&self) -> &[slash::PromptSlashCommand] {
        &self.slash.prompt_commands
    }

    pub fn toggle_aux_details(&mut self) {
        self.show_aux_details = !self.show_aux_details;
    }

    pub(super) fn restore_rewind_aux_details(&mut self, previous_show_aux_details: Option<bool>) {
        if should_toggle_aux_details_on_exit_rewind_picker(
            self.show_aux_details,
            previous_show_aux_details,
        ) {
            self.toggle_aux_details();
        }
    }

    pub(super) fn close_active_overlay(&mut self) {
        let previous = self.overlay.close();
        self.restore_rewind_aux_details(previous);
    }

    pub(super) fn set_active_overlay(&mut self, next: ActiveOverlay) {
        let previous = self.overlay.replace(next);
        self.restore_rewind_aux_details(previous);
    }

    pub(super) fn enter_rewind_picker_mode(&mut self, initial_index: usize) {
        if self.overlay.is_rewind() {
            return;
        }
        self.close_active_overlay();
        let saved_show_aux_details = self.show_aux_details;
        if should_toggle_aux_details_on_enter_rewind_picker(self.show_aux_details) {
            self.toggle_aux_details();
        }
        self.overlay = ActiveOverlay::Rewind {
            index: initial_index,
            aux_details_before_picker: Some(saved_show_aux_details),
            cached_targets: None,
        };
    }

    pub(super) fn exit_rewind_picker_mode(&mut self) {
        if self.overlay.is_rewind() {
            self.close_active_overlay();
        }
    }

    pub(super) fn enter_fork_picker_mode(&mut self, initial_index: usize) {
        if self.overlay.is_fork() {
            return;
        }
        self.set_active_overlay(ActiveOverlay::Fork {
            index: initial_index,
            cached_targets: None,
        });
    }

    pub(super) fn exit_fork_picker_mode(&mut self) {
        if self.overlay.is_fork() {
            self.close_active_overlay();
        }
    }

    pub fn has_active_overlay(&self) -> bool {
        self.overlay.is_active()
    }

    pub fn is_model_picker_active(&self) -> bool {
        self.overlay.is_model()
    }

    pub fn is_model_list_overlay_active(&self) -> bool {
        self.overlay.is_model()
    }

    pub fn is_language_picker_active(&self) -> bool {
        self.overlay.is_language()
    }

    pub fn is_approval_picker_active(&self) -> bool {
        self.overlay.is_approval()
    }

    pub fn is_tui_picker_active(&self) -> bool {
        self.overlay.is_tui_mode()
    }

    pub fn is_thread_picker_active(&self) -> bool {
        self.overlay.is_thread()
    }

    pub fn is_image_picker_active(&self) -> bool {
        self.overlay.is_image()
    }

    pub fn is_marketplace_view_active(&self) -> bool {
        self.marketplace.open
    }

    fn handle_slash_command(&mut self, message: &str) {
        slash::handle_command(self, message);
    }

    fn switch_ui_locale(&mut self, locale_code: &str) {
        let normalized = locale::normalize_ui_locale(locale_code);
        let locale_name = locale::language_display_name(&normalized);
        match self.runtime.update_config_in_daemon(|config| {
            config.ui_locale = Some(normalized);
        }) {
            Ok(updated) => {
                locale::apply_ui_locale(&updated);
                self.apply_runtime_events();
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.language.switch_success", locale_name = locale_name)
                        .into_owned(),
                    sender: None,
                    tool_block: None,
                });
            }
            Err(err) => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!(
                        "tui.language.switch_saved_fail",
                        locale_name = locale_name,
                        err = err
                    )
                    .into_owned(),
                    sender: None,
                    tool_block: None,
                });
            }
        }
    }

    pub(super) fn flush_pending_provider_config_sync(&mut self) -> bool {
        if !self.pending_provider_config_sync || self.runtime.is_busy() {
            return false;
        }
        self.pending_provider_config_sync = false;
        if let Err(err) = self.runtime.sync_config_from_daemon() {
            logging::log_event(&format!(
                "[providers] config sync after provider.changed failed: {err:#}"
            ));
        }
        true
    }

    pub(super) fn sync_runtime_config_from_daemon(&mut self) {
        match self.runtime.sync_config_from_daemon() {
            Ok(_) => {
                self.pending_provider_config_sync = false;
                let _ = self.apply_runtime_events();
            }
            Err(err) => {
                logging::log_event(&format!("[config] reload from daemon failed: {err:#}"));
                self.push_agent_message(err.to_string());
            }
        }
    }

    fn reset_loaded_session_ui_state(&mut self) {
        self.close_active_overlay();
        self.close_subagent_view();
        self.assistant_aux_by_message.clear();
        self.persisted_standalone_pending_aux = None;
        self.persisted_standalone_pending_aux_anchor = None;
        self.pending_assistant_msg_index = None;
        self.last_completed_assistant_msg_index = None;
        self.last_turn_can_continue = false;
        self.todo_items.clear();
        self.todo_strip_expanded = false;
        self.context_usage = None;
        self.session_notices.clear();
        self.clear_input_history();
    }

    /// Shows the attached session: its stored timeline plus the presentation
    /// events that timeline does not reflect yet, or a projection of the model
    /// history when no client ever stored a timeline for it.
    fn populate_ui_from_conversation(&mut self) -> Result<()> {
        let live = self.runtime.fetch_conversation(None)?;
        self.reset_loaded_session_ui_state();
        self.restore_conversation_from_snapshots(&live.messages);
        Ok(())
    }

    /// Opens the session a `/session load` argument refers to: a session id,
    /// an unambiguous id prefix, or an exact title.
    fn load_session_by_reference(&mut self, reference: &str) {
        let sessions = match self.runtime.list_stored_sessions() {
            Ok(sessions) => sessions,
            Err(err) => {
                self.push_session_notice(
                    t!("tui.session_picker.read_failed", err = err).into_owned(),
                );
                return;
            }
        };
        match find_session_by_id_or_title(&sessions, reference) {
            SessionLookup::Found(session) => {
                let session_id = session.session_id.clone();
                self.load_stored_session(&session_id);
            }
            SessionLookup::Ambiguous(matches) => {
                let listing = matches
                    .iter()
                    .map(|session| format!("  {}  {}", session.session_id, session.display_name))
                    .collect::<Vec<_>>()
                    .join("\n");
                self.push_session_notice(
                    t!(
                        "tui.session.load_ambiguous",
                        reference = reference,
                        matches = listing
                    )
                    .into_owned(),
                );
            }
            // The picker list only holds user-facing sessions; a full id may
            // still name a stored session of another kind.
            SessionLookup::NotFound => self.load_stored_session(reference),
        }
    }

    fn load_stored_session(&mut self, session_id: &str) {
        self.push_pending_timeline();
        let document = match self.runtime.load_stored_session(session_id) {
            Ok(document) => document,
            Err(err) => {
                let message = if crate::daemon::domain_error_code(&err) == Some("session_not_found")
                {
                    t!("tui.session.not_found", reference = session_id).into_owned()
                } else {
                    t!("tui.session.load_failed", err = err).into_owned()
                };
                self.push_session_notice(message);
                return;
            }
        };
        let previous_root = self.runtime.session_workspace_root().to_path_buf();
        let previous_binding = self.workspace_binding;
        let outcome = match self
            .runtime
            .open_stored_session(&document.session, &document.rewindable_message_ids)
        {
            Ok(outcome) => outcome,
            Err(err) => {
                self.push_session_notice(t!("tui.session.load_failed", err = err).into_owned());
                return;
            }
        };
        self.resync_workspace_after_session_switch(&previous_root, previous_binding);
        if let Err(err) = self.populate_ui_from_conversation() {
            self.push_session_notice(t!("tui.session.load_failed", err = err).into_owned());
            return;
        }

        if self.messages.is_empty() {
            self.push_session_notice(t!("tui.session.loaded_empty").into_owned());
        } else {
            self.refresh_todo_items();
        }
        self.reset_mcp_status_sync_from_runtime();
        self.apply_runtime_events();
        self.session_display_name = Some(document.session.display_name.clone());
        self.session_title_source = document.session_title_source.clone();
        self.scroll_history_to_bottom();
        let name = document.session.display_name.as_str();
        self.push_session_notice(match outcome {
            OpenSessionOutcome::JoinedLive => {
                t!("tui.session.loaded_live", name = name).into_owned()
            }
            OpenSessionOutcome::Restored => t!("tui.session.loaded", name = name).into_owned(),
        });
        self.push_session_workspace_notice();
    }

    /// A stored session keeps running in the workspace it was created in.
    fn push_session_workspace_notice(&mut self) {
        let canonical = |path: &Path| fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let session_root = self.runtime.session_workspace_root().to_path_buf();
        if canonical(&session_root) != canonical(&self.app_paths.workspace_root()) {
            self.push_session_notice(
                t!(
                    "tui.session.loaded_other_workspace",
                    path = session_root.display()
                )
                .into_owned(),
            );
        }
    }

    fn apply_runtime_events(&mut self) -> bool {
        let mut changed = runtime_events::apply_runtime_events(self);
        if self.apply_pending_session_title() {
            changed = true;
        }
        if self.apply_pending_workspace_change() {
            changed = true;
        }
        if changed {
            self.refresh_todo_items();
        }
        self.push_timeline_if_due();
        if self.maybe_resync_live_desktop_timeline() {
            self.refresh_todo_items();
            changed = true;
        }
        changed
    }

    /// Stores this client's turns in the session timeline once a turn it
    /// drives has settled. The daemon persists the model history itself; the
    /// timeline is the part only a client can provide. Runs on every UI tick,
    /// so a push that failed is left to `push_pending_timeline`.
    fn push_timeline_if_due(&mut self) {
        if self.runtime.timeline_push_due() {
            self.push_timeline();
        }
    }

    /// Stores whatever the session timeline still lacks, including after a
    /// failed push. Called before this client leaves the session or exits.
    fn push_pending_timeline(&mut self) {
        if self.runtime.timeline_push_pending() {
            self.push_timeline();
        }
    }

    fn push_timeline(&mut self) {
        let timeline = build_persisted_timeline(
            &self.persisted_snapshots_for_message_count(self.messages.len()),
        );
        if let Err(err) = self.runtime.push_desktop_timeline(&timeline) {
            logging::log_event(&format!(
                "[tui-timeline] pushing the session timeline failed: {err:#}"
            ));
        }
    }

    fn apply_pending_session_title(&mut self) -> bool {
        let Some(update) = self.runtime.take_pending_session_title() else {
            return false;
        };
        if let Some((display_name, source)) =
            apply_session_title_update_if_allowed(self.session_title_source.as_deref(), &update)
        {
            self.session_display_name = Some(display_name);
            self.session_title_source = Some(source);
            return true;
        }
        false
    }

    fn apply_pending_workspace_change(&mut self) -> bool {
        let Some(change) = self.runtime.take_pending_workspace_change() else {
            return false;
        };
        self.workspace_binding = if change.workspace_binding == "none" {
            WorkspaceBinding::None
        } else {
            WorkspaceBinding::Project
        };
        if let Ok(metadata) = self.runtime.load_cli_host_metadata() {
            self.rule_entries = metadata.rule_entries;
            self.skill_entries = metadata.skill_entries;
            self.extension_skill_entries = metadata
                .extension_skill_entries
                .into_iter()
                .map(skill_entry_from_extension_slash)
                .collect();
        }
        if self.workspace_binding != WorkspaceBinding::None {
            let _ = self.runtime.prime_workspace_file_reference_index();
        }
        self.mcp_status_sync.request_sync(Instant::now());
        let display = if self.workspace_binding == WorkspaceBinding::None {
            t!("tui.session.no_workspace").into_owned()
        } else if let Some(branch) = change.git_branch.as_deref() {
            format!("{} ({branch})", change.workspace_root)
        } else {
            change.workspace_root
        };
        self.push_session_notice(t!("tui.session.moved_workspace", path = display).into_owned());
        true
    }

    fn push_session_notice(&mut self, content: String) {
        let notice = ThreadMessage {
            role: MessageRole::Agent,
            content,
            sender: None,
            tool_block: None,
        };
        self.messages.push(notice.clone());
        // Kept for as long as the notice can be on screen: forgetting one
        // would turn its row into a stored message and renumber the rows after it.
        self.session_notices.push(notice);
        self.bump_conversation_revision();
    }

    /// Defer timeline replacement until idle to preserve in-flight message indices and
    /// approval cards.
    fn maybe_resync_live_desktop_timeline(&mut self) -> bool {
        if !self.runtime.desktop_timeline_resync_pending() {
            return false;
        }
        if self.runtime.is_busy() {
            return false;
        }
        let local = self.persisted_rows();
        match self.runtime.fetch_conversation(Some(&local)) {
            Ok(update) => {
                self.runtime.clear_desktop_timeline_resync_pending();
                // Continue-after-abort is a daemon-side history operation; the
                // timeline rebuild must not clear the affordance.
                let can_continue = self.last_turn_can_continue;
                if update.retained == 0 {
                    self.restore_conversation_from_snapshots(&update.messages);
                } else {
                    self.restore_conversation_suffix(&local, update.retained, &update.messages);
                }
                self.last_turn_can_continue = can_continue;
                // Offsets are measured from the bottom. Zero follows the stream,
                // while a user reading earlier rows should stay scrolled up.
                logging::log_event("[tui-timeline] applied live desktop timeline resync");
                true
            }
            Err(err) => {
                self.runtime.clear_desktop_timeline_resync_pending();
                logging::log_event(&format!(
                    "[tui-timeline] live timeline resync failed: {err:#}"
                ));
                false
            }
        }
    }

    fn submit_runtime_user_turn(
        &mut self,
        user_turn: String,
        explicit_images: Option<Vec<String>>,
    ) -> Result<()> {
        self.flush_pending_provider_config_sync();
        let rewind = self.rewind_target_for_last_message();
        self.last_turn_can_continue = false;
        if self.messages.is_empty() {
            return Ok(());
        }
        let submit_result = self
            .runtime
            .submit_user_turn(user_turn, explicit_images, rewind);
        if submit_result.is_err() {
            self.pop_message();
        }
        self.apply_runtime_events();
        submit_result
    }

    /// Rewind target of the user message that was just appended: the daemon
    /// checkpoints the session as it is before that message's turn.
    fn rewind_target_for_last_message(&self) -> Option<TurnRewindTarget> {
        turn_rewind_target(
            &self.messages,
            &self.assistant_aux_by_message,
            &self.persisted_rows(),
            |projected_turns| self.runtime.stored_timeline_turns_before(projected_turns),
        )
    }

    /// The single mapping from rows of `messages` to the stored conversation.
    fn persisted_rows(&self) -> Vec<Option<PersistedRow>> {
        rewind::persisted_rows(&self.messages, &self.session_notices, &self.message_ids)
    }

    fn refresh_todo_items(&mut self) -> bool {
        let Ok(next_todos) = self.runtime.list_session_todos() else {
            return false;
        };
        let next_expanded = !next_todos.is_empty();
        let changed = !todo_records_equal(&self.todo_items, &next_todos)
            || self.todo_strip_expanded != next_expanded;
        self.todo_items = next_todos;
        // No expand/collapse keybinding in TUI — always show the full list when todos exist.
        self.todo_strip_expanded = next_expanded;
        changed
    }

    fn conversation_snapshots_for_message_count(
        &self,
        message_count: usize,
    ) -> Vec<ConversationMessageSnapshot> {
        rewind::conversation_snapshots(
            &self.messages[..message_count],
            &self.assistant_aux_by_message,
            self.pending_assistant_msg_index
                .filter(|index| *index < message_count),
        )
    }

    /// Snapshots as the session timeline stores them: with rewind message ids
    /// instead of positions, and without the notices only this client shows.
    fn persisted_snapshots_for_message_count(
        &self,
        message_count: usize,
    ) -> Vec<ConversationMessageSnapshot> {
        rewind::persisted_snapshots(
            self.conversation_snapshots_for_message_count(message_count),
            &self.persisted_rows(),
        )
    }

    fn restore_conversation_suffix(
        &mut self,
        rows: &[Option<PersistedRow>],
        retained: usize,
        snapshots: &[ConversationMessageSnapshot],
    ) {
        let anchor = rows[retained - 1].expect("a retained row has a stored message id");
        let mut notices = Vec::new();
        for (index, message) in self.messages.drain(retained..).enumerate() {
            let index = index + retained;
            self.tool_index.on_pop(index, &message);
            self.assistant_aux_by_message.remove(&index);
            if rows[index].is_none() {
                notices.push(message);
            }
        }
        let (messages, aux) = rewind::restore_conversation(snapshots);
        for message in messages {
            self.tool_index.on_push(self.messages.len(), &message);
            self.messages.push(message);
        }
        self.messages.extend(notices);
        self.assistant_aux_by_message.extend(
            aux.into_iter()
                .map(|(index, data)| (retained + index, data)),
        );
        self.message_ids.replace_suffix(anchor.index + 1, snapshots);
        self.bump_conversation_revision();
        self.finish_conversation_restore(retained, snapshots);
    }

    fn restore_conversation_from_snapshots(&mut self, snapshots: &[ConversationMessageSnapshot]) {
        let (messages, assistant_aux_by_message) = rewind::restore_conversation(snapshots);
        self.replace_messages(messages);
        self.message_ids = MessageIds::from_snapshots(snapshots);
        // Session notices (load/fork confirmations) survive rebuilds so a
        // live timeline resync does not silently erase them; only the latest
        // are shown again, and only those need to be remembered.
        const SESSION_NOTICES_SHOWN_AFTER_REBUILD: usize = 50;
        let outdated = self
            .session_notices
            .len()
            .saturating_sub(SESSION_NOTICES_SHOWN_AFTER_REBUILD);
        self.session_notices.drain(..outdated);
        let notices = self.session_notices.clone();
        self.messages.extend(notices);
        self.bump_conversation_revision();
        self.assistant_aux_by_message = assistant_aux_by_message;
        self.finish_conversation_restore(0, snapshots);
    }

    fn finish_conversation_restore(
        &mut self,
        retained: usize,
        snapshots: &[ConversationMessageSnapshot],
    ) {
        self.persisted_standalone_pending_aux = None;
        self.persisted_standalone_pending_aux_anchor = None;
        self.pending_assistant_msg_index = snapshots
            .len()
            .checked_sub(1)
            .filter(|&idx| {
                let row = &snapshots[idx];
                self.runtime.is_busy()
                    && row.pending
                    && row.tool.is_none()
                    && row.role == rewind::ConversationMessageRole::Assistant
            })
            .map(|idx| retained + idx);
        self.last_completed_assistant_msg_index = None;
        self.last_turn_can_continue = false;
        self.clear_input_history();
        self.close_active_overlay();
        self.close_subagent_view();
    }

    fn rewind_to_message(&mut self, message_id: usize) -> Result<()> {
        if self.runtime.is_busy() {
            return Err(anyhow!(t!("tui.busy.pending_reply").into_owned()));
        }

        // The picker addresses rows of the view by position; the daemon by
        // the id the message was checkpointed with.
        let row = message_id
            .checked_sub(1)
            .and_then(|view_index| self.persisted_rows().get(view_index).copied().flatten())
            .ok_or_else(|| anyhow!(t!("tui.session.rewind.checkpoint_missing").into_owned()))?;
        let outcome = self.runtime.rewind_message(row.id).map_err(|err| {
            if crate::daemon::domain_error_code(&err) == Some("rewind_checkpoint_missing") {
                anyhow!(t!("tui.session.rewind.checkpoint_missing").into_owned())
            } else {
                err
            }
        })?;
        self.apply_rewind_restore_outcome(outcome);
        Ok(())
    }

    fn rewind_message_and_submit(
        &mut self,
        message_id: usize,
        replacement_text: &str,
    ) -> Result<()> {
        let trimmed = replacement_text.trim();
        if trimmed.is_empty() {
            return Err(anyhow!(
                t!("tui.session.rewind.replacement_empty").into_owned()
            ));
        }
        self.rewind_to_message(message_id)?;

        self.messages.push(ThreadMessage {
            role: MessageRole::User,
            content: trimmed.to_string(),
            sender: None,
            tool_block: None,
        });
        self.bump_conversation_revision();
        self.input.push_history_entry(trimmed.to_string());
        self.submit_runtime_user_turn(trimmed.to_string(), None)
    }

    fn fork_to_message(&mut self, message_id: usize) -> Result<()> {
        if self.runtime.is_busy() {
            return Err(anyhow!(t!("tui.busy.pending_reply").into_owned()));
        }

        let rows = self.persisted_rows();
        let row = message_id
            .checked_sub(1)
            .and_then(|index| rows.get(index))
            .copied()
            .flatten()
            .ok_or_else(|| anyhow!(t!("tui.session.fork.invalid_anchor").into_owned()))?;
        // Only an explicitly earlier selection cuts the session at a stored row.
        // Client-only notices do not count as a later message.
        let anchor = rows[message_id..]
            .iter()
            .any(Option::is_some)
            .then_some(row);
        if self.runtime.timeline_push_pending() {
            let timeline = build_persisted_timeline(
                &self.persisted_snapshots_for_message_count(self.messages.len()),
            );
            self.runtime.push_desktop_timeline(&timeline)?;
        }
        let forked = self.runtime.fork_session(anchor)?;
        self.runtime.open_stored_session(&forked, &[])?;
        self.populate_ui_from_conversation()?;
        self.session_display_name = Some(forked.display_name.clone());
        self.session_title_source = Some("seed".to_string());
        self.scroll_history_to_bottom();
        self.push_session_notice(
            t!("tui.session.fork.created", name = forked.display_name).into_owned(),
        );
        Ok(())
    }

    fn apply_rewind_restore_outcome(&mut self, outcome: rewind::RewindRestoreOutcome) {
        if !outcome.warnings.is_empty() {
            logging::log_event(&format!(
                "[tui-rewind] restore warnings restored={} skipped={} warnings={}",
                outcome.restored,
                outcome.skipped,
                outcome
                    .warnings
                    .iter()
                    .map(|warning| format!(
                        "path={} action={:?} message={}",
                        warning.path, warning.action, warning.message
                    ))
                    .collect::<Vec<_>>()
                    .join(" | ")
            ));
        }
        self.restore_conversation_from_snapshots(&outcome.messages);
        self.todo_items = outcome.todos;
        self.todo_strip_expanded = !self.todo_items.is_empty();
        if conversation_user_message_count(&self.messages) == 0 {
            self.session_title_source = Some("seed".to_string());
        }
        self.scroll_history_to_bottom();
    }

    fn start_manual_shell_execution(&mut self, command: String) {
        self.runtime
            .execute_manual_tool_command(&manual_shell_tool_command(&command));
        self.apply_runtime_events();
    }
}

/// Rewind target for the turn of the user message in the last row of the
/// view. Its id and index are the ones the message has in the stored
/// conversation, and `timeline_turns` counts the stored turns before it. A
/// view that does not end in a stored user message has no such turn.
fn turn_rewind_target(
    messages: &[ThreadMessage],
    assistant_aux_by_message: &HashMap<usize, AssistantAuxData>,
    rows: &[Option<PersistedRow>],
    stored_turns_before: impl Fn(usize) -> usize,
) -> Option<TurnRewindTarget> {
    let view_index = messages.len().checked_sub(1)?;
    if messages[view_index].role != MessageRole::User {
        return None;
    }
    let row = rows.get(view_index).copied().flatten()?;
    let timeline_turns = stored_turns_before(count_persisted_timeline_turns_from_view(
        &messages[..view_index],
        assistant_aux_by_message,
        &rows[..view_index],
    ));
    Some(TurnRewindTarget {
        message_id: row.id,
        message_index: row.index,
        timeline_turns,
    })
}

/// User rows of the view the daemon holds a rewind checkpoint for, by view
/// position, with their place in the stored conversation.
fn rewindable_user_rows(
    messages: &[ThreadMessage],
    rows: &[Option<PersistedRow>],
    can_rewind: impl Fn(usize) -> bool,
) -> Vec<(usize, PersistedRow)> {
    messages
        .iter()
        .zip(rows)
        .enumerate()
        .filter_map(|(view_index, (message, row))| {
            let row = (*row)?;
            (message.role == MessageRole::User && !message.is_internal() && can_rewind(row.id))
                .then_some((view_index, row))
        })
        .collect()
}

fn apply_session_title_update_if_allowed(
    session_title_source: Option<&str>,
    update: &crate::runtime_sync::PendingSessionTitle,
) -> Option<(String, String)> {
    let trimmed = update.title.trim();
    if trimmed.is_empty() {
        return None;
    }
    let next_source = update.title_source.as_deref().unwrap_or("llm");
    if next_source != "manual" && session_title_source == Some("manual") {
        return None;
    }
    Some((trimmed.to_string(), next_source.to_string()))
}

fn conversation_user_message_count(messages: &[ThreadMessage]) -> usize {
    messages
        .iter()
        .filter(|message| message.role == MessageRole::User)
        .count()
}

fn manual_shell_tool_command(command: &str) -> String {
    format!("/tool shell {}", command)
}

fn is_standalone_subagent_status_aux(pending_aux: &PendingAssistantAux) -> bool {
    parse_pending_subagent_status_text(&pending_aux.status_text).is_some()
}

fn next_persisted_standalone_pending_aux(
    is_busy: bool,
    pending_assistant_msg_index: Option<usize>,
    live_pending_aux: Option<PendingAssistantAux>,
    persisted_standalone_pending_aux: Option<PendingAssistantAux>,
) -> Option<PendingAssistantAux> {
    let live_is_subagent_status = live_pending_aux
        .as_ref()
        .is_some_and(is_standalone_subagent_status_aux);
    let persisted_is_subagent_status = persisted_standalone_pending_aux
        .as_ref()
        .is_some_and(is_standalone_subagent_status_aux);

    if is_busy {
        if live_is_subagent_status {
            return live_pending_aux;
        }

        if pending_assistant_msg_index.is_none() {
            return live_pending_aux;
        }

        return if persisted_is_subagent_status {
            persisted_standalone_pending_aux
        } else {
            None
        };
    }

    if live_pending_aux.is_some() {
        return live_pending_aux;
    }

    persisted_standalone_pending_aux
}

fn next_persisted_standalone_pending_aux_anchor(
    anchor_source_msg_index: Option<usize>,
    live_pending_aux: Option<&PendingAssistantAux>,
    persisted_standalone_pending_aux: Option<&PendingAssistantAux>,
    persisted_standalone_pending_aux_anchor: Option<usize>,
) -> Option<usize> {
    if live_pending_aux.is_some_and(is_standalone_subagent_status_aux) {
        return anchor_source_msg_index.or(persisted_standalone_pending_aux_anchor);
    }

    persisted_standalone_pending_aux?;

    if !persisted_standalone_pending_aux.is_some_and(is_standalone_subagent_status_aux) {
        return None;
    }

    persisted_standalone_pending_aux_anchor
}

fn should_reanchor_persisted_subagent_status_on_begin_assistant_response(
    last_message: Option<&ThreadMessage>,
    persisted_standalone_pending_aux: Option<&PendingAssistantAux>,
) -> bool {
    last_message.is_some_and(|message| message.role == MessageRole::Agent)
        && persisted_standalone_pending_aux.is_some_and(is_standalone_subagent_status_aux)
}

fn should_toggle_aux_details_on_enter_rewind_picker(show_aux_details: bool) -> bool {
    show_aux_details
}

fn should_toggle_aux_details_on_exit_rewind_picker(
    show_aux_details: bool,
    previous_show_aux_details: Option<bool>,
) -> bool {
    previous_show_aux_details.is_some_and(|previous| previous != show_aux_details)
}

fn is_subagents_command(message: &str) -> bool {
    message == "/subagent" || message.starts_with("/subagent ")
}

fn cursor_byte_index_for_text(text: &str, cursor_chars: usize) -> usize {
    if cursor_chars == 0 {
        return 0;
    }

    text.char_indices()
        .nth(cursor_chars)
        .map(|(idx, _)| idx)
        .unwrap_or(text.len())
}

fn should_log_input_edit(text: &str) -> bool {
    text.contains('\n')
        || text.chars().count() >= 16
        || text.chars().filter(|ch| !ch.is_ascii()).count() >= 8
}

fn skill_entry_from_extension_slash(entry: CliExtensionSkillSlashEntry) -> SkillEntry {
    SkillEntry {
        source: SkillSource {
            id: entry.id,
            scope: SkillScope::Extension,
            root_kind: SkillRootKind::Extension,
            name: entry.name.clone(),
            description: entry.description.clone(),
            short_label: format!("extension/skills/{}/SKILL.md", entry.name),
            path: entry.path,
        },
        enabled: true,
        content: entry.content.clone(),
        preview: SkillPreview {
            excerpt: entry.content,
            truncated: false,
        },
    }
}

fn compile_cli_ui_hooks(entries: &[CliExtensionEntry]) -> Vec<CliUiHookView> {
    let mut hooks = Vec::new();

    for entry in entries {
        if !entry.enabled {
            continue;
        }
        let contributed = entry
            .contributes
            .as_ref()
            .and_then(|contributes| contributes.cli.as_ref())
            .and_then(|cli| cli.hooks.as_ref());
        let Some(contributed) = contributed else {
            continue;
        };

        for hook in contributed {
            if let Some(compiled) = compile_cli_ui_hook(hook) {
                hooks.push(compiled);
            }
        }
    }

    hooks
}

fn compile_cli_ui_hook(hook: &CliExtensionCliUiHookEntry) -> Option<CliUiHookView> {
    let slot = parse_cli_ui_hook_slot(&hook.slot)?;
    let variant = hook.variant.as_deref().and_then(parse_cli_ui_hook_variant);
    let tokens = CliUiHookTokensView {
        foreground: hook
            .tokens
            .as_ref()
            .and_then(|tokens| tokens.foreground.as_deref())
            .and_then(parse_cli_ui_hook_token_role),
        border: hook
            .tokens
            .as_ref()
            .and_then(|tokens| tokens.border.as_deref())
            .and_then(parse_cli_ui_hook_token_role),
        accent: hook
            .tokens
            .as_ref()
            .and_then(|tokens| tokens.accent.as_deref())
            .and_then(parse_cli_ui_hook_token_role),
    };

    Some(CliUiHookView {
        slot,
        variant,
        tokens,
        prefix: hook.prefix.clone(),
        suffix: hook.suffix.clone(),
    })
}

fn parse_cli_ui_hook_slot(slot: &str) -> Option<CliUiHookSlot> {
    match slot {
        "message.user" => Some(CliUiHookSlot::MessageUser),
        "message.assistant" => Some(CliUiHookSlot::MessageAssistant),
        "message.tool" => Some(CliUiHookSlot::MessageTool),
        "assistant.thinking" => Some(CliUiHookSlot::AssistantThinking),
        "input.frame" => Some(CliUiHookSlot::InputFrame),
        "bottom_form" => Some(CliUiHookSlot::BottomForm),
        "bottom_form.section" => Some(CliUiHookSlot::BottomFormSection),
        "slash_suggestions" => Some(CliUiHookSlot::SlashSuggestions),
        "approval.panel" => Some(CliUiHookSlot::ApprovalPanel),
        "questions.panel" => Some(CliUiHookSlot::QuestionsPanel),
        _ => None,
    }
}

fn parse_cli_ui_hook_variant(variant: &str) -> Option<CliUiHookVariant> {
    match variant {
        "default" => Some(CliUiHookVariant::Default),
        "accented" => Some(CliUiHookVariant::Accented),
        "muted" => Some(CliUiHookVariant::Muted),
        "warning" => Some(CliUiHookVariant::Warning),
        "success" => Some(CliUiHookVariant::Success),
        "danger" => Some(CliUiHookVariant::Danger),
        _ => None,
    }
}

fn parse_cli_ui_hook_token_role(role: &str) -> Option<CliUiHookTokenRole> {
    match role {
        "default" => Some(CliUiHookTokenRole::Default),
        "primary" => Some(CliUiHookTokenRole::Primary),
        "secondary" => Some(CliUiHookTokenRole::Secondary),
        "muted" => Some(CliUiHookTokenRole::Muted),
        "accent" => Some(CliUiHookTokenRole::Accent),
        "success" => Some(CliUiHookTokenRole::Success),
        "warning" => Some(CliUiHookTokenRole::Warning),
        "danger" => Some(CliUiHookTokenRole::Danger),
        _ => None,
    }
}

fn todo_records_equal(a: &[rewind::HostTodoRecord], b: &[rewind::HostTodoRecord]) -> bool {
    a.len() == b.len()
        && a.iter().zip(b.iter()).all(|(left, right)| {
            left.id == right.id
                && left.title == right.title
                && left.status == right.status
                && left.created_at_unix_ms == right.created_at_unix_ms
                && left.updated_at_unix_ms == right.updated_at_unix_ms
                && left.completed_at_unix_ms == right.completed_at_unix_ms
        })
}

#[cfg(test)]
mod tests {
    use super::{rewindable_user_rows, turn_rewind_target};
    use crate::rewind::{
        self, ConversationMessageRole, ConversationMessageSnapshot, MessageIds, PersistedRow,
    };
    use crate::thread_timeline::build_persisted_timeline;
    use crate::view::{MessageRole, ThreadMessage};
    use serde_json::{Value, json};

    fn timeline_shell(
        mut respond: impl FnMut(&str, &Value) -> (Vec<Value>, Value) + Send + 'static,
    ) -> (super::TuiShell, std::thread::JoinHandle<()>) {
        use crate::daemon::{
            client::DaemonClient,
            ws::test_support::{
                SERVER_OPCODE_CLOSE, SERVER_OPCODE_TEXT, accept_ws_handshake, read_client_frame,
                write_server_frame,
            },
        };
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            while let Ok(frame) = read_client_frame(&mut socket) {
                if frame.opcode == SERVER_OPCODE_CLOSE {
                    break;
                }
                let req: Value = serde_json::from_slice(&frame.payload).unwrap();
                let (mut frames, result) = respond(req["method"].as_str().unwrap(), &req["params"]);
                frames.push(json!({"jsonrpc":"2.0","id":req["id"],"result":result}));
                for frame in frames {
                    write_server_frame(
                        &mut socket,
                        SERVER_OPCODE_TEXT,
                        frame.to_string().as_bytes(),
                        true,
                    )
                    .unwrap();
                }
            }
        });
        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        (
            super::TuiShell::test_over_client(client, "timeline"),
            server,
        )
    }

    fn timeline_notification(revision: u64, reset: bool) -> Value {
        json!({"method":"session.desktopTimelineUpdated","params":{
            "sessionId":"timeline","revision":revision,"reset":reset
        }})
    }

    #[test]
    fn recovered_journal_survives_the_next_local_push_and_keeps_live_questions() {
        let (mut shell, server) = timeline_shell(|method, params| match method {
            "session.readConversation" => {
                let event = |sequence: u64, event: Value| {
                    json!({"method":"runtime.event","params":{
                        "sessionId":"timeline","presentationSequence":sequence,"event":event
                    }})
                };
                (
                    vec![
                        event(5, json!({"kind":"assistant-chunk","text":"answer"})),
                        event(
                            6,
                            json!({"kind":"questions-requested","questions":{
                                "requestId":"choice","toolName":"ask_questions","toolCallId":"q","request":{},
                                "questions":{"questions":[{"id":"target","title":"Target"}]}
                            }}),
                        ),
                    ],
                    json!({
                        "revision":1,"turnCount":1,"storedMessageCount":2,"presentationSequence":6,"hasHistory":true,
                        "projectedMessages":[
                            {"id":1,"role":"user","content":"A","pending":false},
                            {"id":2,"role":"assistant","content":"updated","pending":false},
                            {"id":3,"role":"user","content":"B","pending":false},
                            {"id":4,"role":"assistant","content":"answer","pending":false}
                        ]
                    }),
                )
            }
            "session.pushDesktopTimeline" => {
                assert_eq!(params["presentationSequence"], 6);
                assert_eq!(params["turnCount"], 3);
                let turns = params["turns"].as_array().unwrap();
                assert_eq!(
                    turns[0]["turn"]["segments"][0]["rows"][0]["content"],
                    "updated"
                );
                for (index, text) in ["A", "B", "C"].into_iter().enumerate() {
                    assert_eq!(turns[index]["position"], index);
                    assert_eq!(turns[index]["turn"]["userRow"]["content"], text);
                }
                (vec![], json!({"revision":2}))
            }
            _ => panic!("unexpected RPC {method}"),
        });
        shell.populate_ui_from_conversation().unwrap();
        assert!(matches!(shell.runtime.drain_events().as_slice(), [
            super::RuntimeEvent::OpenAskQuestions { request_id: Some(id), .. }
        ] if id == "choice"));
        shell.push_message(ThreadMessage::new(MessageRole::User, "C"));
        shell.push_timeline();
        drop(shell);
        server.join().unwrap();
    }

    #[test]
    fn live_timeline_suffix_keeps_notice_ids_and_only_pushes_the_next_turn() {
        let (mut shell, server) = timeline_shell(|method, params| match method {
            "session.readConversation" if params.get("sinceRevision").is_none() => (
                vec![timeline_notification(3, false)],
                json!({"revision":2,"turnCount":2,"presentationSequence":4,"hasHistory":true,
                "projectedMessages":[
                    {"id":3,"role":"user","content":"A","pending":false},
                    {"id":7,"role":"assistant","content":"prefix","pending":false,"aux":{"thinking":"retained"}},
                    {"id":8,"role":"user","content":"replaced","pending":false}
                ]}),
            ),
            "session.readConversation" => {
                assert_eq!(params["sinceRevision"], 2);
                (
                    vec![],
                    json!({"revision":3,"retainThrough":7,"turnCount":2,"presentationSequence":6,"hasHistory":true,
                    "projectedMessages":[
                        {"id":11,"role":"user","content":"B","pending":false},
                        {"id":13,"role":"assistant","content":"suffix","pending":false,"aux":{"thinking":"new"}}
                    ]}),
                )
            }
            "session.pushDesktopTimeline" => {
                assert_eq!(params["turnCount"], 3);
                assert_eq!(params["turns"].as_array().unwrap().len(), 1);
                assert_eq!(params["turns"][0]["position"], 2);
                assert_eq!(params["turns"][0]["turn"]["userRow"]["messageId"], 14);
                (vec![], json!({"revision":4}))
            }
            _ => panic!("unexpected RPC {method}"),
        });
        shell.populate_ui_from_conversation().unwrap();
        shell.push_session_notice("Loaded".to_string());
        shell.runtime.poll();
        assert!(shell.maybe_resync_live_desktop_timeline());
        assert_eq!(shell.messages[2].content, "B");
        assert_eq!(shell.messages[4].content, "Loaded");
        assert_eq!(
            shell.assistant_aux_by_message[&1].thinking.as_deref(),
            Some("retained")
        );
        assert_eq!(
            shell.assistant_aux_by_message[&3].thinking.as_deref(),
            Some("new")
        );
        shell.push_message(ThreadMessage::new(MessageRole::User, "C"));
        shell.push_timeline();
        drop(shell);
        server.join().unwrap();
    }

    #[test]
    fn missing_anchor_revision_gap_and_reset_require_full_conversation_reads() {
        let mut read = 0;
        let (mut shell, server) = timeline_shell(move |method, params| {
            assert_eq!(method, "session.readConversation");
            read += 1;
            let (revision, notifications) = match read {
                1 => (2, vec![timeline_notification(3, false)]),
                2 | 4 => {
                    assert_eq!(params["sinceRevision"], if read == 2 { 2 } else { 3 });
                    let (revision, anchor) = if read == 2 { (3, 99) } else { (5, 1) };
                    return (
                        vec![],
                        json!({"revision":revision,"retainThrough":anchor,"turnCount":1,
                        "presentationSequence":0,"hasHistory":true,"projectedMessages":[]}),
                    );
                }
                3 => (3, vec![timeline_notification(5, false)]),
                5 => (5, vec![timeline_notification(0, true)]),
                6 => (0, vec![]),
                _ => panic!("unexpected read"),
            };
            assert!(params.get("sinceRevision").is_none());
            (
                notifications,
                json!({"revision":revision,"turnCount":1,"presentationSequence":0,"hasHistory":true,
                "projectedMessages":[{"id":1,"role":"user","content":revision.to_string(),"pending":false}]}),
            )
        });
        shell.populate_ui_from_conversation().unwrap();
        for expected in ["3", "5", "0"] {
            shell.runtime.poll();
            assert!(shell.maybe_resync_live_desktop_timeline());
            assert_eq!(shell.messages[0].content, expected);
        }
        drop(shell);
        server.join().unwrap();
    }

    #[test]
    fn rewind_consumes_its_own_reset_before_the_next_poll() {
        let (mut shell, server) = timeline_shell(|method, _| match method {
            "session.rewind" => (
                vec![timeline_notification(4, true)],
                json!({
                    "turnCount":0,"desktopMessageTimelineRevision":4,"presentationSequence":6,
                    "projectedMessages":[],"restored":0,"skipped":0
                }),
            ),
            "session.poll" => (
                vec![],
                json!({"snapshot":{
                    "pendingImagePaths":[],"pendingMcpResources":[],"hasPendingApproval":false,
                    "hasPendingManualApproval":false,"hasPendingQuestions":false,"isBusy":false
                }}),
            ),
            _ => panic!("unexpected RPC {method}"),
        });
        shell.runtime.rewind_message(1).unwrap();
        shell.runtime.poll();
        assert!(!shell.runtime.desktop_timeline_resync_pending());
        drop(shell);
        server.join().unwrap();
    }

    fn stored_message(
        id: usize,
        role: ConversationMessageRole,
        content: &str,
    ) -> ConversationMessageSnapshot {
        ConversationMessageSnapshot {
            id,
            role,
            content: content.to_string(),
            sender: None,
            tool: None,
            aux: None,
            pending: false,
        }
    }

    #[test]
    fn rewind_target_after_a_session_notice_matches_the_pushed_timeline_row() {
        let stored = vec![
            stored_message(1, ConversationMessageRole::User, "First"),
            stored_message(2, ConversationMessageRole::Assistant, "Done."),
        ];
        let ids = MessageIds::from_snapshots(&stored);
        let (mut messages, aux) = rewind::restore_conversation(&stored);
        let notices = vec![ThreadMessage::new(
            MessageRole::Agent,
            "Session loaded: Fixture",
        )];
        messages.extend(notices.clone());
        messages.push(ThreadMessage::new(MessageRole::User, "Second"));
        let rows = rewind::persisted_rows(&messages, &notices, &ids);

        let target = turn_rewind_target(&messages, &aux, &rows, |turns| turns)
            .expect("the new user message is rewindable");

        let persisted = rewind::persisted_snapshots(
            rewind::conversation_snapshots(&messages, &aux, None),
            &rows,
        );
        let timeline = build_persisted_timeline(&persisted);
        assert_eq!(timeline.len(), 2);
        let pushed_row = timeline[1].user_row.as_ref().expect("user row");
        assert_eq!(pushed_row.content.as_deref(), Some("Second"));
        assert_eq!(target.message_id, pushed_row.message_id);
        assert_eq!(
            Some(target.message_index),
            persisted
                .iter()
                .position(|message| message.id == pushed_row.message_id)
        );
        assert_eq!(
            (
                target.message_id,
                target.message_index,
                target.timeline_turns
            ),
            (3, 2, 1)
        );
        assert!(
            persisted
                .iter()
                .all(|message| message.content != "Session loaded: Fixture")
        );

        let checkpointed = |message_id: usize| message_id == target.message_id;
        assert_eq!(
            rewindable_user_rows(&messages, &rows, checkpointed),
            vec![(3, PersistedRow { index: 2, id: 3 })]
        );

        // The persisted timeline records the checkpointed message id on the second turn's user row.
        assert_eq!(timeline.len(), 2);
        let reloaded_user_row = timeline[1].user_row.as_ref().expect("second turn user row");
        assert_eq!(reloaded_user_row.message_id, target.message_id);
        assert_eq!(reloaded_user_row.content.as_deref(), Some("Second"));
    }

    #[test]
    fn rewind_target_counts_stored_turns_through_the_timeline_offset() {
        let messages = vec![
            ThreadMessage::new(MessageRole::User, "First"),
            ThreadMessage::new(MessageRole::Agent, "Done."),
            ThreadMessage::new(MessageRole::User, "Second"),
        ];
        let rows = rewind::persisted_rows(&messages, &[], &MessageIds::default());
        let target = turn_rewind_target(&messages, &Default::default(), &rows, |turns| turns + 2)
            .expect("the user message is rewindable");
        assert_eq!(target.timeline_turns, 3);
    }

    #[test]
    fn manual_title_updates_override_existing_manual_titles_while_generated_ones_do_not() {
        use super::apply_session_title_update_if_allowed;
        use crate::runtime_sync::PendingSessionTitle;

        assert_eq!(
            apply_session_title_update_if_allowed(
                Some("manual"),
                &PendingSessionTitle {
                    title: "  Release checklist  ".to_string(),
                    title_source: Some("manual".to_string()),
                },
            ),
            Some(("Release checklist".to_string(), "manual".to_string()))
        );
        assert_eq!(
            apply_session_title_update_if_allowed(
                Some("manual"),
                &PendingSessionTitle {
                    title: "Generated title".to_string(),
                    title_source: Some("llm".to_string()),
                },
            ),
            None
        );
        assert_eq!(
            apply_session_title_update_if_allowed(
                Some("seed"),
                &PendingSessionTitle {
                    title: "Generated title".to_string(),
                    title_source: Some("llm".to_string()),
                },
            ),
            Some(("Generated title".to_string(), "llm".to_string()))
        );
    }

    #[test]
    fn poll_runtime_skips_mcp_and_todo_rpcs_during_idle_and_streaming_but_refreshes_on_todo_write()
    {
        use crate::daemon::{
            client::DaemonClient,
            ws::test_support::{
                SERVER_OPCODE_CLOSE, SERVER_OPCODE_TEXT, accept_ws_handshake, read_client_frame,
                write_server_frame,
            },
        };
        use serde_json::{Value, json};
        use std::{
            net::TcpListener,
            sync::{
                Arc,
                atomic::{AtomicUsize, Ordering},
            },
            thread,
            time::Duration,
        };

        let mcp_calls = Arc::new(AtomicUsize::new(0));
        let todo_calls = Arc::new(AtomicUsize::new(0));
        let mcp_srv = Arc::clone(&mcp_calls);
        let todo_srv = Arc::clone(&todo_calls);
        let (tx, rx) = std::sync::mpsc::channel::<Value>();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_millis(5)))
                .unwrap();

            loop {
                while let Ok(notif) = rx.try_recv() {
                    let payload = notif.to_string();
                    write_server_frame(&mut socket, SERVER_OPCODE_TEXT, payload.as_bytes(), true)
                        .unwrap();
                }
                match read_client_frame(&mut socket) {
                    Ok(frame) => {
                        if frame.opcode == SERVER_OPCODE_CLOSE {
                            break;
                        }
                        let req: Value = serde_json::from_slice(&frame.payload).unwrap();
                        let id = req["id"].as_u64().unwrap();
                        let method = req["method"].as_str().unwrap_or("");
                        let result = match method {
                            "session.mcp" => {
                                mcp_srv.fetch_add(1, Ordering::Relaxed);
                                json!({
                                    "revision": 1,
                                    "state": "ready",
                                    "configuredServers": 1,
                                    "loadedServers": 1,
                                    "cachedTools": 1,
                                    "lastError": null
                                })
                            }
                            "host.listSessionTodos" => {
                                todo_srv.fetch_add(1, Ordering::Relaxed);
                                json!({
                                    "todos": [{
                                        "id": "todo-1",
                                        "title": "Ship fix",
                                        "status": "in_progress",
                                        "createdAtUnixMs": 1,
                                        "updatedAtUnixMs": 1
                                    }]
                                })
                            }
                            _ => json!({}),
                        };
                        let resp =
                            json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
                        write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true)
                            .unwrap();
                    }
                    Err(err)
                        if err.downcast_ref::<std::io::Error>().is_some_and(|io_err| {
                            matches!(
                                io_err.kind(),
                                std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                            )
                        }) => {}
                    Err(_) => break,
                }
            }
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut shell = super::TuiShell::test_over_client(client, "sess-gating");
        shell.sync_mcp_status();
        mcp_calls.store(0, Ordering::Relaxed);

        // Idle polls must not call session.mcp or host.listSessionTodos.
        for _ in 0..20 {
            assert!(!shell.poll_runtime());
        }
        assert_eq!(mcp_calls.load(Ordering::Relaxed), 0);
        assert_eq!(todo_calls.load(Ordering::Relaxed), 0);

        // Streaming chunks must not trigger host.listSessionTodos or session.mcp.
        tx.send(json!({
            "jsonrpc": "2.0",
            "method": "runtime.event",
            "params": {
                "sessionId": "sess-gating",
                "presentationSequence": 1,
                "event": { "kind": "begin-assistant-response" }
            }
        }))
        .unwrap();
        for seq in 2..=11u64 {
            tx.send(json!({
                "jsonrpc": "2.0",
                "method": "runtime.event",
                "params": {
                    "sessionId": "sess-gating",
                    "presentationSequence": seq,
                    "event": { "kind": "assistant-chunk", "text": "a" }
                }
            }))
            .unwrap();
        }
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while std::time::Instant::now() < deadline {
            shell.poll_runtime();
            if shell
                .messages
                .first()
                .is_some_and(|msg| msg.content.len() == 10)
            {
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(shell.messages[0].content, "aaaaaaaaaa");
        assert_eq!(mcp_calls.load(Ordering::Relaxed), 0);
        assert_eq!(todo_calls.load(Ordering::Relaxed), 0);

        // Completing todo_write must trigger a single todo refresh even with hidden tool card.
        tx.send(json!({
            "jsonrpc": "2.0",
            "method": "runtime.event",
            "params": {
                "sessionId": "sess-gating",
                "presentationSequence": 12,
                "event": {
                    "kind": "tool-execution-finished",
                    "execution": {
                        "toolCallId": "todo-call-1",
                        "toolName": "todo_write",
                        "request": { "name": "todo_write", "todos": [] },
                        "output": "ok",
                        "failed": false
                    }
                }
            }
        }))
        .unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while std::time::Instant::now() < deadline {
            shell.poll_runtime();
            if !shell.todo_items.is_empty() {
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(shell.todo_items.len(), 1);
        assert_eq!(shell.todo_items[0].title, "Ship fix");
        assert_eq!(todo_calls.load(Ordering::Relaxed), 1);
        assert_eq!(mcp_calls.load(Ordering::Relaxed), 0);

        // Turn completion triggers one refresh.
        tx.send(json!({
            "jsonrpc": "2.0",
            "method": "runtime.event",
            "params": {
                "sessionId": "sess-gating",
                "presentationSequence": 13,
                "event": { "kind": "assistant-response-completed" }
            }
        }))
        .unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while std::time::Instant::now() < deadline {
            shell.poll_runtime();
            if todo_calls.load(Ordering::Relaxed) >= 2 {
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(todo_calls.load(Ordering::Relaxed), 2);
        assert_eq!(mcp_calls.load(Ordering::Relaxed), 0);

        drop(shell);
        drop(tx);
        server.join().unwrap();
    }

    #[test]
    fn tool_message_index_tracks_upsert_and_removal_transitions() {
        use crate::host_runtime::ToolMessageIndex;
        use crate::view::{ToolUiBlock, ToolUiPhase};
        use serde_json::Map;

        fn tool_msg(id: &str, name: &str, phase: ToolUiPhase) -> ThreadMessage {
            ThreadMessage::with_tool_block(
                MessageRole::Agent,
                String::new(),
                ToolUiBlock {
                    metadata: Map::new(),
                    tool_call_id: Some(id.to_string()),
                    parent_tool_call_id: None,
                    tool_name: name.to_string(),
                    artifact: None,
                    tool_card_headlines: None,
                    phase,
                    headline: String::new(),
                    detail_lines: Vec::new(),
                    image_paths: Vec::new(),
                    video_paths: Vec::new(),
                    args_excerpt: None,
                    output_excerpt: None,
                    suppress_expand: None,
                },
            )
        }

        let mut messages = vec![
            ThreadMessage::new(MessageRole::User, "run"),
            tool_msg("read-1", "read_file", ToolUiPhase::Succeeded),
        ];
        let mut index = ToolMessageIndex::default();
        index.rebuild(&messages);

        index.upsert(
            &mut messages,
            tool_msg("exec-1", "execute", ToolUiPhase::Running),
            true,
        );
        assert_eq!(messages.len(), 3);
        assert_eq!(
            index.moveable_execute_target(&messages),
            Some((2, "exec-1"))
        );

        // Removing an earlier message shifts indices; upsert must still update in place.
        let removed = messages.remove(0);
        index.on_remove(0, &removed);
        assert_eq!(
            index.moveable_execute_target(&messages),
            Some((1, "exec-1"))
        );
        index.upsert(
            &mut messages,
            tool_msg("exec-1", "execute", ToolUiPhase::Succeeded),
            true,
        );
        assert_eq!(messages.len(), 2);
        assert_eq!(index.moveable_execute_target(&messages), None);

        // Inserting an ID-less tool message after rebuild must preserve existing tool lookups.
        index.rebuild(&messages);
        let mut idless = tool_msg("", "shell", ToolUiPhase::Succeeded);
        idless.tool_block.as_mut().unwrap().tool_call_id = None;
        index.upsert(&mut messages, idless, true);
        assert_eq!(messages.len(), 3);
        index.upsert(
            &mut messages,
            tool_msg("read-1", "read_file", ToolUiPhase::Failed),
            true,
        );
        assert_eq!(
            messages.len(),
            3,
            "existing tool message must update in place rather than duplicate"
        );
        assert_eq!(
            messages[0].tool_block.as_ref().map(|b| b.phase),
            Some(ToolUiPhase::Failed)
        );
    }

    #[test]
    fn tool_message_index_handles_remove_plus_push_same_length_without_duplicating_tools() {
        use crate::daemon::{
            client::DaemonClient,
            ws::test_support::{SERVER_OPCODE_CLOSE, accept_ws_handshake, read_client_frame},
        };
        use crate::view::{ToolUiBlock, ToolUiPhase};
        use serde_json::Map;
        use std::{net::TcpListener, thread};

        fn tool_msg(id: &str, name: &str, phase: ToolUiPhase) -> ThreadMessage {
            ThreadMessage::with_tool_block(
                MessageRole::Agent,
                String::new(),
                ToolUiBlock {
                    metadata: Map::new(),
                    tool_call_id: Some(id.to_string()),
                    parent_tool_call_id: None,
                    tool_name: name.to_string(),
                    artifact: None,
                    tool_card_headlines: None,
                    phase,
                    headline: String::new(),
                    detail_lines: Vec::new(),
                    image_paths: Vec::new(),
                    video_paths: Vec::new(),
                    args_excerpt: None,
                    output_excerpt: None,
                    suppress_expand: None,
                },
            )
        }

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            while let Ok(frame) = read_client_frame(&mut socket) {
                if frame.opcode == SERVER_OPCODE_CLOSE {
                    break;
                }
            }
        });
        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut shell = super::TuiShell::test_over_client(client, "sess-move-bg-shift");

        // Index 0: empty pending assistant; Index 1: read-1; Index 2: running execute exec-1.
        shell.push_message(ThreadMessage::new(MessageRole::Agent, String::new()));
        shell.upsert_tool_message(tool_msg("read-1", "read_file", ToolUiPhase::Running), true);
        shell.upsert_tool_message(tool_msg("exec-1", "execute", ToolUiPhase::Running), true);
        assert_eq!(shell.messages.len(), 3);
        assert_eq!(
            shell.tool_index.moveable_execute_target(&shell.messages),
            Some((2, "exec-1"))
        );

        // Simulate RemovePendingAssistant removing index 0 and another message push keeping len == 3.
        shell.remove_message(0);
        shell.push_message(ThreadMessage::new(MessageRole::Agent, "next"));
        assert_eq!(shell.messages.len(), 3);
        assert_eq!(
            shell.tool_index.moveable_execute_target(&shell.messages),
            Some((1, "exec-1"))
        );

        // Subsequent upserts for shifted tool messages MUST update in place rather than duplicate.
        shell.upsert_tool_message(
            tool_msg("read-1", "read_file", ToolUiPhase::Succeeded),
            true,
        );
        assert_eq!(
            shell.messages.len(),
            3,
            "same-length remove+push must not cause duplicate tool messages on upsert"
        );
        assert_eq!(
            shell.messages[0].tool_block.as_ref().map(|b| b.phase),
            Some(ToolUiPhase::Succeeded)
        );

        shell.upsert_tool_message(tool_msg("exec-1", "execute", ToolUiPhase::Succeeded), true);
        assert_eq!(shell.messages.len(), 3);
        assert_eq!(
            shell.messages[1].tool_block.as_ref().map(|b| b.phase),
            Some(ToolUiPhase::Succeeded)
        );
        assert_eq!(
            shell.tool_index.moveable_execute_target(&shell.messages),
            None
        );

        drop(shell);
        server.join().unwrap();
    }

    #[test]
    fn todo_cache_failure_neither_retries_per_chunk_nor_caches_false_empty() {
        use crate::daemon::{
            client::DaemonClient,
            ws::test_support::{
                SERVER_OPCODE_CLOSE, SERVER_OPCODE_TEXT, accept_ws_handshake, read_client_frame,
                write_server_frame,
            },
        };
        use serde_json::{Value, json};
        use std::{
            net::TcpListener,
            sync::{
                Arc,
                atomic::{AtomicUsize, Ordering},
            },
            thread,
        };

        let calls = Arc::new(AtomicUsize::new(0));
        let calls_srv = Arc::clone(&calls);
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            loop {
                let Ok(frame) = read_client_frame(&mut socket) else {
                    break;
                };
                if frame.opcode == SERVER_OPCODE_CLOSE {
                    break;
                }
                let req: Value = serde_json::from_slice(&frame.payload).unwrap();
                let id = req["id"].as_u64().unwrap();
                let method = req["method"].as_str().unwrap_or("");
                let resp = match method {
                    "host.listSessionTodos" => {
                        let attempt = calls_srv.fetch_add(1, Ordering::Relaxed);
                        if attempt == 0 {
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "error": { "code": -32000, "message": "temporary failure" }
                            })
                        } else {
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": { "todos": [] }
                            })
                        }
                    }
                    "session.readConversation" => json!({
                        "jsonrpc":"2.0","id":id,
                        "result":{"revision":0,"turnCount":0,"presentationSequence":0,"hasHistory":false,"projectedMessages":[]}
                    }),
                    _ => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
                }
                .to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
            }
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime =
            crate::daemon::runtime::DaemonRuntime::test_over_client(client, "sess-todo-err");

        // Trigger a dirty fetch via live archive load; first attempt fails.
        let _ = runtime.fetch_conversation(None).unwrap();
        assert!(runtime.list_session_todos().is_err());
        assert_eq!(calls.load(Ordering::Relaxed), 1);

        // Subsequent calls before the next dirty trigger must NOT hit the RPC again or return fake Ok([]).
        assert!(runtime.list_session_todos().is_err());
        assert!(runtime.list_session_todos().is_err());
        assert_eq!(calls.load(Ordering::Relaxed), 1);

        drop(runtime);
        server.join().unwrap();
    }
}
