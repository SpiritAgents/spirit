//! Daemon-backed runtime for the CLI: TUI-facing runtime surface backed by the
//! shared Spirit Server daemon. Events arrive as WebSocket push notifications.

use anyhow::{Result, anyhow};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{HashSet, VecDeque},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use crate::{
    adapters::stored_session_document,
    chat_archive::chat_archive_to_bridge_json,
    host_protocol::{
        BridgeChatArchive, BridgeExportState, BridgeManualToolCommandStartResult,
        BridgeRuntimeEvent, BridgeRuntimeSnapshot, BridgeSubagentSessionArchiveEntry,
        BridgeWorkspaceFileReferenceSuggestions, CliExtensionEntry, CliHostMetadataSnapshot,
        CliMarketplaceActionResult, CliMarketplaceCatalogResponse, CliMarketplaceSource,
        PendingWorkspaceCapabilityTrustRequest, WorkspaceCapabilityTrustDecision,
        WorkspaceCapabilityTrustRequest,
    },
    host_runtime::{RuntimeEvent, approval_prompt_text},
    logging,
    model_registry::AppConfig,
    plan::{self, PlanMetadata, bootstrap_plan_metadata},
    ports::{
        ApprovalLevel, ArchivedLlmMessage, AssistantAuxArchiveEntry, ChatArchive,
        McpStatusSnapshot, OpenSessionOutcome, StoredSessionDocument, SubagentSessionArchiveEntry,
        SubagentSessionSummary, ThreadSessionListItem, WorkspaceBinding,
    },
    rewind::{self, ConversationMessageSnapshot, RewindRestoreOutcome, TurnRewindTarget},
    runtime_sync::RuntimeSyncState,
    session::SessionModel,
    skills::ActiveSkillPayload,
    thread_timeline::{self, PersistedTimelineTurn, TimelinePushState},
    tool_ui::approval_decision_from_input,
    view::{PendingAssistantAux, PendingSubagentApprovalView, ThreadMessage},
};

use super::client::{DaemonClient, RpcFailure, is_transport_failure, validate_product_build};
use super::config::transport_config_will_change;
use super::resolve::{ensure_daemon, is_loopback_host};

/// Buffer window for draining daemon notifications without blocking.
const NOTIFICATION_DRAIN_TIMEOUT: Duration = Duration::from_millis(5);
const INITIAL_RECONNECT_BACKOFF: Duration = Duration::from_millis(250);
const MAX_RECONNECT_BACKOFF: Duration = Duration::from_secs(5);

/// `session.rewind` result. The daemon has already restored the files and the
/// live runtime when it answers; the client only rebuilds its view from this.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionRewindResult {
    archive: RewoundArchive,
    desktop_message_timeline: Vec<PersistedTimelineTurn>,
    desktop_message_timeline_revision: u64,
    #[serde(default)]
    projected_messages: Option<Vec<ConversationMessageSnapshot>>,
    #[serde(default)]
    todos: Vec<rewind::HostTodoRecord>,
    #[serde(default)]
    rewindable_message_ids: Vec<usize>,
    restored: usize,
    skipped: usize,
    #[serde(default)]
    warnings: Vec<rewind::HostFileRewindWarning>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RewoundArchive {
    #[serde(default)]
    llm_history: Vec<ArchivedLlmMessage>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RpcScope {
    /// Injects `sessionId` for `session.*` methods (fails if host-only).
    Session,
    /// Injects `workspaceRoot` into object params if absent, never injects `sessionId`.
    Host,
    /// Sends params verbatim without injecting `sessionId` or `workspaceRoot`.
    Direct,
}

/// The stored timeline a live archive export came with.
struct StoredTimeline {
    turns: Vec<PersistedTimelineTurn>,
    revision: u64,
}

pub(crate) struct DaemonRuntime {
    client: DaemonClient,
    /// None for host-only connections (management subcommands, no session).
    session_id: Option<String>,
    pub(crate) config: AppConfig,
    pub(crate) workspace_root: PathBuf,
    /// Workspace the attached session runs in. Differs from `workspace_root`
    /// after opening a session that was stored for another workspace.
    session_workspace_root: PathBuf,
    remote_control_confirmation: Option<Value>,
    pub(crate) sync: RuntimeSyncState,
    /// Messages the daemon holds a rewind checkpoint for.
    rewindable_message_ids: HashSet<usize>,
    pub(crate) plan_metadata: PlanMetadata,
    pub(crate) active_plan_path: Option<PathBuf>,
    daemon_failed: bool,
    last_reconnect_attempt: Option<Instant>,
    reconnect_backoff: Duration,
    interactive_workspace_trust: bool,
    pending_workspace_trust_requests: VecDeque<PendingWorkspaceCapabilityTrustRequest>,
    pending_session_start_rpc_id: Option<u64>,
    pending_local_client_turn_ids: HashSet<String>,
    recovered_presentation_sequence: u64,
    exported_presentation_sequence: u64,
    /// Highest presentation sequence seen for the attached session.
    presentation_sequence: u64,
    /// What the daemon stores of the session timeline, and whether this
    /// client still owes it a push.
    timeline: TimelinePushState,
    timeline_revision: u64,
    /// This client started the session's latest turn, so storing its timeline
    /// is this client's job; a turn another client submits is theirs to store.
    drives_turns: bool,
    /// The attached session is known to have received a turn. Until then it
    /// may be a draft the daemon should drop when this client leaves it.
    session_has_turn: bool,
    /// Tracks whether a manual tool command is pending approval or running in the background.
    manual_tool_command_pending: bool,
}

impl DaemonRuntime {
    pub fn new(config: AppConfig, workspace_root: PathBuf) -> Result<Self> {
        let mut runtime = Self::connect(config, workspace_root)?;
        let params = json!({ "workspaceRoot": runtime.workspace_root.to_string_lossy() });
        runtime.switch_session(params)?;

        logging::log_event(&format!(
            "[daemon-runtime] connected session={}",
            runtime.session_id.as_deref().unwrap_or("<none>")
        ));
        if let Err(err) = runtime.apply_llm_client_version_from_build() {
            runtime.close_session();
            return Err(err);
        }
        Ok(runtime)
    }

    /// Management-only connection (hooks/mcp/extension subcommands): no
    /// session, only `host.*` RPCs.
    pub fn new_host_only(workspace_root: PathBuf) -> Result<Self> {
        Self::connect(AppConfig::default(), workspace_root)
    }

    fn connect_daemon_client(workspace_root: &Path) -> Result<DaemonClient> {
        let (instance, token) = ensure_daemon(workspace_root)?;
        if !is_loopback_host(&instance.host) {
            return Err(anyhow!("daemon host must be loopback: {}", instance.host));
        }
        let mut client = DaemonClient::connect(&instance.host, instance.port, &token)?;

        // The daemon greets each connection with server.connected.
        let hello = client
            .next_notification(Duration::from_secs(5))?
            .ok_or_else(|| anyhow!("daemon handshake timed out: server.connected not received"))?;
        if hello.get("method").and_then(Value::as_str) != Some("server.connected") {
            client.close();
            return Err(anyhow!(
                "daemon handshake failed: first frame was not server.connected"
            ));
        }

        let health = client.call("server.health", json!({}))?;
        validate_product_build(&health).inspect_err(|_| client.close())?;
        let health_instance_id = health
            .get("instanceId")
            .and_then(Value::as_str)
            .unwrap_or("");
        if health_instance_id != instance.instance_id {
            client.close();
            return Err(anyhow!(
                "daemon health instanceId does not match registry: expected {}, got {}",
                instance.instance_id,
                health_instance_id
            ));
        }

        client
            .call(
                "server.initialize",
                json!({
                    "clientKind": "cli",
                    "clientId": format!("cli-{}", std::process::id()),
                    "workspaceRoot": workspace_root.to_string_lossy(),
                }),
            )
            .inspect_err(|_| client.close())?;

        Ok(client)
    }

    fn connect(config: AppConfig, workspace_root: PathBuf) -> Result<Self> {
        let client = Self::connect_daemon_client(&workspace_root)?;

        Ok(Self {
            client,
            session_id: None,
            config,
            session_workspace_root: workspace_root.clone(),
            workspace_root,
            remote_control_confirmation: None,
            sync: RuntimeSyncState::new(),
            rewindable_message_ids: HashSet::new(),
            plan_metadata: bootstrap_plan_metadata(),
            active_plan_path: None,
            daemon_failed: false,
            last_reconnect_attempt: None,
            reconnect_backoff: INITIAL_RECONNECT_BACKOFF,
            interactive_workspace_trust: false,
            pending_workspace_trust_requests: VecDeque::new(),
            pending_session_start_rpc_id: None,
            pending_local_client_turn_ids: HashSet::new(),
            recovered_presentation_sequence: 0,
            exported_presentation_sequence: 0,
            presentation_sequence: 0,
            timeline: TimelinePushState::default(),
            timeline_revision: 0,
            drives_turns: false,
            session_has_turn: false,
            manual_tool_command_pending: false,
        })
    }

    fn next_reconnect_backoff(current: Duration) -> Duration {
        current
            .checked_mul(2)
            .unwrap_or(MAX_RECONNECT_BACKOFF)
            .min(MAX_RECONNECT_BACKOFF)
    }

    fn reconnect_with_client(&mut self, new_client: DaemonClient) -> Result<()> {
        let previous_session_id = self.session_id.take();
        let saved_timeline = if self.timeline.is_pending() {
            Some((
                std::mem::take(&mut self.timeline),
                self.timeline_revision,
                self.drives_turns,
                self.session_has_turn,
                self.presentation_sequence,
            ))
        } else {
            None
        };
        let mut old = std::mem::replace(&mut self.client, new_client);
        old.close();
        self.daemon_failed = false;
        self.pending_session_start_rpc_id = None;
        self.manual_tool_command_pending = false;

        if let Some(previous_id) = previous_session_id {
            if let Err(err) = self.apply_llm_client_version_from_build() {
                if let Some((timeline, rev, drives, has_turn, seq)) = saved_timeline {
                    self.timeline = timeline;
                    self.timeline_revision = rev;
                    self.drives_turns = drives;
                    self.session_has_turn = has_turn;
                    self.presentation_sequence = seq;
                }
                self.session_id = Some(previous_id);
                self.daemon_failed = true;
                return Err(err);
            }
            let workspace_root = self.session_workspace_root.to_string_lossy().to_string();
            let mut reattached_same_session = true;
            let reattach = self.switch_session(json!({
                "sessionId": previous_id,
                "workspaceRoot": workspace_root,
            }));
            if let Err(err) = reattach {
                if super::domain_error_code(&err) == Some("session_not_found") {
                    reattached_same_session = false;
                    if let Err(fresh_err) =
                        self.switch_session(json!({ "workspaceRoot": workspace_root }))
                    {
                        if let Some((timeline, rev, drives, has_turn, seq)) = saved_timeline {
                            self.timeline = timeline;
                            self.timeline_revision = rev;
                            self.drives_turns = drives;
                            self.session_has_turn = has_turn;
                            self.presentation_sequence = seq;
                        }
                        self.session_id = Some(previous_id);
                        self.daemon_failed = true;
                        return Err(fresh_err);
                    }
                } else {
                    if let Some((timeline, rev, drives, has_turn, seq)) = saved_timeline {
                        self.timeline = timeline;
                        self.timeline_revision = rev;
                        self.drives_turns = drives;
                        self.session_has_turn = has_turn;
                        self.presentation_sequence = seq;
                    }
                    self.session_id = Some(previous_id);
                    self.daemon_failed = true;
                    return Err(err);
                }
            }
            if reattached_same_session
                && let Some((
                    mut timeline,
                    timeline_revision,
                    drives_turns,
                    session_has_turn,
                    presentation_sequence,
                )) = saved_timeline
            {
                // Preserve any client-driven turns that had not been pushed before
                // disconnect so the next UI tick flushes them instead of letting a
                // resync overwrite the local view with an older daemon snapshot.
                timeline.mark_due();
                self.timeline = timeline;
                self.timeline_revision = timeline_revision;
                self.drives_turns = drives_turns;
                self.session_has_turn = session_has_turn;
                self.presentation_sequence = presentation_sequence;
                self.sync.desktop_timeline_resync_pending = false;
            } else {
                self.sync.desktop_timeline_resync_pending = true;
            }
        }
        self.last_reconnect_attempt = None;
        self.reconnect_backoff = INITIAL_RECONNECT_BACKOFF;
        logging::log_event(&format!(
            "[daemon-runtime] reconnected session={}",
            self.session_id.as_deref().unwrap_or("<host-only>")
        ));
        Ok(())
    }

    /// Attempts to reconnect to a running (or freshly spawned) daemon when the
    /// connection is in a failed state. When `force` is false, honors exponential backoff.
    pub(crate) fn try_reconnect(&mut self, force: bool) -> Result<()> {
        if !self.daemon_failed {
            return Ok(());
        }
        let now = Instant::now();
        if !force
            && let Some(last) = self.last_reconnect_attempt
            && now.duration_since(last) < self.reconnect_backoff
        {
            return Err(anyhow!("daemon reconnect cooling down"));
        }
        self.last_reconnect_attempt = Some(now);
        match Self::connect_daemon_client(&self.workspace_root) {
            Ok(client) => match self.reconnect_with_client(client) {
                Ok(()) => Ok(()),
                Err(err) => {
                    self.reconnect_backoff = Self::next_reconnect_backoff(self.reconnect_backoff);
                    Err(err)
                }
            },
            Err(err) => {
                self.reconnect_backoff = Self::next_reconnect_backoff(self.reconnect_backoff);
                Err(err)
            }
        }
    }

    /// Calls a host-level or stored-session RPC directly over the active daemon
    /// WebSocket without injecting the current `self.session_id`.
    pub(crate) fn call_host_rpc(&mut self, method: &str, params: Value) -> Result<Value> {
        self.call_rpc(RpcScope::Host, method, params)
    }

    pub fn save_config_to_daemon(&mut self, config: &AppConfig) -> Result<()> {
        let payload = config.serialize_non_provider_config()?;
        self.call_host_rpc("host.replaceConfig", json!({ "config": payload }))?;
        Ok(())
    }

    pub fn list_stored_sessions(&mut self) -> Result<Vec<ThreadSessionListItem>> {
        let value = self.call_host_rpc("session.listStored", json!({}))?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn load_stored_session(&mut self, session_id: &str) -> Result<StoredSessionDocument> {
        let value = self.call_host_rpc("session.loadStored", json!({ "sessionId": session_id }))?;
        stored_session_document(value)
    }

    /// Creates or opens a daemon session and attaches to it. The previously
    /// attached session is released only once the new one is attached, so a
    /// failure leaves the current session usable.
    fn switch_session(&mut self, params: Value) -> Result<Value> {
        if self.daemon_failed {
            return Err(RpcFailure::Transport(anyhow!(
                "daemon connection is already in a failed state."
            ))
            .into());
        }
        let created = self.call_raw_checked("session.create", params)?;
        let session_id = created
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| anyhow!("session.create did not return sessionId"))?;
        if self.session_id.as_deref() == Some(session_id.as_str()) {
            return Ok(created);
        }
        let attached =
            self.call_raw_checked("session.attach", json!({ "sessionId": session_id }))?;
        let snapshot = serde_json::from_value::<BridgeRuntimeSnapshot>(
            attached.get("snapshot").cloned().unwrap_or(Value::Null),
        )?;
        if let Some(previous) = self.session_id.clone() {
            self.deny_all_pending_workspace_trust_requests();
            if let Some(rpc_id) = self.pending_session_start_rpc_id.take() {
                self.client.discard_response(rpc_id);
            }
            self.session_id = Some(session_id);
            self.release_session(&previous);
        } else {
            self.session_id = Some(session_id);
        }
        self.session_workspace_root = created
            .get("workspaceRoot")
            .and_then(Value::as_str)
            .map(PathBuf::from)
            .unwrap_or_else(|| self.workspace_root.clone());
        self.rewindable_message_ids.clear();
        self.recovered_presentation_sequence = 0;
        self.exported_presentation_sequence = 0;
        self.presentation_sequence = 0;
        self.timeline = TimelinePushState::default();
        self.timeline_revision = 0;
        self.drives_turns = false;
        self.session_has_turn = false;
        self.manual_tool_command_pending = false;
        self.pending_workspace_trust_requests.clear();
        if let Some(rpc_id) = self.pending_session_start_rpc_id.take() {
            self.client.discard_response(rpc_id);
        }
        self.pending_local_client_turn_ids.clear();
        self.sync.events.clear();
        self.sync.clear_task_output();
        self.sync.pending_session_title = None;
        self.sync.subagent_message_cache.clear();
        self.sync.apply_snapshot(snapshot);
        Ok(created)
    }

    /// Detaches from a session this client is leaving. A session that never
    /// received a turn is a draft nobody can find again, so the daemon is
    /// asked to drop it; the daemon keeps any session that has history.
    fn release_session(&mut self, session_id: &str) {
        if let Err(err) = self
            .client
            .call("session.detach", json!({ "sessionId": session_id }))
        {
            logging::log_event(&format!("[daemon-runtime] session.detach failed: {err}"));
        }
        if self.session_has_turn {
            return;
        }
        match self
            .client
            .call("session.discardDraft", json!({ "sessionId": session_id }))
        {
            Ok(result) => logging::log_event(&format!(
                "[daemon-runtime] session.discardDraft session={session_id} discarded={}",
                result.get("discarded").and_then(Value::as_bool) == Some(true)
            )),
            Err(err) => logging::log_event(&format!(
                "[daemon-runtime] session.discardDraft failed: {err}"
            )),
        }
    }

    /// Id of the attached daemon session.
    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }

    fn apply_live_session_plan_metadata(&mut self, llm_history: &[ArchivedLlmMessage]) {
        self.active_plan_path =
            plan::extract_active_plan_path_from_archived_llm_history(llm_history);
        self.plan_metadata = plan::plan_metadata_snapshot(
            self.plan_metadata.agent_mode(),
            self.active_plan_path.as_deref(),
        );
    }

    /// Opens a stored session by id. The daemon restores it from its store, or
    /// returns the live session when another client already has it open.
    pub fn open_stored_session(
        &mut self,
        session: &ThreadSessionListItem,
        rewindable_message_ids: &[usize],
    ) -> Result<OpenSessionOutcome> {
        if self.daemon_failed {
            self.try_reconnect(true)?;
        }
        let already_attached = self.session_id.as_deref() == Some(session.session_id.as_str());
        // A stored session can only be opened in the workspace it was stored with.
        let created = self.switch_session(json!({
            "sessionId": session.session_id,
            "workspaceRoot": session.workspace_root,
            "approvalLevel": self.sync.session.approval_level(),
        }))?;
        self.rewindable_message_ids = rewindable_message_ids.iter().copied().collect();
        let other_clients = created
            .get("attachmentCount")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        Ok(if !already_attached && other_clients > 0 {
            OpenSessionOutcome::JoinedLive
        } else {
            OpenSessionOutcome::Restored
        })
    }

    /// Workspace the attached session runs in.
    pub fn session_workspace_root(&self) -> &std::path::Path {
        &self.session_workspace_root
    }

    /// Export the daemon session's live archive (llm history, subagents, loop
    /// state) and take its stored timeline as the baseline for later pushes.
    pub fn fetch_live_chat_archive(&mut self) -> Result<ChatArchive> {
        let (archive, stored) = self.export_live_archive(&[], &[])?;
        self.recovered_presentation_sequence = self.exported_presentation_sequence;
        self.sync.events.clear();
        self.rebase_timeline(
            &stored.turns,
            archive.desktop_messages.as_deref().unwrap_or_default(),
            stored.revision,
        );
        self.apply_live_session_plan_metadata(&archive.llm_history);
        self.session_has_turn |= !archive.llm_history.is_empty();
        Ok(archive)
    }

    pub fn desktop_timeline_resync_pending(&self) -> bool {
        self.sync.desktop_timeline_resync_pending
    }

    pub fn clear_desktop_timeline_resync_pending(&mut self) {
        self.sync.desktop_timeline_resync_pending = false;
    }

    pub fn take_pending_session_title(&mut self) -> Option<String> {
        self.sync.pending_session_title.take()
    }

    /// Pull the daemon-stored timeline after another client pushed one.
    pub fn fetch_live_desktop_timeline(
        &mut self,
    ) -> Result<Option<Vec<ConversationMessageSnapshot>>> {
        let value = self.call_daemon("session.getDesktopTimeline", None)?;
        if value.is_null() {
            return Ok(None);
        }
        let result: crate::host_protocol::BridgeDesktopTimelineResult =
            serde_json::from_value(value)?;
        let snapshots = thread_timeline::resolve_projected_messages(
            result.projected_messages,
            Some(&result.timeline),
        );
        self.rebase_timeline(&result.timeline, &snapshots, result.revision);
        if snapshots.is_empty() {
            return Ok(None);
        }
        logging::log_event(&format!(
            "[daemon-runtime] fetched live desktop timeline revision={} messages={}",
            result.revision,
            snapshots.len()
        ));
        Ok(Some(snapshots))
    }

    // ------------------------------------------------------ timeline pushes

    /// Takes the stored timeline as what the daemon holds. `view` is the
    /// conversation shown for it, used when the stored turns cannot be read.
    fn rebase_timeline(
        &mut self,
        stored: &[PersistedTimelineTurn],
        view: &[ConversationMessageSnapshot],
        revision: u64,
    ) {
        let mut projected = thread_timeline::reproject_stored_timeline(stored);
        if projected.is_empty() && !stored.is_empty() {
            projected = thread_timeline::build_persisted_timeline(view);
        }
        self.timeline = TimelinePushState::from_stored(stored.len(), &projected);
        self.timeline_revision = revision;
    }

    fn mark_local_turn(&mut self) {
        self.drives_turns = true;
        self.timeline.mark_due();
    }

    /// The daemon accepted a new turn for the attached session.
    fn mark_turn_started(&mut self) {
        self.sync.is_busy_cache = true;
        self.session_has_turn = true;
        self.mark_local_turn();
    }

    /// True once a turn this client drives has settled and its timeline is
    /// still to be stored. Checked on every UI tick, so a push that failed
    /// does not count until its next trigger.
    pub fn timeline_push_due(&self) -> bool {
        self.timeline.is_due() && self.can_push_timeline()
    }

    /// True while the stored timeline lacks turns of this client, including
    /// after a failed push. Checked where a push must not be missed: before
    /// the client leaves the session and when it exits.
    pub fn timeline_push_pending(&self) -> bool {
        self.timeline.is_pending() && self.can_push_timeline()
    }

    fn can_push_timeline(&self) -> bool {
        self.session_id.is_some() && !self.sync.is_busy_cache && !self.daemon_failed
    }

    /// Stored timeline turns that precede the projected turn at `projected_index`.
    pub fn stored_timeline_turns_before(&self, projected_index: usize) -> usize {
        self.timeline.stored_turns_before(projected_index)
    }

    /// Stores the turns of `timeline` this client added or changed since the
    /// timeline was last loaded or pushed. The push stays pending when the
    /// daemon rejects it.
    pub fn push_desktop_timeline(&mut self, timeline: &[PersistedTimelineTurn]) -> Result<()> {
        if self.daemon_failed {
            self.try_reconnect(true).map_err(RpcFailure::Transport)?;
        }
        let session_id = self
            .session_id
            .clone()
            .ok_or_else(|| anyhow!("current connection has no session (host-only)"))?;
        let presentation_sequence = self.presentation_sequence;
        let client = &mut self.client;
        let daemon_failed = &mut self.daemon_failed;
        let pushed = self.timeline.push(timeline, |push| {
            let turns = push
                .turns
                .iter()
                .map(|(position, turn)| json!({ "position": position, "turn": turn }))
                .collect::<Vec<_>>();
            let result = match client.call(
                "session.pushDesktopTimeline",
                json!({
                    "sessionId": session_id,
                    "presentationSequence": presentation_sequence,
                    "turnCount": push.turn_count,
                    "turns": turns,
                }),
            ) {
                Ok(value) => value,
                Err(failure) => {
                    if failure.is_transport() {
                        *daemon_failed = true;
                    }
                    return Err(failure.into());
                }
            };
            logging::log_event(&format!(
                "[daemon-runtime] pushed desktop timeline turns={} changed={}",
                push.turn_count,
                push.turns.len()
            ));
            Ok(result.get("revision").and_then(Value::as_u64))
        })?;
        if let Some(Some(revision)) = pushed {
            self.timeline_revision = revision;
        }
        Ok(())
    }

    // ------------------------------------------------------------ transport

    fn call_raw_checked(&mut self, method: &str, params: Value) -> Result<Value> {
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
            self.try_reconnect(true).map_err(RpcFailure::Transport)?;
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
                        Value::String(self.workspace_root.to_string_lossy().into_owned()),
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

    pub(crate) fn handle_daemon_error(&mut self, err: anyhow::Error) {
        let fatal = is_transport_failure(&err);
        let summary = err.to_string();
        if fatal {
            self.daemon_failed = true;
        }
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
                if fatal {
                    format!("daemon connection failed: {}", summary)
                } else {
                    format!("daemon execution failed: {}", summary)
                },
            )));
    }

    // ------------------------------------------------- notification intake

    /// Drains every buffered daemon notification into the sync projection.
    /// Called from `poll` / `drain_events` — the TUI's existing 50ms loop.
    fn pump_notifications(&mut self) -> bool {
        let mut received = false;
        loop {
            match self.client.next_notification(Duration::ZERO) {
                Ok(Some(message)) => {
                    received = true;
                    self.handle_notification(message);
                }
                Ok(None) => break,
                Err(failure) => {
                    received = true;
                    self.handle_daemon_error(failure.into());
                    break;
                }
            }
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

    fn handle_notification(&mut self, message: Value) {
        let method = message.get("method").and_then(Value::as_str).unwrap_or("");
        let params = message.get("params").cloned().unwrap_or(Value::Null);
        let for_this_session =
            params.get("sessionId").and_then(Value::as_str) == self.session_id.as_deref();
        if for_this_session
            && matches!(method, "runtime.event" | "session.userTurnSubmitted")
            && let Some(sequence) = params.get("presentationSequence").and_then(Value::as_u64)
        {
            self.presentation_sequence = self.presentation_sequence.max(sequence);
            if sequence <= self.recovered_presentation_sequence {
                return;
            }
        }

        match method {
            "remote.confirmationRequested" => {
                self.remote_control_confirmation = Some(params);
            }
            "runtime.event" if for_this_session => {
                let event_value = params.get("event").cloned().unwrap_or(Value::Null);
                match serde_json::from_value::<BridgeRuntimeEvent>(event_value) {
                    Ok(event) => self.sync.apply_bridge_events(vec![event]),
                    Err(err) => logging::log_event(&format!(
                        "[daemon-runtime] failed to parse runtime.event: {err}"
                    )),
                }
            }
            "session.snapshot" if for_this_session => {
                match serde_json::from_value::<BridgeRuntimeSnapshot>(
                    params.get("snapshot").cloned().unwrap_or(Value::Null),
                ) {
                    Ok(snapshot) => self.sync.apply_snapshot(snapshot),
                    Err(err) => logging::log_event(&format!(
                        "[daemon-runtime] failed to parse session.snapshot: {err}"
                    )),
                }
            }
            "session.turnFinished" if for_this_session => {
                // Terminal state is also reflected in the pushed snapshot; a
                // turnFinished without a fresh snapshot still forces a resync.
                if let Err(err) = self.sync_snapshot_remote() {
                    self.handle_daemon_error(err);
                }
            }
            "session.desktopTimelineUpdated" if for_this_session => {
                // This client's own pushes and rewinds are already reflected in
                // its view; only another client's update needs a resync, which
                // the TUI applies once idle (full snapshot pull).
                let revision = params.get("revision").and_then(Value::as_u64);
                if revision.is_none_or(|revision| revision > self.timeline_revision) {
                    self.sync.desktop_timeline_resync_pending = true;
                }
            }
            "session.fileChanged" if for_this_session => {
                self.track_plan_file_change(params.get("change").unwrap_or(&Value::Null));
            }
            "workspace.trustRequested" if for_this_session => {
                self.handle_trust_request(&params);
            }
            "session.titleUpdated" if for_this_session => {
                let title = params
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_string);
                if let Some(title) = title {
                    self.sync.pending_session_title = Some(title);
                }
            }
            "session.userTurnSubmitted" if for_this_session => {
                let text = params
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                if let Some(client_turn_id) = params.get("clientTurnId").and_then(Value::as_str) {
                    if self.pending_local_client_turn_ids.remove(client_turn_id) {
                        return;
                    }
                }
                self.drives_turns = false;
                self.session_has_turn = true;
                self.sync.push_remote_user_turn(text);
            }
            "session.subagentEvents" if for_this_session => {
                if let Some(drains) = params.get("drains").and_then(Value::as_array) {
                    for drain in drains {
                        let child_session_id = drain
                            .get("sessionId")
                            .and_then(Value::as_str)
                            .unwrap_or_default();
                        if child_session_id.is_empty() {
                            continue;
                        }
                        match serde_json::from_value::<Vec<BridgeRuntimeEvent>>(
                            drain.get("events").cloned().unwrap_or(Value::Null),
                        ) {
                            Ok(events) => self
                                .sync
                                .apply_subagent_bridge_events(child_session_id, events),
                            Err(err) => logging::log_event(&format!(
                                "[daemon-runtime] failed to parse session.subagentEvents: {err}"
                            )),
                        }
                    }
                }
            }
            _ => {}
        }
        // Turns the daemon starts on its own after a turn of this client (loop
        // iterations, background task notifications) are this client's to store.
        if for_this_session && self.drives_turns && self.sync.is_busy_cache {
            self.timeline.mark_due();
        }
    }

    fn handle_trust_request(&mut self, params: &Value) {
        let request_id = params
            .get("requestId")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        if request_id.is_empty() {
            return;
        }
        let request: WorkspaceCapabilityTrustRequest =
            match serde_json::from_value(params.get("request").cloned().unwrap_or(Value::Null)) {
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

    fn sync_snapshot_remote(&mut self) -> Result<()> {
        let value = self.call_daemon("session.poll", None)?;
        let snapshot = value.get("snapshot").cloned().unwrap_or(Value::Null);
        self.sync.apply_snapshot(serde_json::from_value(snapshot)?);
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
    /// dropped, retries reconnecting with exponential backoff.
    pub fn poll(&mut self) -> bool {
        if self.daemon_failed {
            return self.try_reconnect(false).is_ok();
        }
        let mut changed = self.pump_notifications();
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

    // ------------------------------------------------------------ lifecycle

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
            self.try_reconnect(true).map_err(RpcFailure::Transport)?;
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

    /// Starts a fresh daemon session. The previous one stays in the session
    /// store, so it can be reopened later.
    pub fn start_new_session(&mut self) -> Result<()> {
        if self.daemon_failed {
            self.try_reconnect(true)?;
        }
        let loop_enabled = self.sync.session.loop_enabled();
        let agent_mode = self.plan_metadata.agent_mode().to_string();
        let mut params = json!({
            "workspaceRoot": self.workspace_root.to_string_lossy(),
            "approvalLevel": self.sync.session.approval_level(),
        });
        if agent_mode != "agent" {
            params["agentMode"] = json!(agent_mode);
        }
        self.switch_session(params)?;
        self.active_plan_path = None;
        self.plan_metadata = plan::plan_metadata_snapshot(&agent_mode, None);
        if loop_enabled {
            self.set_loop_enabled(true)?;
        }
        Ok(())
    }

    // -------------------------------------------------------------- config

    pub fn config(&self) -> &AppConfig {
        &self.config
    }

    pub fn session(&self) -> &SessionModel {
        &self.sync.session
    }

    fn apply_validated_config(&mut self, config: AppConfig, transport_changed: bool) {
        self.config = config;
        if let Err(err) = self.apply_web_tool_exposure_to_daemon() {
            self.handle_daemon_error(err);
        }
        if !transport_changed {
            return;
        }
        // The daemon re-resolves the transport from the persisted config.json.
        if let Err(err) = self.call_daemon("session.replaceConfig", None) {
            self.handle_daemon_error(err);
        }
    }

    pub fn replace_config(&mut self, config: AppConfig) {
        let transport_changed = transport_config_will_change(&self.config, &config);
        if transport_changed
            && let Err(err) =
                self.call_daemon("host.validateConfig", Some(json!({ "config": &config })))
        {
            self.sync
                .events
                .push_back(RuntimeEvent::PushMessage(ThreadMessage::new(
                    crate::view::MessageRole::Agent,
                    err.to_string(),
                )));
            return;
        }
        self.apply_validated_config(config, transport_changed);
    }

    /// Validates a non-provider config mutation before persisting it via `host.replaceConfig`,
    /// reloads the canonical config from the daemon, and applies it to the live session.
    pub fn update_config_in_daemon(
        &mut self,
        mutate: impl FnOnce(&mut AppConfig),
    ) -> Result<AppConfig> {
        let mut candidate = self.config.clone();
        mutate(&mut candidate);
        let transport_changed = transport_config_will_change(&self.config, &candidate);
        if transport_changed {
            self.call_daemon("host.validateConfig", Some(json!({ "config": &candidate })))?;
        }
        self.save_config_to_daemon(&candidate)?;
        let refreshed = self.reload_config_from_daemon()?;
        self.apply_validated_config(refreshed.clone(), transport_changed);
        Ok(refreshed)
    }

    /// Reloads the canonical config from the daemon after a `provider.*` RPC mutation
    /// and updates the live session without silently falling back to a stale local clone.
    pub fn sync_config_from_daemon(&mut self) -> Result<AppConfig> {
        let refreshed = self.reload_config_from_daemon()?;
        self.replace_config(refreshed.clone());
        Ok(refreshed)
    }

    pub(crate) fn apply_llm_client_version_from_build(&mut self) -> Result<()> {
        if self.daemon_failed {
            return Err(anyhow!("daemon is already in a failed state."));
        }
        self.set_llm_client_version(env!("CARGO_PKG_VERSION"))
    }

    pub(crate) fn apply_web_tool_exposure_to_daemon(&mut self) -> Result<()> {
        let web_fetch_enabled = crate::model_registry::resolve_cli_web_fetch_enabled(&self.config);
        self.call_daemon(
            "session.setWebToolExposure",
            Some(json!({
                "webFetchEnabled": web_fetch_enabled,
            })),
        )?;
        Ok(())
    }

    pub(crate) fn current_locale(&self) -> Option<String> {
        #[cfg(feature = "tui")]
        {
            Some(crate::locale::normalize_ui_locale(
                rust_i18n::locale().as_ref(),
            ))
        }
        #[cfg(not(feature = "tui"))]
        {
            self.config.ui_locale.clone()
        }
    }

    pub fn reload_config_from_daemon(&mut self) -> Result<AppConfig> {
        let value = self.call_rpc(RpcScope::Direct, "host.getConfig", json!({}))?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn set_llm_client_version(&mut self, client_version: &str) -> Result<()> {
        if self.daemon_failed {
            return Err(
                RpcFailure::Transport(anyhow!("daemon is already in a failed state.")).into(),
            );
        }
        self.call_raw_checked(
            "server.setLlmClientVersion",
            json!({ "clientVersion": client_version }),
        )?;
        Ok(())
    }

    // --------------------------------------------------------- metadata

    pub fn replace_plan_metadata(&mut self, metadata: PlanMetadata) {
        self.plan_metadata = metadata;
        if !self.plan_metadata.path.as_os_str().is_empty() {
            self.active_plan_path = Some(self.plan_metadata.path.clone());
        }
        if let Err(err) = self.call_daemon(
            "session.reloadHostMetadata",
            Some(json!({
                "mode": self.plan_metadata.agent_mode(),
            })),
        ) {
            self.handle_daemon_error(err);
        }
    }

    pub fn activate_skill(&mut self, skill: ActiveSkillPayload) -> Result<()> {
        self.call_daemon("session.activateSkill", Some(json!({ "skill": skill })))?;
        Ok(())
    }

    pub fn resolve_active_skill(
        &mut self,
        skill: &crate::skills::SkillEntry,
    ) -> Result<ActiveSkillPayload> {
        let value = self.call_rpc(
            RpcScope::Host,
            "host.resolveActiveSkill",
            json!({
                "skill": {
                    "id": skill.source.id,
                    "name": skill.source.name,
                    "path": skill.source.path,
                },
            }),
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn has_active_plan(&self) -> bool {
        self.active_plan_path
            .as_ref()
            .is_some_and(|path| !path.as_os_str().is_empty())
    }

    pub fn load_cli_host_metadata(&mut self, agent_mode: &str) -> Result<CliHostMetadataSnapshot> {
        let value = self.call_rpc(
            RpcScope::Host,
            "host.loadCliMetadata",
            json!({
                "agentMode": agent_mode,
                "activePlanPath": self.active_plan_path.as_ref().map(|path| path.display().to_string()),
            }),
        )?;
        let metadata: CliHostMetadataSnapshot = serde_json::from_value(value)?;
        self.plan_metadata = metadata.plan_metadata.clone();
        Ok(metadata)
    }

    pub fn load_plan_metadata(&mut self, agent_mode: &str) -> Result<PlanMetadata> {
        let value = self.call_rpc(
            RpcScope::Host,
            "host.loadPlanMetadata",
            json!({
                "agentMode": agent_mode,
                "activePlanPath": self.active_plan_path.as_ref().map(|path| path.display().to_string()),
            }),
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn list_workspace_file_reference_suggestions(
        &mut self,
        input: &str,
        cursor_chars: usize,
    ) -> Result<(Vec<String>, bool)> {
        let value = self.call_rpc(
            RpcScope::Host,
            "host.listWorkspaceFileReferenceSuggestions",
            json!({
                "input": input,
                "cursorChars": cursor_chars,
            }),
        )?;
        if value.is_null() {
            return Ok((Vec::new(), true));
        }
        let suggestions: BridgeWorkspaceFileReferenceSuggestions = serde_json::from_value(value)?;
        Ok((
            suggestions.suggestions,
            suggestions.index_ready.unwrap_or(true),
        ))
    }

    pub fn prime_workspace_file_reference_index(&mut self) -> Result<()> {
        self.call_rpc(
            RpcScope::Host,
            "host.primeWorkspaceFileReferenceIndex",
            json!({}),
        )?;
        Ok(())
    }

    pub fn write_rule_state(
        &mut self,
        enabled_overrides: std::collections::BTreeMap<String, bool>,
    ) -> Result<PathBuf> {
        let value = self.call_rpc(
            RpcScope::Host,
            "host.writeRuleState",
            json!({
                "enabledOverrides": enabled_overrides,
            }),
        )?;
        let path = value
            .as_str()
            .ok_or_else(|| anyhow!("host.writeRuleState returned an invalid value"))?;
        Ok(PathBuf::from(path))
    }

    pub fn write_skill_state(
        &mut self,
        enabled_overrides: std::collections::BTreeMap<String, bool>,
    ) -> Result<PathBuf> {
        let value = self.call_rpc(
            RpcScope::Host,
            "host.writeSkillState",
            json!({
                "enabledOverrides": enabled_overrides,
            }),
        )?;
        let path = value
            .as_str()
            .ok_or_else(|| anyhow!("host.writeSkillState returned an invalid value"))?;
        Ok(PathBuf::from(path))
    }

    pub fn reload_host_metadata(&mut self, agent_mode: &str) -> Result<()> {
        self.call_daemon(
            "session.reloadHostMetadata",
            Some(json!({ "mode": agent_mode })),
        )?;
        self.sync_snapshot_remote()?;
        Ok(())
    }

    pub fn validate_hooks(
        &mut self,
        workspace_root: Option<&str>,
    ) -> Result<crate::hooks_types::HooksValidationReport> {
        let params = match workspace_root {
            Some(root) => json!({ "workspaceRoot": root }),
            None => json!({}),
        };
        let value = self.call_rpc(RpcScope::Host, "host.validateHooks", params)?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn list_hook_entries(
        &mut self,
        workspace_root: Option<&str>,
    ) -> Result<Vec<crate::hooks_types::HookListItem>> {
        let params = match workspace_root {
            Some(root) => json!({ "workspaceRoot": root }),
            None => json!({}),
        };
        let value = self.call_rpc(RpcScope::Host, "host.listHookEntries", params)?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn save_hook_entry(
        &mut self,
        workspace_binding: Option<WorkspaceBinding>,
        request: &crate::hooks_types::SaveHookEntryRequest,
    ) -> Result<()> {
        let mut params = json!({
            "request": request,
        });
        if let Some(obj) = params.as_object_mut()
            && let Some(binding) = workspace_binding
        {
            obj.insert("workspaceBinding".to_string(), json!(binding));
        }
        self.call_rpc(RpcScope::Host, "host.saveHookEntry", params)?;
        Ok(())
    }

    pub fn check_permission(
        &mut self,
        domain: &str,
        value: &str,
        workspace_root: Option<&str>,
    ) -> Result<crate::permissions_types::PermissionCheckResult> {
        let mut params = json!({
            "domain": domain,
            "value": value,
        });
        if let Some(root) = workspace_root {
            params["workspaceRoot"] = json!(root);
        }
        let response = self.call_rpc(RpcScope::Host, "host.checkPermission", params)?;
        Ok(serde_json::from_value(response)?)
    }

    // --------------------------------------------------------- extensions

    pub fn list_extensions(&mut self) -> Result<Vec<CliExtensionEntry>> {
        let params = crate::daemon::params::compact_json(json!({
            "locale": self.current_locale(),
        }));
        let value = self.call_rpc(RpcScope::Direct, "host.listExtensions", params)?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn import_extension_archive(
        &mut self,
        archive_bytes: &[u8],
        file_name: Option<&str>,
    ) -> Result<CliExtensionEntry> {
        use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STANDARD};
        let value = self.call_rpc(
            RpcScope::Direct,
            "host.importExtension",
            crate::daemon::params::compact_json(json!({
                "archiveBase64": BASE64_STANDARD.encode(archive_bytes),
                "fileName": file_name,
            })),
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn delete_extension(&mut self, id: &str) -> Result<()> {
        self.call_rpc(
            RpcScope::Direct,
            "host.deleteExtension",
            json!({ "id": id }),
        )?;
        Ok(())
    }

    pub fn set_extension_enabled(&mut self, id: &str, enabled: bool) -> Result<()> {
        self.call_rpc(
            RpcScope::Direct,
            "host.setExtensionEnabled",
            json!({ "id": id, "enabled": enabled }),
        )?;
        Ok(())
    }

    pub fn list_marketplace_sources(&mut self) -> Result<Vec<CliMarketplaceSource>> {
        let params = crate::daemon::params::compact_json(json!({
            "locale": self.current_locale(),
        }));
        let value = self.call_rpc(RpcScope::Direct, "host.listMarketplaceSources", params)?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn add_marketplace_source(
        &mut self,
        locator: &str,
        git_ref: Option<&str>,
    ) -> Result<CliMarketplaceSource> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "host.addMarketplaceSource",
            json!({ "locator": locator, "ref": git_ref }),
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn remove_marketplace_source(&mut self, name: &str) -> Result<CliMarketplaceSource> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "host.removeMarketplaceSource",
            json!({ "name": name }),
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn list_marketplace_catalog(
        &mut self,
        source_id: &str,
    ) -> Result<CliMarketplaceCatalogResponse> {
        let params = crate::daemon::params::compact_json(json!({
            "sourceId": source_id,
            "locale": self.current_locale(),
        }));
        let value = self.call_rpc(RpcScope::Direct, "host.listMarketplaceCatalog", params)?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn install_marketplace_extension(
        &mut self,
        name: &str,
        marketplace: Option<&str>,
    ) -> Result<CliMarketplaceActionResult> {
        let params = crate::daemon::params::compact_json(json!({
            "name": name,
            "marketplace": marketplace,
            "locale": self.current_locale(),
        }));
        let value = self.call_rpc(RpcScope::Direct, "host.installMarketplaceExtension", params)?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn update_extension(&mut self, id: &str) -> Result<CliMarketplaceActionResult> {
        let params = crate::daemon::params::compact_json(json!({
            "id": id,
            "locale": self.current_locale(),
        }));
        let value = self.call_rpc(RpcScope::Direct, "host.updateExtension", params)?;
        Ok(serde_json::from_value(value)?)
    }

    // ------------------------------------------------------------ sessions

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

    // -------------------------------------------------------------- rewind

    pub fn can_rewind_message(&self, message_id: usize) -> bool {
        self.rewindable_message_ids.contains(&message_id)
    }

    pub fn list_session_todos(&mut self) -> Result<Vec<rewind::HostTodoRecord>> {
        #[derive(serde::Deserialize)]
        struct HostTodoListResponse {
            todos: Vec<rewind::HostTodoRecord>,
        }
        let session_id = self
            .session_id
            .clone()
            .ok_or_else(|| anyhow!("current connection has no session (host-only)"))?;
        let value = self.call_rpc(
            RpcScope::Direct,
            "host.listSessionTodos",
            json!({ "sessionId": session_id }),
        )?;
        let parsed: HostTodoListResponse = serde_json::from_value(value)?;
        Ok(parsed.todos)
    }

    pub fn replace_session_todos(&mut self, records: Vec<rewind::HostTodoRecord>) -> Result<()> {
        let session_id = self
            .session_id
            .clone()
            .ok_or_else(|| anyhow!("current connection has no session (host-only)"))?;
        self.call_rpc(
            RpcScope::Direct,
            "host.replaceSessionTodos",
            json!({ "sessionId": session_id, "records": records }),
        )?;
        Ok(())
    }

    /// Rewinds the session to the state before a user message. The daemon
    /// restores the changed files, the live runtime, the stored timeline and
    /// the todos itself.
    pub fn rewind_message(&mut self, message_id: usize) -> Result<RewindRestoreOutcome> {
        let result: SessionRewindResult = serde_json::from_value(
            self.call_daemon("session.rewind", Some(json!({ "messageId": message_id })))?,
        )?;
        self.rewindable_message_ids = result.rewindable_message_ids.iter().copied().collect();
        self.sync.subagent_message_cache.clear();
        let messages = thread_timeline::resolve_projected_messages(
            result.projected_messages,
            Some(&result.desktop_message_timeline),
        );
        self.rebase_timeline(
            &result.desktop_message_timeline,
            &messages,
            result.desktop_message_timeline_revision,
        );
        self.apply_live_session_plan_metadata(&result.archive.llm_history);
        self.sync_snapshot_remote()?;
        Ok(RewindRestoreOutcome {
            messages,
            todos: result.todos,
            restored: result.restored,
            skipped: result.skipped,
            warnings: result.warnings,
        })
    }

    /// `create_plan` writes the plan file the session implements next.
    fn track_plan_file_change(&mut self, change: &Value) {
        let plan_exists = change
            .get("after")
            .and_then(|after| after.get("exists"))
            .and_then(Value::as_bool)
            == Some(true);
        if change.get("toolName").and_then(Value::as_str) != Some("create_plan") || !plan_exists {
            return;
        }
        let Some(path) = change.get("resolvedPath").and_then(Value::as_str) else {
            return;
        };
        self.active_plan_path = Some(PathBuf::from(path));
        self.plan_metadata = plan::plan_metadata_snapshot(
            self.plan_metadata.agent_mode(),
            self.active_plan_path.as_deref(),
        );
    }

    // ---------------------------------------------------------------- state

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

    // ------------------------------------------------------------------ MCP

    fn mcp_call(&mut self, action: &str, params: Value) -> Result<Value> {
        if self.session_id.is_some() {
            return self.call_daemon(
                "session.mcp",
                Some(json!({ "action": action, "params": params })),
            );
        }
        // Host-only connections use the workspace-scoped shared MCP service.
        self.call_rpc(
            RpcScope::Host,
            "host.mcp",
            json!({
                "action": action,
                "params": params,
            }),
        )
    }

    pub fn read_mcp_resource_value(&mut self, server: &str, uri: &str) -> Result<Value> {
        self.mcp_call("readMcpResource", json!({ "server": server, "uri": uri }))
    }

    pub fn get_mcp_prompt_value(
        &mut self,
        server: &str,
        prompt: &str,
        args_json: Option<&str>,
    ) -> Result<Value> {
        let mut params = json!({ "server": server, "prompt": prompt });
        if let Some(args_json) = args_json {
            params["argsJson"] = Value::String(args_json.to_string());
        }
        self.mcp_call("getMcpPrompt", params)
    }

    pub fn call_mcp_tool_value(
        &mut self,
        server: &str,
        tool_name: &str,
        args_json: Option<&str>,
    ) -> Result<Value> {
        let mut params = json!({ "server": server, "tool": tool_name });
        if let Some(args_json) = args_json {
            params["argsJson"] = Value::String(args_json.to_string());
        }
        self.mcp_call("callMcpTool", params)
    }

    pub fn list_mcp_servers(&mut self) -> Result<Vec<crate::mcp_types::ManagedMcpServer>> {
        let value = self.mcp_call("listMcpServers", Value::Null)?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn inspect_mcp_server(
        &mut self,
        name: &str,
    ) -> Result<crate::mcp_types::McpServerInspection> {
        let value = self.mcp_call("inspectMcpServer", json!({ "name": name }))?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn list_mcp_tools(
        &mut self,
        name: &str,
    ) -> Result<Vec<crate::mcp_types::McpDiscoveredTool>> {
        let value = self.mcp_call("listMcpTools", json!({ "name": name }))?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn list_mcp_resources(
        &mut self,
        name: &str,
    ) -> Result<Vec<crate::mcp_types::McpDiscoveredResource>> {
        let value = self.mcp_call("listMcpResources", json!({ "name": name }))?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn list_mcp_prompts(
        &mut self,
        name: &str,
    ) -> Result<Vec<crate::mcp_types::McpDiscoveredPrompt>> {
        let value = self.mcp_call("listMcpPrompts", json!({ "name": name }))?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn list_cached_mcp_prompts(
        &mut self,
        name: &str,
    ) -> Result<Vec<crate::mcp_types::McpDiscoveredPrompt>> {
        let value = self.mcp_call("listCachedMcpPrompts", json!({ "name": name }))?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn attach_mcp_resource(&mut self, server: &str, uri: &str) -> Result<String> {
        let value = self.call_daemon(
            "session.attachMcpResource",
            Some(json!({ "server": server, "uri": uri })),
        )?;
        let label = value
            .get("label")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("session.attachMcpResource did not return label"))?
            .to_string();
        self.sync_snapshot_remote()?;
        Ok(label)
    }

    pub fn clear_pending_mcp_resources(&mut self) -> usize {
        let cleared = match self.call_daemon("session.clearPendingMcpResources", None) {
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

    pub fn apply_mcp_prompt(
        &mut self,
        server: &str,
        prompt: &str,
        args_json: Option<&str>,
        user_message: Option<&str>,
    ) -> Result<String> {
        let mut params = json!({ "server": server, "prompt": prompt });
        if let Some(args_json) = args_json {
            params["argsJson"] = Value::String(args_json.to_string());
        }
        if let Some(user_message) = user_message {
            params["userMessage"] = Value::String(user_message.to_string());
        }
        let value = self.call_daemon("session.applyMcpPrompt", Some(params))?;
        self.mark_turn_started();
        let notice = value
            .get("notice")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("session.applyMcpPrompt did not return notice"))?
            .to_string();
        Ok(notice)
    }

    pub fn add_mcp_server(
        &mut self,
        scope: crate::mcp::McpScope,
        name: &str,
        config: crate::mcp::McpServerConfig,
    ) -> Result<PathBuf> {
        let scope = match scope {
            crate::mcp::McpScope::User => "user",
            crate::mcp::McpScope::Workspace => "workspace",
        };
        let value = self.mcp_call(
            "addMcpServer",
            json!({ "scope": scope, "name": name, "config": config }),
        )?;
        let path = value
            .get("path")
            .and_then(Value::as_str)
            .map(PathBuf::from)
            .ok_or_else(|| anyhow!("addMcpServer did not return a path"))?;
        Ok(path)
    }

    pub fn initialize_mcp_config(&mut self, force: bool, config: Value) -> Result<PathBuf> {
        let value = self.mcp_call(
            "initializeMcpConfig",
            json!({ "scope": "user", "force": force, "config": config }),
        )?;
        value
            .get("path")
            .and_then(Value::as_str)
            .map(PathBuf::from)
            .ok_or_else(|| anyhow!("initializeMcpConfig did not return a path"))
    }

    pub fn set_mcp_server_enabled(&mut self, name: &str, enabled: bool) -> Result<PathBuf> {
        let value = self.mcp_call(
            "setMcpServerEnabled",
            json!({ "name": name, "enabled": enabled }),
        )?;
        value
            .get("path")
            .and_then(Value::as_str)
            .map(PathBuf::from)
            .ok_or_else(|| anyhow!("setMcpServerEnabled did not return a path"))
    }

    // --------------------------------------------------------- provider.*

    pub fn provider_list_catalog(
        &mut self,
        locale: Option<&str>,
    ) -> Result<crate::host_protocol::ProviderListCatalogResponse> {
        let effective_locale = locale.map(str::to_string).or_else(|| self.current_locale());
        let params = crate::daemon::params::compact_json(json!({ "locale": effective_locale }));
        let value = self.call_rpc(RpcScope::Direct, "provider.listCatalog", params)?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_list_instances(
        &mut self,
        locale: Option<&str>,
    ) -> Result<crate::host_protocol::ProviderListInstancesResponse> {
        let effective_locale = locale.map(str::to_string).or_else(|| self.current_locale());
        let params = crate::daemon::params::compact_json(json!({ "locale": effective_locale }));
        let value = self.call_rpc(RpcScope::Direct, "provider.listInstances", params)?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_connect(
        &mut self,
        request: &crate::host_protocol::ProviderConnectRequest,
    ) -> Result<crate::host_protocol::ProviderConnectResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.connect",
            serde_json::to_value(request)?,
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_update_instance(
        &mut self,
        request: &crate::host_protocol::ProviderUpdateInstanceRequest,
    ) -> Result<crate::host_protocol::ProviderUpdateInstanceResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.updateInstance",
            serde_json::to_value(request)?,
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_models_list(
        &mut self,
        instance_id: &str,
    ) -> Result<crate::host_protocol::ProviderModelsListResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.models.list",
            json!({ "instanceId": instance_id }),
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_models_refresh(
        &mut self,
        instance_id: &str,
        force: bool,
    ) -> Result<crate::host_protocol::ProviderModelsRefreshResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.models.refresh",
            json!({ "instanceId": instance_id, "force": force }),
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_models_add(
        &mut self,
        request: &crate::host_protocol::ProviderModelsAddRequest,
    ) -> Result<crate::host_protocol::ProviderModelsAddResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.models.add",
            serde_json::to_value(request)?,
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_models_remove(
        &mut self,
        instance_id: &str,
        model_name: &str,
    ) -> Result<crate::host_protocol::ProviderModelsRemoveResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.models.remove",
            json!({ "instanceId": instance_id, "modelName": model_name }),
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_models_update(
        &mut self,
        request: &crate::host_protocol::ProviderModelsUpdateRequest,
    ) -> Result<crate::host_protocol::ProviderModelsUpdateResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.models.update",
            serde_json::to_value(request)?,
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_auth_begin(
        &mut self,
        request: &crate::host_protocol::ProviderAuthBeginRequest,
    ) -> Result<crate::host_protocol::ProviderAuthBeginResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.auth.begin",
            serde_json::to_value(request)?,
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_auth_poll(
        &mut self,
        request: &crate::host_protocol::ProviderAuthPollRequest,
    ) -> Result<crate::host_protocol::ProviderAuthPollResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.auth.poll",
            serde_json::to_value(request)?,
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_auth_cancel(
        &mut self,
        session_id: &str,
    ) -> Result<crate::host_protocol::ProviderAuthCancelResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.auth.cancel",
            json!({ "sessionId": session_id }),
        )?;
        Ok(serde_json::from_value(value)?)
    }

    /// Truncates an archive at an assistant message (stateless on the daemon).
    pub fn fork_archive(
        &mut self,
        archive: &ChatArchive,
        desktop_messages: &[ConversationMessageSnapshot],
        anchor_index: usize,
    ) -> Result<ChatArchive> {
        let response = self.call_rpc(
            RpcScope::Direct,
            "session.fork",
            json!({
                "archive": chat_archive_to_bridge_json(archive),
                "desktopMessages": desktop_messages,
                "anchorIndex": anchor_index,
            }),
        )?;
        let archive: BridgeChatArchive = serde_json::from_value(response["archive"].clone())?;
        let desktop_messages: Vec<ConversationMessageSnapshot> =
            serde_json::from_value(response["desktopMessages"].clone())?;
        let mut forked = chat_archive_from_bridge(archive);
        forked.desktop_messages = Some(desktop_messages);
        Ok(forked)
    }

    /// Stores a forked archive as a new session in the workspace of the
    /// attached session and returns its list item.
    pub fn import_forked_session(
        &mut self,
        title: &str,
        archive: &ChatArchive,
    ) -> Result<ThreadSessionListItem> {
        let mut archive = chat_archive_to_bridge_json(archive);
        let timeline = archive
            .as_object_mut()
            .and_then(|fields| fields.remove("desktopMessageTimeline"))
            .unwrap_or_else(|| json!([]));
        let value = self.call_rpc(
            RpcScope::Direct,
            "session.importStored",
            json!({
                "workspaceRoot": self.session_workspace_root.to_string_lossy(),
                "title": title,
                "archive": archive,
                "desktopMessageTimeline": timeline,
                "sourceSessionId": self.session_id,
            }),
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn read_mcp_config(&mut self) -> Result<crate::mcp::LoadedMcpConfig> {
        let value = self.mcp_call("readMcpConfig", Value::Null)?;
        Ok(crate::mcp::LoadedMcpConfig {
            user_path: crate::mcp::user_mcp_config_path(),
            workspace_path: crate::mcp::workspace_mcp_config_path(&self.workspace_root),
            config: crate::mcp::parse_shared_config(value["merged"].clone())?,
        })
    }

    pub fn execute_mcp_tool(
        &mut self,
        server: &str,
        tool_name: &str,
        args_json: Option<&str>,
    ) -> Result<()> {
        let mut inner = json!({ "server": server, "tool": tool_name });
        if let Some(args_json) = args_json {
            inner["argsJson"] = Value::String(args_json.to_string());
        }
        let value = self.mcp_call("startManualMcpTool", inner)?;
        self.handle_manual_tool_command_bridge_response(&value)?;
        Ok(())
    }

    pub fn mcp_status_snapshot(&mut self) -> McpStatusSnapshot {
        match self.mcp_call("mcpStatusSnapshot", Value::Null) {
            Ok(value) => serde_json::from_value(value).unwrap_or_default(),
            Err(err) => {
                logging::log_event(&format!(
                    "[daemon-runtime] read mcpStatusSnapshot failed: {}",
                    err
                ));
                McpStatusSnapshot::default()
            }
        }
    }

    // -------------------------------------------------------------- export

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

    fn export_live_archive(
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

    /// Leaves the daemon session when the client exits; a session that never
    /// received a turn is dropped from the store. Best effort.
    pub fn close_session(&mut self) {
        if self.daemon_failed {
            return;
        }
        self.deny_all_pending_workspace_trust_requests();
        let Some(session_id) = self.session_id.take() else {
            return;
        };
        self.release_session(&session_id);
        self.client.close();
    }
}

fn chat_archive_from_bridge(archive: BridgeChatArchive) -> ChatArchive {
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

#[cfg(test)]
impl DaemonRuntime {
    pub(crate) fn test_over_client(client: DaemonClient, session_id: &str) -> Self {
        let workspace = PathBuf::from("/workspace");
        Self {
            client,
            session_id: Some(session_id.to_string()),
            config: AppConfig::default(),
            session_workspace_root: workspace.clone(),
            workspace_root: workspace,
            remote_control_confirmation: None,
            sync: RuntimeSyncState::new(),
            rewindable_message_ids: HashSet::new(),
            plan_metadata: bootstrap_plan_metadata(),
            active_plan_path: None,
            daemon_failed: false,
            last_reconnect_attempt: None,
            reconnect_backoff: INITIAL_RECONNECT_BACKOFF,
            interactive_workspace_trust: false,
            pending_workspace_trust_requests: VecDeque::new(),
            pending_session_start_rpc_id: None,
            pending_local_client_turn_ids: HashSet::new(),
            recovered_presentation_sequence: 0,
            exported_presentation_sequence: 0,
            presentation_sequence: 0,
            timeline: TimelinePushState::default(),
            timeline_revision: 0,
            drives_turns: false,
            session_has_turn: false,
            manual_tool_command_pending: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::ws::test_support::{
        SERVER_OPCODE_CLOSE, SERVER_OPCODE_TEXT, accept_ws_handshake, read_client_frame,
        write_server_frame,
    };
    use serde_json::json;
    use std::net::TcpListener;
    use std::thread;

    fn test_runtime_over_client(client: DaemonClient, session_id: &str) -> DaemonRuntime {
        DaemonRuntime::test_over_client(client, session_id)
    }

    fn minimal_snapshot_json() -> Value {
        json!({
            "pendingUserTurn": null,
            "pendingImagePaths": [],
            "pendingMcpResources": [],
            "pendingAuxState": null,
            "hasPendingApproval": false,
            "hasPendingManualApproval": false,
            "hasPendingQuestions": false,
            "currentPendingApproval": null,
            "childSessions": [],
            "currentPendingQuestions": null,
            "isBusy": false,
            "loopEnabled": false,
            "approvalLevel": "default",
            "backgroundToolStatus": null
        })
    }

    #[test]
    fn interactive_session_start_queues_trust_request_and_completes_after_reply() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();

        let server = thread::spawn(move || -> String {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();

            let mut start_id: Option<u64> = None;
            let mut recorded_decision: Option<String> = None;
            loop {
                let frame = read_client_frame(&mut socket).unwrap();
                if frame.opcode == SERVER_OPCODE_CLOSE {
                    break;
                }
                assert_eq!(frame.opcode, SERVER_OPCODE_TEXT);
                let req: Value = serde_json::from_slice(&frame.payload).unwrap();
                let id = req["id"].as_u64().unwrap();
                match req["method"].as_str().unwrap_or("") {
                    "session.runSessionStart" => {
                        start_id = Some(id);
                        // Daemon broadcasts workspace.trustRequested while session.runSessionStart is awaiting.
                        let trust_notification = json!({
                            "jsonrpc": "2.0",
                            "method": "workspace.trustRequested",
                            "params": {
                                "sessionId": "sess-1",
                                "requestId": "trust-req-1",
                                "request": {
                                    "workspaceRoot": "/workspace",
                                    "contentHash": "abc123",
                                    "hashChanged": false,
                                    "hooks": [{
                                        "event": "SessionStart",
                                        "command": "echo hi",
                                        "resolvedPath": "/workspace/.spirit/hooks.json"
                                    }]
                                }
                            }
                        })
                        .to_string();
                        write_server_frame(
                            &mut socket,
                            SERVER_OPCODE_TEXT,
                            trust_notification.as_bytes(),
                            true,
                        )
                        .unwrap();
                    }
                    "session.takeCompletedManualToolCommandResult" => {
                        let resp = json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": null
                        })
                        .to_string();
                        write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true)
                            .unwrap();
                    }
                    "session.replyWorkspaceCapabilityTrust" => {
                        recorded_decision = req["params"]["decision"].as_str().map(str::to_string);
                        let reply_resp =
                            json!({ "jsonrpc": "2.0", "id": id, "result": { "ok": true } })
                                .to_string();
                        write_server_frame(
                            &mut socket,
                            SERVER_OPCODE_TEXT,
                            reply_resp.as_bytes(),
                            true,
                        )
                        .unwrap();
                        if let Some(pending_start_id) = start_id.take() {
                            let start_resp = json!({
                                "jsonrpc": "2.0",
                                "id": pending_start_id,
                                "result": { "ok": true }
                            })
                            .to_string();
                            write_server_frame(
                                &mut socket,
                                SERVER_OPCODE_TEXT,
                                start_resp.as_bytes(),
                                true,
                            )
                            .unwrap();
                        }
                    }
                    "session.poll" => {
                        let poll_resp = json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": { "snapshot": minimal_snapshot_json() }
                        })
                        .to_string();
                        write_server_frame(
                            &mut socket,
                            SERVER_OPCODE_TEXT,
                            poll_resp.as_bytes(),
                            true,
                        )
                        .unwrap();
                    }
                    other => panic!("unexpected RPC method: {other}"),
                }
            }
            recorded_decision.expect("expected trust decision")
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "sess-1");
        runtime.set_interactive_workspace_trust(true);
        runtime.start_session_start("startup").unwrap();

        // Outer event loop polls until the trust request arrives (never blocking inside a raw-pointer callback).
        let mut pending = None;
        for _ in 0..40 {
            runtime.poll();
            if let Some(req) = runtime.take_pending_workspace_trust_request() {
                pending = Some(req);
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        let pending = pending.expect("interactive trust request should be queued");
        assert_eq!(pending.request_id, "trust-req-1");
        assert_eq!(pending.request.hooks.len(), 1);

        runtime.reply_workspace_capability_trust(
            &pending.request_id,
            WorkspaceCapabilityTrustDecision::AllowOnce,
        );
        for _ in 0..40 {
            runtime.poll();
            if runtime.pending_session_start_rpc_id.is_none() {
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        assert!(runtime.pending_session_start_rpc_id.is_none());
        assert!(!runtime.daemon_failed);
        runtime.client.close();

        assert_eq!(server.join().unwrap(), "allowOnce");
    }

    #[test]
    fn noninteractive_run_session_start_auto_denies_trust_request_without_blocking() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();

        let server = thread::spawn(move || -> String {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();

            let start_frame = read_client_frame(&mut socket).unwrap();
            let start_req: Value = serde_json::from_slice(&start_frame.payload).unwrap();
            let start_id = start_req["id"].as_u64().unwrap();

            let trust_notification = json!({
                "jsonrpc": "2.0",
                "method": "workspace.trustRequested",
                "params": {
                    "sessionId": "sess-2",
                    "requestId": "trust-req-2",
                    "request": {
                        "workspaceRoot": "/workspace",
                        "contentHash": "def456",
                        "hashChanged": true,
                        "hooks": []
                    }
                }
            })
            .to_string();
            write_server_frame(
                &mut socket,
                SERVER_OPCODE_TEXT,
                trust_notification.as_bytes(),
                true,
            )
            .unwrap();

            let reply_frame = read_client_frame(&mut socket).unwrap();
            let reply_req: Value = serde_json::from_slice(&reply_frame.payload).unwrap();
            assert_eq!(reply_req["method"], "session.replyWorkspaceCapabilityTrust");
            let decision = reply_req["params"]["decision"]
                .as_str()
                .unwrap()
                .to_string();

            for resp in [
                json!({ "jsonrpc": "2.0", "id": reply_req["id"], "result": { "ok": true } }),
                json!({ "jsonrpc": "2.0", "id": start_id, "result": { "ok": true } }),
            ] {
                let text = resp.to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, text.as_bytes(), true).unwrap();
            }

            let poll_frame = read_client_frame(&mut socket).unwrap();
            let poll_req: Value = serde_json::from_slice(&poll_frame.payload).unwrap();
            let poll_resp = json!({
                "jsonrpc": "2.0",
                "id": poll_req["id"],
                "result": { "snapshot": minimal_snapshot_json() }
            })
            .to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, poll_resp.as_bytes(), true)
                .unwrap();

            let _ = read_client_frame(&mut socket);
            decision
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "sess-2");
        runtime.run_session_start("startup").unwrap();
        runtime.client.close();

        assert_eq!(server.join().unwrap(), "deny");
    }

    #[test]
    fn session_start_rpc_error_does_not_mark_daemon_failed() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();

        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();

            loop {
                let frame = read_client_frame(&mut socket).unwrap();
                if frame.opcode == SERVER_OPCODE_CLOSE {
                    break;
                }
                let req: Value = serde_json::from_slice(&frame.payload).unwrap();
                let id = req["id"].as_u64().unwrap();
                let resp = match req["method"].as_str().unwrap_or("") {
                    "session.runSessionStart" => json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "error": { "code": -32000, "message": "hook script exited with code 1" }
                    }),
                    "session.takeCompletedManualToolCommandResult" => json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": null
                    }),
                    other => panic!("unexpected RPC method: {other}"),
                }
                .to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
            }
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "sess-err");
        runtime.set_interactive_workspace_trust(true);
        runtime.start_session_start("startup").unwrap();

        for _ in 0..40 {
            runtime.poll();
            if runtime.pending_session_start_rpc_id.is_none() {
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }

        assert!(runtime.pending_session_start_rpc_id.is_none());
        assert!(
            !runtime.daemon_failed,
            "a regular session.runSessionStart RPC failure must not kill the daemon connection"
        );
        runtime.client.close();
        server.join().unwrap();
    }

    #[test]
    fn extension_and_provider_rpcs_send_locale_and_web_fetch_enabled() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();

        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();

            let mut recorded = Vec::new();
            loop {
                let frame = read_client_frame(&mut socket).unwrap();
                if frame.opcode == SERVER_OPCODE_CLOSE {
                    break;
                }
                let req: Value = serde_json::from_slice(&frame.payload).unwrap();
                let id = req["id"].as_u64().unwrap();
                let method = req["method"].as_str().unwrap_or("").to_string();
                let params = req["params"].clone();
                recorded.push((method.clone(), params));

                let result = match method.as_str() {
                    "host.listExtensions" => json!([]),
                    "provider.listCatalog" => json!({ "items": [] }),
                    "provider.listInstances" => json!({ "instances": [] }),
                    "session.setWebToolExposure" => json!({ "ok": true }),
                    other => panic!("unexpected RPC method: {other}"),
                };
                let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
            }
            recorded
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "sess-provider");

        assert!(runtime.list_extensions().unwrap().is_empty());
        assert!(
            runtime
                .provider_list_catalog(Some("zh-Hans-CN"))
                .unwrap()
                .items
                .is_empty()
        );
        assert!(
            runtime
                .provider_list_instances(Some("ja"))
                .unwrap()
                .instances
                .is_empty()
        );
        runtime.apply_web_tool_exposure_to_daemon().unwrap();
        runtime.client.close();

        let recorded = server.join().unwrap();
        assert_eq!(recorded.len(), 4);
        assert!(
            recorded[0].1["locale"]
                .as_str()
                .is_some_and(|locale| !locale.is_empty())
        );
        assert_eq!(recorded[1].1["locale"], "zh-Hans-CN");
        assert_eq!(recorded[2].1["locale"], "ja");
        assert_eq!(recorded[3].1["webFetchEnabled"], true);
    }

    #[test]
    fn reconnect_with_client_recovers_from_failed_state_and_reattaches_session() {
        let listener1 = TcpListener::bind("127.0.0.1:0").unwrap();
        let port1 = listener1.local_addr().unwrap().port();
        let server1 = thread::spawn(move || {
            let (mut socket, _) = listener1.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            // Immediately drop connection to simulate daemon crash / socket loss.
            drop(socket);
        });

        let client1 = DaemonClient::connect("127.0.0.1", port1, "token").unwrap();
        let mut runtime = test_runtime_over_client(client1, "sess-recover");
        // Attempt an RPC on the dead socket -> transitions into daemon_failed.
        let err = runtime.call_host_rpc("host.getConfig", json!({}));
        assert!(err.is_err());
        assert!(runtime.daemon_failed);
        server1.join().unwrap();

        // Bring up a fresh mock daemon listener and reconnect.
        let listener2 = TcpListener::bind("127.0.0.1:0").unwrap();
        let port2 = listener2.local_addr().unwrap().port();
        let server2 = thread::spawn(move || {
            let (mut socket, _) = listener2.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let mut methods = Vec::new();
            loop {
                let frame = read_client_frame(&mut socket).unwrap();
                if frame.opcode == SERVER_OPCODE_CLOSE {
                    break;
                }
                let req: Value = serde_json::from_slice(&frame.payload).unwrap();
                let id = req["id"].as_u64().unwrap();
                let method = req["method"].as_str().unwrap_or("").to_string();
                methods.push((method.clone(), req["params"].clone()));
                let result = match method.as_str() {
                    "server.setLlmClientVersion" => json!({ "ok": true }),
                    "session.create" => {
                        json!({ "sessionId": "sess-recover", "workspaceRoot": "/workspace" })
                    }
                    "session.attach" => json!({ "snapshot": minimal_snapshot_json() }),
                    "session.listStored" => json!([]),
                    other => panic!("unexpected RPC method: {other}"),
                };
                let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
            }
            methods
        });

        let client2 = DaemonClient::connect("127.0.0.1", port2, "token").unwrap();
        runtime
            .reconnect_with_client(client2)
            .expect("reconnect should succeed");
        assert!(!runtime.daemon_failed);
        assert_eq!(runtime.session_id.as_deref(), Some("sess-recover"));
        assert!(runtime.sync.desktop_timeline_resync_pending);
        assert!(runtime.list_stored_sessions().unwrap().is_empty());
        runtime.client.close();

        let methods = server2.join().unwrap();
        let names: Vec<&str> = methods.iter().map(|(m, _)| m.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "server.setLlmClientVersion",
                "session.create",
                "session.attach",
                "session.listStored"
            ]
        );
        assert_eq!(methods[1].1["sessionId"], "sess-recover");
    }

    #[test]
    fn call_host_rpc_preserves_target_session_id_for_load_stored() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let frame = read_client_frame(&mut socket).unwrap();
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let requested_sid = req["params"]["sessionId"].as_str().unwrap().to_string();
            let resp = json!({ "jsonrpc": "2.0", "id": id, "result": { "ok": true } }).to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
            let _ = read_client_frame(&mut socket);
            requested_sid
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "active-session-id");
        let _ = runtime
            .call_host_rpc(
                "session.loadStored",
                json!({ "sessionId": "other-stored-session" }),
            )
            .unwrap();
        runtime.client.close();

        assert_eq!(server.join().unwrap(), "other-stored-session");
    }

    #[test]
    fn reconnect_backoff_doubles_and_caps_at_max() {
        let mut backoff = INITIAL_RECONNECT_BACKOFF;
        assert_eq!(backoff, Duration::from_millis(250));
        backoff = DaemonRuntime::next_reconnect_backoff(backoff);
        assert_eq!(backoff, Duration::from_millis(500));
        backoff = DaemonRuntime::next_reconnect_backoff(backoff);
        assert_eq!(backoff, Duration::from_secs(1));
        backoff = DaemonRuntime::next_reconnect_backoff(backoff);
        assert_eq!(backoff, Duration::from_secs(2));
        backoff = DaemonRuntime::next_reconnect_backoff(backoff);
        assert_eq!(backoff, Duration::from_secs(4));
        backoff = DaemonRuntime::next_reconnect_backoff(backoff);
        assert_eq!(backoff, MAX_RECONNECT_BACKOFF);
        assert_eq!(
            DaemonRuntime::next_reconnect_backoff(backoff),
            MAX_RECONNECT_BACKOFF
        );
    }

    #[test]
    fn runtime_event_notifications_set_wake_flag_and_deliver_text_deltas() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();

            for note in [
                json!({
                    "jsonrpc": "2.0",
                    "method": "runtime.event",
                    "params": {
                        "sessionId": "sess-stream",
                        "event": { "kind": "assistant-chunk", "text": "Hello " }
                    }
                }),
                json!({
                    "jsonrpc": "2.0",
                    "method": "runtime.event",
                    "params": {
                        "sessionId": "sess-stream",
                        "event": { "kind": "assistant-chunk", "text": "world!" }
                    }
                }),
                json!({
                    "jsonrpc": "2.0",
                    "method": "runtime.event",
                    "params": {
                        "sessionId": "other-session",
                        "event": { "kind": "assistant-chunk", "text": "ignored" }
                    }
                }),
            ] {
                let text = note.to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, text.as_bytes(), true).unwrap();
            }
            let _ = read_client_frame(&mut socket);
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "sess-stream");

        let mut received = String::new();
        for _ in 0..40 {
            if runtime.has_pending_activity() {
                runtime.poll();
                for event in runtime.drain_events() {
                    if let RuntimeEvent::AssistantChunk(delta) = event {
                        received.push_str(&delta);
                    }
                }
                if received == "Hello world!" {
                    break;
                }
            }
            thread::sleep(Duration::from_millis(5));
        }

        assert_eq!(received, "Hello world!");
        runtime.client.close();
        server.join().unwrap();
    }

    #[test]
    fn snapshot_notification_syncs_busy_mode_approval_and_loop_state() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();

            let mut snap = minimal_snapshot_json();
            snap["isBusy"] = json!(true);
            snap["loopEnabled"] = json!(true);
            snap["approvalLevel"] = json!("bypass-approval");
            snap["agentMode"] = json!("plan");
            snap["pendingImagePaths"] = json!(["/tmp/a.png"]);
            let note = json!({
                "jsonrpc": "2.0",
                "method": "session.snapshot",
                "params": {
                    "sessionId": "sess-snap",
                    "snapshot": snap
                }
            })
            .to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, note.as_bytes(), true).unwrap();
            let _ = read_client_frame(&mut socket);
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "sess-snap");
        for _ in 0..40 {
            runtime.poll();
            if runtime.is_busy() {
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        assert!(runtime.is_busy());
        assert!(runtime.loop_enabled());
        assert_eq!(runtime.approval_level(), ApprovalLevel::BypassApproval);
        assert_eq!(runtime.session().pending_image_paths(), &["/tmp/a.png"]);
        runtime.client.close();
        server.join().unwrap();
    }

    #[test]
    fn remote_confirmation_notification_is_captured_and_cleared_once() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();

            let note = json!({
                "jsonrpc": "2.0",
                "method": "remote.confirmationRequested",
                "params": {
                    "pairingId": "pair-42",
                    "deviceName": "Laptop"
                }
            })
            .to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, note.as_bytes(), true).unwrap();
            let _ = read_client_frame(&mut socket);
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "sess-remote");
        let mut captured = None;
        for _ in 0..40 {
            runtime.poll();
            if let Some(value) = runtime.take_remote_control_confirmation() {
                captured = Some(value);
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        let captured = captured.expect("confirmation notification should arrive");
        assert_eq!(captured["pairingId"], "pair-42");
        assert!(runtime.take_remote_control_confirmation().is_none());
        runtime.client.close();
        server.join().unwrap();
    }

    #[test]
    fn desktop_timeline_updated_notification_marks_resync_when_revision_advances() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();

            let note = json!({
                "jsonrpc": "2.0",
                "method": "session.desktopTimelineUpdated",
                "params": {
                    "sessionId": "sess-tl",
                    "revision": 7
                }
            })
            .to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, note.as_bytes(), true).unwrap();
            let _ = read_client_frame(&mut socket);
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "sess-tl");
        assert!(!runtime.desktop_timeline_resync_pending());
        for _ in 0..40 {
            runtime.poll();
            if runtime.desktop_timeline_resync_pending() {
                assert_eq!(runtime.timeline_revision, 0);
                runtime.client.close();
                server.join().unwrap();
                return;
            }
            thread::sleep(Duration::from_millis(5));
        }
        panic!("desktopTimelineUpdated notification was not observed");
    }

    #[test]
    fn save_config_and_load_stored_session_reuse_active_daemon_connection() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let mut seen = Vec::new();
            loop {
                let frame = read_client_frame(&mut socket).unwrap();
                if frame.opcode == SERVER_OPCODE_CLOSE {
                    break;
                }
                let req: Value = serde_json::from_slice(&frame.payload).unwrap();
                let id = req["id"].as_u64().unwrap();
                let method = req["method"].as_str().unwrap_or("").to_string();
                seen.push(method.clone());
                let result = match method.as_str() {
                    "host.replaceConfig" => json!({ "ok": true }),
                    "session.loadStored" => json!({
                        "sessionId": "stored-1",
                        "displayName": "Saved Thread",
                        "titleSource": "manual",
                        "workspaceRoot": "/workspace",
                        "modifiedAtUnixMs": 1_700_000_000_000u64,
                        "llmHistory": [],
                        "projectedMessages": [
                            { "id": 1, "role": "user", "content": "hi", "pending": false }
                        ],
                        "desktopMessageTimeline": [],
                        "desktopMessageTimelineRevision": 2
                    }),
                    other => panic!("unexpected RPC method: {other}"),
                };
                let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
            }
            seen
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "sess-reuse");
        runtime
            .save_config_to_daemon(&AppConfig::default())
            .unwrap();
        let loaded = runtime.load_stored_session("stored-1").unwrap();
        assert_eq!(loaded.session.session_id, "stored-1");
        assert_eq!(loaded.session.display_name, "Saved Thread");
        assert_eq!(loaded.archive.messages.len(), 1);
        assert_eq!(loaded.archive.messages[0].1, "hi");
        assert_eq!(
            loaded
                .archive
                .desktop_messages
                .as_ref()
                .map(|m| m[0].content.as_str()),
            Some("hi")
        );
        runtime.client.close();

        assert_eq!(
            server.join().unwrap(),
            vec!["host.replaceConfig", "session.loadStored"]
        );
    }

    #[test]
    fn poll_when_idle_issues_zero_rpcs_over_websocket() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let frame = read_client_frame(&mut socket).unwrap();
            frame.opcode
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "sess-idle");
        for _ in 0..10 {
            runtime.poll();
        }
        assert!(!runtime.has_pending_activity());
        runtime.client.close();
        assert_eq!(server.join().unwrap(), SERVER_OPCODE_CLOSE);
    }

    #[test]
    fn call_host_rpc_injects_workspace_root_without_overwriting_explicit_one() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let mut roots = Vec::new();
            for _ in 0..2 {
                let frame = read_client_frame(&mut socket).unwrap();
                let req: Value = serde_json::from_slice(&frame.payload).unwrap();
                roots.push(req["params"]["workspaceRoot"].as_str().unwrap().to_string());
                let resp = json!({ "jsonrpc": "2.0", "id": req["id"], "result": { "ok": true } })
                    .to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
            }
            let _ = read_client_frame(&mut socket);
            roots
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "sess-wsroot");
        runtime.call_host_rpc("host.gitStatus", json!({})).unwrap();
        runtime
            .call_host_rpc("host.gitStatus", json!({ "workspaceRoot": "/custom/repo" }))
            .unwrap();
        runtime.client.close();

        assert_eq!(server.join().unwrap(), vec!["/workspace", "/custom/repo"]);
    }

    #[test]
    fn manual_tool_command_pending_and_queued_trust_do_not_trigger_has_pending_activity() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let _ = read_client_frame(&mut socket);
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "sess-activity");
        assert!(!runtime.has_pending_activity());
        assert!(!runtime.has_pending_manual_tool_command());

        runtime.manual_tool_command_pending = true;
        assert!(
            !runtime.has_pending_activity(),
            "manual_tool_command_pending must not starve TUI input via has_pending_activity()"
        );
        assert!(runtime.has_pending_manual_tool_command());

        runtime.pending_workspace_trust_requests.push_back(
            PendingWorkspaceCapabilityTrustRequest {
                request_id: "trust-queued".to_string(),
                request: WorkspaceCapabilityTrustRequest {
                    workspace_root: "/workspace".to_string(),
                    content_hash: "hash".to_string(),
                    hash_changed: false,
                    hooks: Vec::new(),
                },
            },
        );
        assert!(
            !runtime.has_pending_activity(),
            "queued workspace trust requests must not spin has_pending_activity()"
        );

        runtime.client.close();
        server.join().unwrap();
    }

    #[test]
    fn continue_pending_manual_tool_approval_clears_pending_and_emits_result() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();

            let mut methods = Vec::new();
            loop {
                let frame = read_client_frame(&mut socket).unwrap();
                if frame.opcode == SERVER_OPCODE_CLOSE {
                    break;
                }
                let req: Value = serde_json::from_slice(&frame.payload).unwrap();
                let id = req["id"].as_u64().unwrap();
                let method = req["method"].as_str().unwrap_or("").to_string();
                methods.push(method.clone());

                let result = match method.as_str() {
                    "session.startManualToolCommand" => json!({
                        "result": {
                            "kind": "requires-approval",
                            "approval": {
                                "requestId": "req-manual-1",
                                "toolName": "bash",
                                "request": { "command": "echo hi" },
                                "prompt": { "kind": "hook", "message": "Run echo hi?" }
                            }
                        },
                        "snapshot": minimal_snapshot_json()
                    }),
                    "session.continuePendingManualToolApproval" => json!({
                        "result": {
                            "kind": "denied",
                            "request": { "command": "echo hi" },
                            "toolName": "bash",
                            "message": "Manual tool call was denied."
                        },
                        "snapshot": minimal_snapshot_json()
                    }),
                    other => panic!("unexpected RPC method: {other}"),
                };
                let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
            }
            methods
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "sess-manual");

        runtime.execute_manual_tool_command("!echo hi");
        assert!(runtime.has_pending_manual_tool_command());
        assert!(!runtime.has_pending_activity());

        runtime.sync.pending_approval_kind = Some(crate::runtime_sync::PendingApprovalKind::Manual);
        runtime.sync.current_pending_approval = Some(crate::host_protocol::BridgePendingApproval {
            request_id: Some("req-manual-1".to_string()),
            prompt: crate::host_protocol::BridgeToolApprovalPrompt::Hook {
                message: Some("Run echo hi?".to_string()),
            },
            request: json!({ "command": "echo hi" }),
            remember_target: None,
            tool_call_id: None,
            tool_name: "bash".to_string(),
            subagent_session_id: None,
            subagent_title: None,
        });

        runtime.respond_to_pending_tool_approval("n");
        assert!(
            !runtime.has_pending_manual_tool_command(),
            "denying manual tool approval must clear manual_tool_command_pending"
        );
        let events = runtime.drain_events();
        assert!(
            events.iter().any(|event| matches!(
                event,
                RuntimeEvent::PushMessage(msg) if msg.content.contains("Manual tool call was denied.")
            )),
            "expected denied manual tool result message to be emitted"
        );

        runtime.client.close();
        assert_eq!(
            server.join().unwrap(),
            vec![
                "session.startManualToolCommand",
                "session.continuePendingManualToolApproval"
            ]
        );
    }

    #[test]
    fn reconnect_with_client_preserves_failed_state_and_backoff_on_reattach_error() {
        let listener1 = TcpListener::bind("127.0.0.1:0").unwrap();
        let port1 = listener1.local_addr().unwrap().port();
        let server1 = thread::spawn(move || {
            let (mut socket, _) = listener1.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let _ = read_client_frame(&mut socket);
        });

        let client1 = DaemonClient::connect("127.0.0.1", port1, "token").unwrap();
        let mut runtime = test_runtime_over_client(client1, "sess-backoff");
        let attempt_time = Instant::now();
        runtime.daemon_failed = true;
        runtime.last_reconnect_attempt = Some(attempt_time);
        runtime.reconnect_backoff = Duration::from_secs(2);

        // Mock a reconnect target whose WebSocket handshake succeeds but drops before re-attach completes.
        let listener2 = TcpListener::bind("127.0.0.1:0").unwrap();
        let port2 = listener2.local_addr().unwrap().port();
        let server2 = thread::spawn(move || {
            let (mut socket, _) = listener2.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let frame = read_client_frame(&mut socket).unwrap();
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            assert_eq!(req["method"], "server.setLlmClientVersion");
            // Drop socket mid-reattach to force post-handshake failure.
            drop(socket);
        });

        let client2 = DaemonClient::connect("127.0.0.1", port2, "token").unwrap();
        let err = runtime.reconnect_with_client(client2);
        assert!(err.is_err());
        assert!(runtime.daemon_failed);
        assert_eq!(runtime.session_id.as_deref(), Some("sess-backoff"));
        assert_eq!(runtime.last_reconnect_attempt, Some(attempt_time));
        assert_eq!(runtime.reconnect_backoff, Duration::from_secs(2));

        runtime.client.close();
        server1.join().unwrap();
        server2.join().unwrap();
    }

    #[test]
    fn reconnect_with_client_preserves_unpushed_timeline_instead_of_clobbering_with_resync() {
        let listener1 = TcpListener::bind("127.0.0.1:0").unwrap();
        let port1 = listener1.local_addr().unwrap().port();
        let server1 = thread::spawn(move || {
            let (mut socket, _) = listener1.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            drop(socket);
        });

        let client1 = DaemonClient::connect("127.0.0.1", port1, "token").unwrap();
        let mut runtime = test_runtime_over_client(client1, "sess-unpushed");
        runtime.drives_turns = true;
        runtime.session_has_turn = true;
        runtime.timeline_revision = 4;
        runtime.presentation_sequence = 12;
        runtime.timeline.mark_due();
        assert!(runtime.timeline.is_pending());

        let listener2 = TcpListener::bind("127.0.0.1:0").unwrap();
        let port2 = listener2.local_addr().unwrap().port();
        let server2 = thread::spawn(move || {
            let (mut socket, _) = listener2.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            loop {
                let frame = read_client_frame(&mut socket).unwrap();
                if frame.opcode == SERVER_OPCODE_CLOSE {
                    break;
                }
                let req: Value = serde_json::from_slice(&frame.payload).unwrap();
                let id = req["id"].as_u64().unwrap();
                let method = req["method"].as_str().unwrap_or("");
                let result = match method {
                    "server.setLlmClientVersion" => json!({ "ok": true }),
                    "session.create" => {
                        json!({ "sessionId": "sess-unpushed", "workspaceRoot": "/workspace" })
                    }
                    "session.attach" => json!({ "snapshot": minimal_snapshot_json() }),
                    other => panic!("unexpected RPC method: {other}"),
                };
                let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
            }
        });

        let client2 = DaemonClient::connect("127.0.0.1", port2, "token").unwrap();
        runtime
            .reconnect_with_client(client2)
            .expect("reconnect should succeed");

        assert!(runtime.timeline_push_due());
        assert!(runtime.timeline_push_pending());
        assert!(runtime.drives_turns);
        assert!(runtime.session_has_turn);
        assert_eq!(runtime.timeline_revision, 4);
        assert_eq!(runtime.presentation_sequence, 12);
        assert!(!runtime.desktop_timeline_resync_pending());

        runtime.client.close();
        server1.join().unwrap();
        server2.join().unwrap();
    }

    #[test]
    fn call_daemon_preserves_domain_error_code_and_keeps_connection_healthy() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let frame = read_client_frame(&mut socket).unwrap();
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let resp = json!({
                "jsonrpc": "2.0",
                "id": req["id"],
                "error": {
                    "code": -32000,
                    "message": "Rewind checkpoint missing",
                    "data": {
                        "domainError": {
                            "code": "rewind_checkpoint_missing",
                            "message": "Rewind checkpoint missing"
                        }
                    }
                }
            })
            .to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
            let _ = read_client_frame(&mut socket);
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "sess-domain-err");
        let err = runtime
            .call_daemon("session.rewind", Some(json!({ "messageId": 7 })))
            .unwrap_err();
        assert_eq!(
            crate::daemon::domain_error_code(&err),
            Some("rewind_checkpoint_missing")
        );
        assert!(!is_transport_failure(&err));
        assert!(!runtime.daemon_failed);
        assert_eq!(err.to_string(), "Rewind checkpoint missing");

        runtime.handle_daemon_error(err);
        assert!(!runtime.daemon_failed);
        let events = runtime.drain_events();
        assert!(events.iter().any(|event| matches!(
            event,
            RuntimeEvent::PushMessage(msg)
                if msg.content == "daemon execution failed: Rewind checkpoint missing"
        )));

        runtime.client.close();
        server.join().unwrap();
    }

    #[test]
    fn call_daemon_transport_error_marks_daemon_failed_and_reports_fatal() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            drop(socket);
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "sess-transport-err");
        let err = runtime.call_daemon("session.poll", None).unwrap_err();
        assert!(is_transport_failure(&err));
        assert_eq!(crate::daemon::domain_error_code(&err), None);
        assert!(runtime.daemon_failed);

        runtime.daemon_failed = false;
        runtime.handle_daemon_error(err);
        assert!(runtime.daemon_failed);
        let events = runtime.drain_events();
        assert!(events.iter().any(|event| matches!(
            event,
            RuntimeEvent::PushMessage(msg) if msg.content.starts_with("daemon connection failed: ")
        )));

        server.join().unwrap();
    }

    #[test]
    fn handle_daemon_error_treats_local_non_transport_errors_as_non_fatal() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let _ = read_client_frame(&mut socket);
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "sess-local-err");
        runtime.handle_daemon_error(anyhow!("unexpected JSON response shape"));
        assert!(!runtime.daemon_failed);
        let events = runtime.drain_events();
        assert!(events.iter().any(|event| matches!(
            event,
            RuntimeEvent::PushMessage(msg)
                if msg.content == "daemon execution failed: unexpected JSON response shape"
        )));

        runtime.client.close();
        server.join().unwrap();
    }

    #[test]
    fn update_config_in_daemon_validates_before_persisting_and_aborts_on_error() {
        use crate::model_registry::{ModelEntry, ModelRef, ProviderEntry};

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || -> Vec<String> {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let mut methods = Vec::new();
            loop {
                let frame = read_client_frame(&mut socket).unwrap();
                if frame.opcode == SERVER_OPCODE_CLOSE {
                    break;
                }
                let req: Value = serde_json::from_slice(&frame.payload).unwrap();
                let id = req["id"].as_u64().unwrap();
                let method = req["method"].as_str().unwrap_or("").to_string();
                methods.push(method.clone());
                let resp = match method.as_str() {
                    "host.validateConfig" => json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "error": { "code": -32000, "message": "invalid active model" }
                    }),
                    other => panic!("must not persist after validation failure; got {other}"),
                }
                .to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
            }
            methods
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "sess-cfg-invalid");
        runtime.config = AppConfig {
            providers: vec![ProviderEntry {
                id: "acme".to_string(),
                models: vec![
                    ModelEntry {
                        name: "acme-1".to_string(),
                        ..ModelEntry::default()
                    },
                    ModelEntry {
                        name: "acme-2".to_string(),
                        ..ModelEntry::default()
                    },
                ],
                ..ProviderEntry::default()
            }],
            active_model: ModelRef {
                provider_id: "acme".to_string(),
                name: "acme-1".to_string(),
            },
            ..AppConfig::default()
        };

        let err = runtime
            .update_config_in_daemon(|cfg| {
                cfg.active_model.name = "acme-2".to_string();
            })
            .unwrap_err();
        assert_eq!(err.to_string(), "invalid active model");
        assert_eq!(runtime.config.active_model.name, "acme-1");

        runtime.client.close();
        assert_eq!(server.join().unwrap(), vec!["host.validateConfig"]);
    }

    #[test]
    fn update_config_in_daemon_orders_validation_persist_reload_and_propagates_reload_failure() {
        use crate::model_registry::{ModelEntry, ModelRef, ProviderEntry};

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || -> Vec<String> {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let mut methods = Vec::new();
            let mut get_count = 0usize;
            loop {
                let frame = read_client_frame(&mut socket).unwrap();
                if frame.opcode == SERVER_OPCODE_CLOSE {
                    break;
                }
                let req: Value = serde_json::from_slice(&frame.payload).unwrap();
                let id = req["id"].as_u64().unwrap();
                let method = req["method"].as_str().unwrap_or("").to_string();
                methods.push(method.clone());
                let resp = match method.as_str() {
                    "host.validateConfig"
                    | "host.replaceConfig"
                    | "session.setWebToolExposure"
                    | "session.replaceConfig" => {
                        json!({ "jsonrpc": "2.0", "id": id, "result": { "ok": true } })
                    }
                    "host.getConfig" => {
                        get_count += 1;
                        if get_count == 1 {
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": {
                                    "schemaVersion": 1,
                                    "providers": [{ "id": "acme", "models": [{ "name": "acme-1" }, { "name": "acme-2" }] }],
                                    "activeModel": { "providerId": "acme", "name": "acme-2" },
                                    "tui": "inline"
                                }
                            })
                        } else {
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "error": { "code": -32000, "message": "config reload failed" }
                            })
                        }
                    }
                    other => panic!("unexpected RPC method: {other}"),
                }
                .to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
            }
            methods
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = test_runtime_over_client(client, "sess-cfg-order");
        runtime.config = AppConfig {
            providers: vec![ProviderEntry {
                id: "acme".to_string(),
                models: vec![
                    ModelEntry {
                        name: "acme-1".to_string(),
                        ..ModelEntry::default()
                    },
                    ModelEntry {
                        name: "acme-2".to_string(),
                        ..ModelEntry::default()
                    },
                ],
                ..ProviderEntry::default()
            }],
            active_model: ModelRef {
                provider_id: "acme".to_string(),
                name: "acme-1".to_string(),
            },
            ..AppConfig::default()
        };

        let updated = runtime
            .update_config_in_daemon(|cfg| {
                cfg.active_model.name = "acme-2".to_string();
            })
            .expect("transport config update succeeds");
        assert_eq!(updated.active_model.name, "acme-2");
        assert_eq!(runtime.config.active_model.name, "acme-2");

        // Non-transport edit skips host.validateConfig and propagates host.getConfig errors.
        let reload_err = runtime
            .update_config_in_daemon(|cfg| {
                cfg.tui = crate::ports::TuiMode::Fullscreen;
            })
            .unwrap_err();
        assert_eq!(reload_err.to_string(), "config reload failed");
        assert_eq!(runtime.config.tui, crate::ports::TuiMode::Inline);

        runtime.client.close();
        assert_eq!(
            server.join().unwrap(),
            vec![
                "host.validateConfig",
                "host.replaceConfig",
                "host.getConfig",
                "session.setWebToolExposure",
                "session.replaceConfig",
                "host.replaceConfig",
                "host.getConfig",
            ]
        );
    }
}
