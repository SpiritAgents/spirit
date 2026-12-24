//! The CLI receives session updates as WebSocket notifications from Spirit Server.

mod config;
mod mcp;
mod provider;
mod session;
#[cfg(test)]
mod tests;
mod timeline;
mod transport;

use anyhow::{Result, anyhow};
use rust_i18n::t;
use serde_json::{Value, json};
use std::{
    collections::{HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

use crate::{
    adapters::stored_session_document,
    host_protocol::{BridgeRuntimeSnapshot, PendingWorkspaceCapabilityTrustRequest},
    logging,
    model_registry::AppConfig,
    ports::{OpenSessionOutcome, StoredSessionDocument, ThreadSessionListItem, WorkspaceBinding},
    runtime_sync::RuntimeSyncState,
    thread_timeline::TimelinePushState,
};

use super::client::{DaemonClient, RpcFailure};

const NOTIFICATION_DRAIN_TIMEOUT: Duration = Duration::from_millis(5);
const INITIAL_RECONNECT_BACKOFF: Duration = Duration::from_millis(250);
const MAX_RECONNECT_BACKOFF: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RpcScope {
    /// Injects `sessionId` for `session.*` methods (fails if host-only).
    Session,
    /// Injects `workspaceRoot` into object params if absent, never injects `sessionId`.
    Host,
    /// Sends params verbatim without injecting `sessionId` or `workspaceRoot`.
    Direct,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ComposerPrediction {
    source_turn_id: String,
    suggestion: String,
}

pub(crate) struct DaemonRuntime {
    composer_prediction: Option<ComposerPrediction>,
    composer_prediction_interest: bool,
    composer_prediction_dirty: bool,
    client: DaemonClient,
    /// None for host-only connections (management subcommands, no session).
    session_id: Option<String>,
    pub(crate) config: AppConfig,
    /// The displayed thread selection is local to the attached session. Config edits always
    /// start from the canonical config, so a viewer never saves another thread's defaults.
    thread_model: Option<(crate::host_protocol::bridge::BridgeThreadModel, AppConfig)>,
    pub(crate) workspace_root: PathBuf,
    /// Workspace the attached session runs in. Differs from `workspace_root`
    /// after opening a session that was stored for another workspace or moving
    /// a session via daemon tools.
    session_workspace_root: PathBuf,
    /// Workspace binding for the attached session (`project` or `none`).
    session_workspace_binding: WorkspaceBinding,
    remote_control_confirmation: Option<Value>,
    pub(crate) sync: RuntimeSyncState,
    /// Messages the daemon holds a rewind checkpoint for.
    rewindable_message_ids: HashSet<usize>,
    /// Monotonic counter bumped whenever `rewindable_message_ids` changes.
    rewind_checkpoint_revision: u64,
    daemon_failed: bool,
    last_daemon_error: Option<String>,
    last_reconnect_attempt: Option<Instant>,
    reconnect_backoff: Duration,
    pending_reconnect: Option<mpsc::Receiver<Result<DaemonClient>>>,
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
    /// True when the latest persisted transport config has not yet been applied
    /// to the live daemon session via `session.replaceConfig`.
    session_transport_sync_pending: bool,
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

    /// Returns a healthy host-only client to the shared config-RPC pool so
    /// subsequent startup/bootstrap RPCs reuse the same WebSocket. Demotes its
    /// `clientId` back to an auxiliary config-RPC ID so closing the pooled socket
    /// later never cancels a live runtime's remote-control ownership (`cli-{pid}`).
    pub(crate) fn return_host_only_client_to_pool(mut self) {
        if self.session_id.is_none() && !self.daemon_failed {
            let config_id = super::config::next_config_client_id();
            if super::config::initialize_client_id(
                &mut self.client,
                &self.workspace_root,
                &config_id,
            )
            .is_ok()
            {
                super::config::return_pooled_config_client(&self.workspace_root, self.client);
            } else {
                self.client.close();
            }
        }
    }

    fn connect_daemon_client(workspace_root: &Path) -> Result<DaemonClient> {
        super::config::connect_initialized_client(workspace_root)
    }

    fn connect(config: AppConfig, workspace_root: PathBuf) -> Result<Self> {
        let client =
            if let Some(mut pooled) = super::config::take_pooled_config_client(&workspace_root) {
                let primary_id = super::config::primary_runtime_client_id();
                if super::config::initialize_client_id(&mut pooled, &workspace_root, &primary_id)
                    .is_ok()
                {
                    pooled
                } else {
                    pooled.close();
                    Self::connect_daemon_client(&workspace_root)?
                }
            } else {
                Self::connect_daemon_client(&workspace_root)?
            };

        let session_workspace_binding = workspace_binding_for_root(&workspace_root);
        Ok(Self {
            client,
            composer_prediction: None,
            thread_model: None,
            composer_prediction_interest: false,
            composer_prediction_dirty: false,
            session_id: None,
            config,
            session_workspace_root: workspace_root.clone(),
            session_workspace_binding,
            workspace_root,
            remote_control_confirmation: None,
            sync: RuntimeSyncState::new(),
            rewindable_message_ids: HashSet::new(),
            rewind_checkpoint_revision: 0,
            daemon_failed: false,
            last_daemon_error: None,
            last_reconnect_attempt: None,
            reconnect_backoff: INITIAL_RECONNECT_BACKOFF,
            pending_reconnect: None,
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
            session_transport_sync_pending: false,
        })
    }

    fn next_reconnect_backoff(current: Duration) -> Duration {
        current
            .checked_mul(2)
            .unwrap_or(MAX_RECONNECT_BACKOFF)
            .min(MAX_RECONNECT_BACKOFF)
    }

    fn reconnect_with_client(&mut self, new_client: DaemonClient) -> Result<()> {
        let was_failed = self.daemon_failed;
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
        self.last_daemon_error = None;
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
            let prior_workspace_root = self.session_workspace_root.clone();
            let prior_workspace_binding = self.session_workspace_binding;
            let workspace_root = prior_workspace_root.to_string_lossy().to_string();
            let mut reattached_same_session = true;
            let created = match self.switch_session(json!({
                "sessionId": previous_id,
                "workspaceRoot": workspace_root,
            })) {
                Ok(created) => created,
                Err(err) => {
                    if super::domain_error_code(&err) == Some("session_not_found") {
                        reattached_same_session = false;
                        match self.switch_session(json!({ "workspaceRoot": workspace_root })) {
                            Ok(created) => created,
                            Err(fresh_err) => {
                                if let Some((timeline, rev, drives, has_turn, seq)) = saved_timeline
                                {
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
            };
            let workspace_drifted =
                !same_workspace_path(&prior_workspace_root, &self.session_workspace_root)
                    || prior_workspace_binding != self.session_workspace_binding;
            if workspace_drifted {
                let git_branch = created
                    .get("gitBranch")
                    .or_else(|| created.get("worktreeBranch"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_string);
                self.sync.pending_workspace_change =
                    Some(crate::runtime_sync::PendingWorkspaceChange {
                        workspace_root: self.session_workspace_root.to_string_lossy().into_owned(),
                        workspace_binding: self.session_workspace_binding.as_str().to_string(),
                        git_branch,
                    });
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
            if was_failed {
                self.sync
                    .events
                    .push_back(crate::host_runtime::RuntimeEvent::PushMessage(
                        crate::view::ThreadMessage::new(
                            crate::view::MessageRole::Agent,
                            t!("tui.daemon.reconnected").into_owned(),
                        ),
                    ));
            }
        }
        self.last_reconnect_attempt = None;
        self.reconnect_backoff = INITIAL_RECONNECT_BACKOFF;
        self.pending_reconnect = None;
        logging::log_event(&format!(
            "[daemon-runtime] reconnected session={}",
            self.session_id.as_deref().unwrap_or("<host-only>")
        ));
        Ok(())
    }

    pub fn is_reconnecting(&self) -> bool {
        self.daemon_failed
    }

    fn classify_reconnect_error(err: anyhow::Error) -> anyhow::Error {
        if err.is::<RpcFailure>() {
            err
        } else {
            RpcFailure::Transport(err).into()
        }
    }

    fn finish_reconnect_with_client(&mut self, client: DaemonClient) -> Result<()> {
        match self.reconnect_with_client(client) {
            Ok(()) => Ok(()),
            Err(err) => {
                self.reconnect_backoff = Self::next_reconnect_backoff(self.reconnect_backoff);
                Err(Self::classify_reconnect_error(err))
            }
        }
    }

    fn spawn_background_reconnect(&mut self) {
        super::config::discard_pooled_config_client();
        let (tx, rx) = mpsc::channel();
        let workspace_root = self.workspace_root.clone();
        match thread::Builder::new()
            .name("spirit-daemon-reconnect".to_string())
            .spawn(move || {
                let result = Self::connect_daemon_client(&workspace_root);
                let _ = tx.send(result);
            }) {
            Ok(_) => {
                self.pending_reconnect = Some(rx);
            }
            Err(err) => {
                logging::log_event(&format!(
                    "[daemon-runtime] failed to spawn reconnect thread: {err}"
                ));
                self.reconnect_backoff = Self::next_reconnect_backoff(self.reconnect_backoff);
            }
        }
    }

    /// Non-blocking reconnect driver for the TUI poll loop: kicks off
    /// `connect_daemon_client` on a background thread and attaches the client on a
    /// subsequent tick once connected so the TUI never freezes during daemon startup.
    pub(super) fn poll_background_reconnect(&mut self) -> bool {
        if !self.daemon_failed {
            self.pending_reconnect = None;
            return false;
        }
        if let Some(rx) = self.pending_reconnect.take() {
            return match rx.try_recv() {
                Ok(Ok(client)) => match self.finish_reconnect_with_client(client) {
                    Ok(()) => true,
                    Err(err) => {
                        logging::log_event(&format!(
                            "[daemon-runtime] background reconnect attach failed: {err}"
                        ));
                        false
                    }
                },
                Ok(Err(err)) => {
                    self.last_reconnect_attempt = Some(Instant::now());
                    self.reconnect_backoff = Self::next_reconnect_backoff(self.reconnect_backoff);
                    logging::log_event(&format!(
                        "[daemon-runtime] background reconnect failed: {err}"
                    ));
                    false
                }
                Err(mpsc::TryRecvError::Empty) => {
                    self.pending_reconnect = Some(rx);
                    false
                }
                Err(mpsc::TryRecvError::Disconnected) => {
                    self.last_reconnect_attempt = Some(Instant::now());
                    self.reconnect_backoff = Self::next_reconnect_backoff(self.reconnect_backoff);
                    false
                }
            };
        }

        let now = Instant::now();
        if let Some(last) = self.last_reconnect_attempt
            && now.duration_since(last) < self.reconnect_backoff
        {
            return false;
        }
        self.last_reconnect_attempt = Some(now);
        self.spawn_background_reconnect();
        true
    }

    /// Attempts to reconnect to a running (or freshly spawned) daemon when the
    /// connection is in a failed state. When `force` is false, honors exponential backoff.
    pub(crate) fn try_reconnect(&mut self, force: bool) -> Result<()> {
        if !self.daemon_failed {
            return Ok(());
        }
        if let Some(rx) = self.pending_reconnect.take() {
            let result = if force {
                rx.recv()
                    .map_err(|_| anyhow!("daemon reconnect thread ended"))
                    .and_then(|res| res)
            } else {
                match rx.try_recv() {
                    Ok(res) => res,
                    Err(mpsc::TryRecvError::Empty) => {
                        self.pending_reconnect = Some(rx);
                        return Err(
                            RpcFailure::Transport(anyhow!("daemon reconnect in progress")).into(),
                        );
                    }
                    Err(mpsc::TryRecvError::Disconnected) => {
                        Err(anyhow!("daemon reconnect thread ended"))
                    }
                }
            };
            return match result {
                Ok(client) => self.finish_reconnect_with_client(client),
                Err(err) => {
                    self.last_reconnect_attempt = Some(Instant::now());
                    self.reconnect_backoff = Self::next_reconnect_backoff(self.reconnect_backoff);
                    Err(Self::classify_reconnect_error(err))
                }
            };
        }

        let now = Instant::now();
        if !force
            && let Some(last) = self.last_reconnect_attempt
            && now.duration_since(last) < self.reconnect_backoff
        {
            return Err(RpcFailure::Transport(anyhow!("daemon reconnect cooling down")).into());
        }
        self.last_reconnect_attempt = Some(now);
        super::config::discard_pooled_config_client();
        match Self::connect_daemon_client(&self.workspace_root) {
            Ok(client) => self.finish_reconnect_with_client(client),
            Err(err) => {
                self.reconnect_backoff = Self::next_reconnect_backoff(self.reconnect_backoff);
                Err(Self::classify_reconnect_error(err))
            }
        }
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
        let mut attached =
            self.call_raw_checked("session.attach", json!({ "sessionId": session_id }))?;
        let snapshot = serde_json::from_value::<BridgeRuntimeSnapshot>(
            attached
                .as_object_mut()
                .and_then(|o| o.remove("snapshot"))
                .unwrap_or(Value::Null),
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
        self.session_workspace_binding = created
            .get("workspaceBinding")
            .and_then(Value::as_str)
            .map(|binding| {
                if binding == "none" {
                    WorkspaceBinding::None
                } else {
                    WorkspaceBinding::Project
                }
            })
            .unwrap_or_else(|| workspace_binding_for_root(&self.session_workspace_root));
        self.rewindable_message_ids.clear();
        self.rewind_checkpoint_revision = self.rewind_checkpoint_revision.wrapping_add(1);
        self.recovered_presentation_sequence = 0;
        self.exported_presentation_sequence = 0;
        self.presentation_sequence = 0;
        self.timeline = TimelinePushState::default();
        self.timeline_revision = 0;
        self.drives_turns = false;
        self.composer_prediction = None;
        self.composer_prediction_interest = false;
        self.session_has_turn = false;
        self.manual_tool_command_pending = false;
        self.session_transport_sync_pending = false;
        self.last_daemon_error = None;
        self.pending_workspace_trust_requests.clear();
        if let Some(rpc_id) = self.pending_session_start_rpc_id.take() {
            self.client.discard_response(rpc_id);
        }
        self.pending_local_client_turn_ids.clear();
        self.sync.events.clear();
        self.sync.clear_task_output();
        self.sync.pending_session_title = None;
        self.sync.pending_workspace_change = None;
        self.sync.subagent_message_cache.clear();
        self.apply_runtime_snapshot(snapshot);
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

    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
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
        self.rewind_checkpoint_revision = self.rewind_checkpoint_revision.wrapping_add(1);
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

    pub fn session_workspace_root(&self) -> &std::path::Path {
        &self.session_workspace_root
    }

    pub fn session_workspace_binding(&self) -> WorkspaceBinding {
        self.session_workspace_binding
    }

    /// Starts a fresh daemon session. The previous one stays in the session
    /// store, so it can be reopened later.
    pub fn start_new_session(&mut self) -> Result<()> {
        if self.daemon_failed {
            self.try_reconnect(true)?;
        }
        self.switch_session(json!({
            "workspaceRoot": self.workspace_root.to_string_lossy(),
            "approvalLevel": self.sync.session.approval_level(),
        }))?;
        Ok(())
    }

    /// Leaves the daemon session when the client exits; a session that never
    /// received a turn is dropped from the store. Best effort.
    pub fn close_session(&mut self) {
        self.pending_reconnect = None;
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

fn canonical_or_raw(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn same_workspace_path(left: &Path, right: &Path) -> bool {
    let left = canonical_or_raw(left);
    let right = canonical_or_raw(right);
    if cfg!(windows) {
        left.to_string_lossy()
            .eq_ignore_ascii_case(&right.to_string_lossy())
    } else {
        left == right
    }
}

pub(crate) fn workspace_binding_for_root(workspace_root: &Path) -> WorkspaceBinding {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .or_else(std::env::home_dir);
    if let Some(home) = home
        && same_workspace_path(workspace_root, &home)
    {
        return WorkspaceBinding::None;
    }
    WorkspaceBinding::Project
}

#[cfg(test)]
impl DaemonRuntime {
    pub(crate) fn test_over_client(client: DaemonClient, session_id: &str) -> Self {
        let workspace = PathBuf::from("/workspace");
        Self {
            client,
            composer_prediction: None,
            thread_model: None,
            composer_prediction_interest: false,
            composer_prediction_dirty: false,
            session_id: Some(session_id.to_string()),
            config: AppConfig::default(),
            session_workspace_root: workspace.clone(),
            session_workspace_binding: WorkspaceBinding::Project,
            workspace_root: workspace,
            remote_control_confirmation: None,
            sync: RuntimeSyncState::new(),
            rewindable_message_ids: HashSet::new(),
            rewind_checkpoint_revision: 0,
            daemon_failed: false,
            last_daemon_error: None,
            last_reconnect_attempt: None,
            reconnect_backoff: INITIAL_RECONNECT_BACKOFF,
            pending_reconnect: None,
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
            session_transport_sync_pending: false,
        }
    }
}
