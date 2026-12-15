use anyhow::Result;
use serde_json::Value;
use std::path::PathBuf;

use crate::{
    ask_questions::AskQuestionsResult,
    daemon::DaemonRuntime,
    host_protocol::{
        CliExtensionEntry, CliHostMetadataSnapshot, CliMarketplaceActionResult,
        CliMarketplaceCatalogResponse, CliMarketplaceSource,
        PendingWorkspaceCapabilityTrustRequest, WorkspaceCapabilityTrustDecision,
    },
    host_runtime::RuntimeEvent,
    mcp::{McpScope, McpServerConfig},
    mcp_types::{
        ManagedMcpServer, McpDiscoveredPrompt, McpDiscoveredResource, McpDiscoveredTool,
        McpServerInspection,
    },
    model_registry::AppConfig,
    plan::PlanMetadata,
    ports::{
        AssistantAuxArchiveEntry, ChatArchive, McpStatusSnapshot, OpenSessionOutcome,
        StoredSessionDocument, SubagentSessionArchiveEntry, SubagentSessionSummary,
        ThreadSessionListItem, WorkspaceBinding,
    },
    rewind::{ConversationMessageSnapshot, RewindRestoreOutcome, TurnRewindTarget},
    session::SessionModel,
    skills::ActiveSkillPayload,
    thread_timeline::PersistedTimelineTurn,
    view::{PendingAssistantAux, PendingSubagentApprovalView, ThreadMessage},
};

#[derive(Clone, Debug)]
pub struct RuntimeExportState {
    pub api_messages: Vec<Value>,
    pub system_prompts: Value,
    pub api_request_trace: Vec<Value>,
}

/// TUI-facing runtime handle backed by the shared Spirit Server daemon.
pub struct RuntimeHandle {
    backend: DaemonRuntime,
}

impl RuntimeHandle {
    pub fn new(config: AppConfig, workspace_root: PathBuf) -> Result<Self> {
        Ok(Self {
            backend: DaemonRuntime::new(config, workspace_root)?,
        })
    }

    #[cfg(test)]
    pub(crate) fn from_test_runtime(backend: DaemonRuntime) -> Self {
        Self { backend }
    }

    pub fn config(&self) -> &AppConfig {
        self.backend.config()
    }

    pub fn replace_config(&mut self, config: AppConfig) {
        self.backend.replace_config(config)
    }

    pub fn update_config_in_daemon(
        &mut self,
        mutate: impl FnOnce(&mut AppConfig),
    ) -> Result<AppConfig> {
        self.backend.update_config_in_daemon(mutate)
    }

    pub fn sync_config_from_daemon(&mut self) -> Result<AppConfig> {
        self.backend.sync_config_from_daemon()
    }

    pub fn call_remote_control(&mut self, method: &str, params: Value) -> Result<Value> {
        self.backend.call_daemon(method, Some(params))
    }

    pub fn ensure_remote_host(&mut self) -> Result<()> {
        crate::remote::ensure_remote_host(&mut self.backend)
    }

    pub fn enable_remote_control(&mut self) -> Result<Value> {
        crate::remote::enable_remote_control(&mut self.backend)
    }

    pub fn take_remote_control_confirmation(&mut self) -> Option<Value> {
        self.backend.take_remote_control_confirmation()
    }

    pub fn replace_plan_metadata(&mut self, metadata: PlanMetadata) {
        self.backend.replace_plan_metadata(metadata)
    }

    pub fn activate_skill(&mut self, skill: ActiveSkillPayload) -> Result<()> {
        self.backend.activate_skill(skill)
    }

    pub fn resolve_active_skill(
        &mut self,
        skill: &crate::skills::SkillEntry,
    ) -> Result<ActiveSkillPayload> {
        self.backend.resolve_active_skill(skill)
    }

    pub fn reload_config_from_daemon(&mut self) -> Result<AppConfig> {
        self.backend.reload_config_from_daemon()
    }

    pub fn save_config_to_daemon(&mut self, config: &AppConfig) -> Result<()> {
        self.backend.save_config_to_daemon(config)
    }

    pub fn list_stored_sessions(&mut self) -> Result<Vec<ThreadSessionListItem>> {
        self.backend.list_stored_sessions()
    }

    pub fn load_stored_session(&mut self, session_id: &str) -> Result<StoredSessionDocument> {
        self.backend.load_stored_session(session_id)
    }

    pub fn provider_list_catalog(
        &mut self,
        locale: Option<&str>,
    ) -> Result<crate::host_protocol::ProviderListCatalogResponse> {
        self.backend.provider_list_catalog(locale)
    }

    pub fn provider_list_instances(
        &mut self,
        locale: Option<&str>,
    ) -> Result<crate::host_protocol::ProviderListInstancesResponse> {
        self.backend.provider_list_instances(locale)
    }

    pub fn provider_list_instances_warmed(
        &mut self,
        locale: Option<&str>,
    ) -> Result<crate::host_protocol::ProviderListInstancesResponse> {
        self.backend.provider_list_instances_warmed(locale)
    }

    pub fn provider_connect(
        &mut self,
        request: &crate::host_protocol::ProviderConnectRequest,
    ) -> Result<crate::host_protocol::ProviderConnectResponse> {
        self.backend.provider_connect(request)
    }

    pub fn provider_models_list(
        &mut self,
        instance_id: &str,
    ) -> Result<crate::host_protocol::ProviderModelsListResponse> {
        self.backend.provider_models_list(instance_id)
    }

    pub fn provider_models_refresh(
        &mut self,
        instance_id: &str,
        force: bool,
    ) -> Result<crate::host_protocol::ProviderModelsRefreshResponse> {
        self.backend.provider_models_refresh(instance_id, force)
    }

    pub fn provider_manual_models_add(
        &mut self,
        request: &crate::host_protocol::ProviderManualModelsAddRequest,
    ) -> Result<crate::host_protocol::ProviderManualModelsAddResponse> {
        self.backend.provider_manual_models_add(request)
    }

    pub fn provider_manual_models_remove(
        &mut self,
        instance_id: &str,
        model_name: &str,
    ) -> Result<crate::host_protocol::ProviderManualModelsRemoveResponse> {
        self.backend
            .provider_manual_models_remove(instance_id, model_name)
    }

    pub fn provider_models_update_preferences(
        &mut self,
        request: &crate::host_protocol::ProviderModelsUpdatePreferencesRequest,
    ) -> Result<crate::host_protocol::ProviderModelsUpdatePreferencesResponse> {
        self.backend.provider_models_update_preferences(request)
    }

    pub fn provider_auth_begin(
        &mut self,
        request: &crate::host_protocol::ProviderAuthBeginRequest,
    ) -> Result<crate::host_protocol::ProviderAuthBeginResponse> {
        self.backend.provider_auth_begin(request)
    }

    pub fn provider_auth_cancel(
        &mut self,
        session_id: &str,
    ) -> Result<crate::host_protocol::ProviderAuthCancelResponse> {
        self.backend.provider_auth_cancel(session_id)
    }

    pub fn fork_archive(
        &mut self,
        archive: &ChatArchive,
        desktop_messages: &[ConversationMessageSnapshot],
        anchor_index: usize,
    ) -> Result<ChatArchive> {
        self.backend
            .fork_archive(archive, desktop_messages, anchor_index)
    }

    pub fn import_forked_session(
        &mut self,
        title: &str,
        archive: &ChatArchive,
    ) -> Result<ThreadSessionListItem> {
        self.backend.import_forked_session(title, archive)
    }

    pub fn load_cli_host_metadata(&mut self, agent_mode: &str) -> Result<CliHostMetadataSnapshot> {
        self.backend.load_cli_host_metadata(agent_mode)
    }

    pub fn load_plan_metadata(&mut self, agent_mode: &str) -> Result<PlanMetadata> {
        self.backend.load_plan_metadata(agent_mode)
    }

    pub fn has_active_plan(&self) -> bool {
        self.backend.has_active_plan()
    }

    pub fn list_workspace_file_reference_suggestions(
        &mut self,
        input: &str,
        cursor_chars: usize,
    ) -> Result<(Vec<String>, bool)> {
        self.backend
            .list_workspace_file_reference_suggestions(input, cursor_chars)
    }

    pub fn prime_workspace_file_reference_index(&mut self) -> Result<()> {
        self.backend.prime_workspace_file_reference_index()
    }

    pub fn write_rule_state(
        &mut self,
        enabled_overrides: std::collections::BTreeMap<String, bool>,
    ) -> Result<PathBuf> {
        self.backend.write_rule_state(enabled_overrides)
    }

    pub fn write_skill_state(
        &mut self,
        enabled_overrides: std::collections::BTreeMap<String, bool>,
    ) -> Result<PathBuf> {
        self.backend.write_skill_state(enabled_overrides)
    }

    pub fn reload_host_metadata(&mut self, agent_mode: &str) -> Result<()> {
        self.backend.reload_host_metadata(agent_mode)
    }

    pub fn list_extensions(&mut self) -> Result<Vec<CliExtensionEntry>> {
        self.backend.list_extensions()
    }

    pub fn import_extension_archive(
        &mut self,
        archive_bytes: &[u8],
        file_name: Option<&str>,
    ) -> Result<CliExtensionEntry> {
        self.backend
            .import_extension_archive(archive_bytes, file_name)
    }

    pub fn delete_extension(&mut self, id: &str) -> Result<()> {
        self.backend.delete_extension(id)
    }

    pub fn set_extension_enabled(&mut self, id: &str, enabled: bool) -> Result<()> {
        self.backend.set_extension_enabled(id, enabled)
    }

    pub fn list_marketplace_sources(&mut self) -> Result<Vec<CliMarketplaceSource>> {
        self.backend.list_marketplace_sources()
    }

    pub fn list_marketplace_catalog(
        &mut self,
        source_id: &str,
    ) -> Result<CliMarketplaceCatalogResponse> {
        self.backend.list_marketplace_catalog(source_id)
    }

    pub fn install_marketplace_extension(
        &mut self,
        name: &str,
        marketplace: Option<&str>,
    ) -> Result<CliMarketplaceActionResult> {
        self.backend
            .install_marketplace_extension(name, marketplace)
    }

    pub fn update_extension(&mut self, id: &str) -> Result<CliMarketplaceActionResult> {
        self.backend.update_extension(id)
    }

    pub fn session(&self) -> &SessionModel {
        self.backend.session()
    }

    pub fn export_llm_state(&mut self) -> Result<RuntimeExportState> {
        self.backend.export_llm_state()
    }

    pub fn export_chat_archive(
        &mut self,
        messages: &[(String, String)],
        assistant_aux: &[AssistantAuxArchiveEntry],
    ) -> Result<ChatArchive> {
        self.backend.export_chat_archive(messages, assistant_aux)
    }

    pub fn mcp_status_snapshot(&mut self) -> McpStatusSnapshot {
        self.backend.mcp_status_snapshot()
    }

    pub fn subagent_sessions(&self) -> &[SubagentSessionSummary] {
        self.backend.subagent_sessions()
    }

    pub fn subagent_session_archive(
        &mut self,
        session_id: &str,
    ) -> Result<Option<SubagentSessionArchiveEntry>> {
        self.backend.subagent_session_archive(session_id)
    }

    pub fn subagent_live_messages(&self, session_id: &str) -> Vec<ThreadMessage> {
        self.backend.subagent_live_messages(session_id)
    }

    pub fn subagent_pending_aux_state(
        &mut self,
        session_id: &str,
    ) -> Result<Option<PendingAssistantAux>> {
        self.backend.subagent_pending_aux_state(session_id)
    }

    pub fn pending_subagent_approval(&self) -> Option<PendingSubagentApprovalView> {
        self.backend.pending_subagent_approval()
    }

    pub fn has_pending_tool_approval(&self) -> bool {
        self.backend.has_pending_tool_approval()
    }

    pub fn is_busy(&self) -> bool {
        self.backend.is_busy()
    }

    pub fn loop_enabled(&self) -> bool {
        self.backend.loop_enabled()
    }

    pub fn set_loop_enabled(&mut self, enabled: bool) -> Result<()> {
        self.backend.set_loop_enabled(enabled)
    }

    pub fn approval_level(&self) -> crate::ports::ApprovalLevel {
        self.backend.approval_level()
    }

    pub fn set_approval_level(
        &mut self,
        approval_level: crate::ports::ApprovalLevel,
    ) -> Result<()> {
        self.backend.set_approval_level(approval_level)
    }

    pub fn abort(&mut self) {
        self.backend.abort()
    }

    pub fn move_to_background(&mut self, tool_call_id: &str) -> Result<()> {
        self.backend.move_to_background(tool_call_id)
    }

    pub fn continue_assistant_completion(&mut self) -> Result<()> {
        self.backend.continue_assistant_completion()
    }

    pub fn drain_events(&mut self) -> Vec<RuntimeEvent> {
        self.backend.drain_events()
    }

    pub fn pending_aux_state(&self) -> Option<PendingAssistantAux> {
        self.backend.pending_aux_state()
    }

    pub fn has_pending_activity(&self) -> bool {
        self.backend.has_pending_activity()
    }

    pub fn has_pending_manual_tool_command(&self) -> bool {
        self.backend.has_pending_manual_tool_command()
    }

    pub fn is_reconnecting(&self) -> bool {
        self.backend.is_reconnecting()
    }

    pub fn poll(&mut self) -> bool {
        self.backend.poll()
    }

    pub fn handle_stream_stall_timeout(&mut self) -> bool {
        self.backend.handle_stream_stall_timeout()
    }

    pub fn can_rewind_message(&self, message_id: usize) -> bool {
        self.backend.can_rewind_message(message_id)
    }

    pub fn rewind_message(&mut self, message_id: usize) -> Result<RewindRestoreOutcome> {
        self.backend.rewind_message(message_id)
    }

    pub fn list_session_todos(&mut self) -> Result<Vec<crate::rewind::HostTodoRecord>> {
        self.backend.list_session_todos()
    }

    pub fn replace_session_todos(
        &mut self,
        records: Vec<crate::rewind::HostTodoRecord>,
    ) -> Result<()> {
        self.backend.replace_session_todos(records)
    }

    pub fn submit_user_turn(
        &mut self,
        text: String,
        explicit_images: Option<Vec<String>>,
        rewind: Option<TurnRewindTarget>,
    ) -> Result<()> {
        self.backend.submit_user_turn(text, explicit_images, rewind)
    }

    pub fn start_implementing(&mut self, rewind: Option<TurnRewindTarget>) -> Result<()> {
        self.backend.start_implementing(rewind)
    }

    pub fn list_mcp_servers(&mut self) -> Result<Vec<ManagedMcpServer>> {
        self.backend.list_mcp_servers()
    }

    pub fn call_host_rpc(&mut self, method: &str, params: Value) -> Result<Value> {
        self.backend.call_host_rpc(method, params)
    }

    pub fn list_hook_entries(&mut self) -> Result<Vec<crate::hooks_types::HookListItem>> {
        self.backend.list_hook_entries(None)
    }

    pub fn save_hook_entry(
        &mut self,
        workspace_binding: Option<crate::ports::WorkspaceBinding>,
        request: &crate::hooks_types::SaveHookEntryRequest,
    ) -> Result<()> {
        self.backend.save_hook_entry(workspace_binding, request)
    }

    pub fn inspect_mcp_server(&mut self, name: &str) -> Result<McpServerInspection> {
        self.backend.inspect_mcp_server(name)
    }

    pub fn list_mcp_tools(&mut self, name: &str) -> Result<Vec<McpDiscoveredTool>> {
        self.backend.list_mcp_tools(name)
    }

    pub fn list_mcp_resources(&mut self, name: &str) -> Result<Vec<McpDiscoveredResource>> {
        self.backend.list_mcp_resources(name)
    }

    pub fn list_mcp_prompts(&mut self, name: &str) -> Result<Vec<McpDiscoveredPrompt>> {
        self.backend.list_mcp_prompts(name)
    }

    pub fn list_cached_mcp_prompts(&mut self, name: &str) -> Result<Vec<McpDiscoveredPrompt>> {
        self.backend.list_cached_mcp_prompts(name)
    }

    pub fn attach_mcp_resource(&mut self, server: &str, uri: &str) -> Result<String> {
        self.backend.attach_mcp_resource(server, uri)
    }

    pub fn clear_pending_mcp_resources(&mut self) -> usize {
        self.backend.clear_pending_mcp_resources()
    }

    pub fn apply_mcp_prompt(
        &mut self,
        server: &str,
        prompt: &str,
        args_json: Option<&str>,
        user_message: Option<&str>,
    ) -> Result<String> {
        self.backend
            .apply_mcp_prompt(server, prompt, args_json, user_message)
    }

    pub fn add_mcp_server(
        &mut self,
        scope: McpScope,
        name: &str,
        config: McpServerConfig,
    ) -> Result<PathBuf> {
        self.backend.add_mcp_server(scope, name, config)
    }

    pub fn execute_mcp_tool(
        &mut self,
        server: &str,
        tool_name: &str,
        args_json: Option<&str>,
    ) -> Result<()> {
        self.backend.execute_mcp_tool(server, tool_name, args_json)
    }

    pub fn respond_to_pending_tool_approval(&mut self, message: &str) {
        self.backend.respond_to_pending_tool_approval(message)
    }

    pub fn respond_to_pending_questions(
        &mut self,
        request_id: Option<&str>,
        result: &AskQuestionsResult,
    ) -> bool {
        self.backend
            .respond_to_pending_questions(request_id, result)
    }

    pub fn execute_manual_tool_command(&mut self, message: &str) {
        self.backend.execute_manual_tool_command(message)
    }

    pub fn compact_history(&mut self) {
        self.backend.compact_history()
    }

    pub fn open_stored_session(
        &mut self,
        session: &ThreadSessionListItem,
        rewindable_message_ids: &[usize],
    ) -> Result<OpenSessionOutcome> {
        self.backend
            .open_stored_session(session, rewindable_message_ids)
    }

    pub fn session_workspace_root(&self) -> &std::path::Path {
        self.backend.session_workspace_root()
    }

    pub fn session_workspace_binding(&self) -> WorkspaceBinding {
        self.backend.session_workspace_binding()
    }

    pub fn fetch_live_chat_archive(&mut self) -> Result<ChatArchive> {
        self.backend.fetch_live_chat_archive()
    }

    pub fn desktop_timeline_resync_pending(&self) -> bool {
        self.backend.desktop_timeline_resync_pending()
    }

    pub fn clear_desktop_timeline_resync_pending(&mut self) {
        self.backend.clear_desktop_timeline_resync_pending()
    }

    pub fn take_pending_session_title(&mut self) -> Option<String> {
        self.backend.take_pending_session_title()
    }

    pub(crate) fn take_pending_workspace_change(
        &mut self,
    ) -> Option<crate::runtime_sync::PendingWorkspaceChange> {
        self.backend.take_pending_workspace_change()
    }

    pub fn fetch_live_desktop_timeline(
        &mut self,
    ) -> Result<Option<Vec<ConversationMessageSnapshot>>> {
        self.backend.fetch_live_desktop_timeline()
    }

    pub fn timeline_push_due(&self) -> bool {
        self.backend.timeline_push_due()
    }

    pub fn timeline_push_pending(&self) -> bool {
        self.backend.timeline_push_pending()
    }

    pub fn stored_timeline_turns_before(&self, projected_index: usize) -> usize {
        self.backend.stored_timeline_turns_before(projected_index)
    }

    pub fn push_desktop_timeline(&mut self, timeline: &[PersistedTimelineTurn]) -> Result<()> {
        self.backend.push_desktop_timeline(timeline)
    }

    pub fn start_new_session(&mut self) -> Result<()> {
        self.backend.start_new_session()
    }

    pub fn session_id(&self) -> Option<&str> {
        self.backend.session_id()
    }

    /// Leaves the daemon session when the client exits.
    pub fn close_session(&mut self) {
        self.backend.close_session()
    }

    pub fn start_session_start(&mut self, source: &str) -> Result<()> {
        self.backend.start_session_start(source)
    }

    pub fn set_interactive_workspace_trust(&mut self, enabled: bool) {
        self.backend.set_interactive_workspace_trust(enabled)
    }

    pub fn take_pending_workspace_trust_request(
        &mut self,
    ) -> Option<PendingWorkspaceCapabilityTrustRequest> {
        self.backend.take_pending_workspace_trust_request()
    }

    pub fn reply_workspace_capability_trust(
        &mut self,
        request_id: &str,
        decision: WorkspaceCapabilityTrustDecision,
    ) {
        self.backend
            .reply_workspace_capability_trust(request_id, decision)
    }

    pub fn deny_all_pending_workspace_trust_requests(&mut self) {
        self.backend.deny_all_pending_workspace_trust_requests()
    }

    pub fn add_pending_image(&mut self, path: String) {
        self.backend.add_pending_image(path)
    }

    pub fn clear_pending_images(&mut self) -> usize {
        self.backend.clear_pending_images()
    }
}
