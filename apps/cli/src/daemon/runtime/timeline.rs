use anyhow::{Result, anyhow};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::PathBuf;

use crate::{
    chat_archive::chat_archive_to_bridge_json,
    host_protocol::BridgeChatArchive,
    logging, plan,
    ports::{ArchivedLlmMessage, ChatArchive, ThreadSessionListItem},
    rewind::{self, ConversationMessageSnapshot, RewindRestoreOutcome},
    thread_timeline::{self, PersistedTimelineTurn, TimelinePushState},
};

use super::{DaemonRuntime, RpcScope, session::chat_archive_from_bridge};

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

/// The stored timeline metadata a live archive export came with.
pub(super) struct StoredTimeline {
    pub(super) turn_count: usize,
    pub(super) revision: u64,
}

impl DaemonRuntime {
    /// Export the daemon session's live archive (llm history, subagents, loop
    /// state) and take its stored timeline as the baseline for later pushes.
    pub fn fetch_live_chat_archive(&mut self) -> Result<ChatArchive> {
        let (archive, stored) = self.export_live_archive(&[], &[])?;
        self.recovered_presentation_sequence = self.exported_presentation_sequence;
        self.sync.events.clear();
        self.rebase_timeline(
            stored.turn_count,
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

    pub(crate) fn take_pending_workspace_change(
        &mut self,
    ) -> Option<crate::runtime_sync::PendingWorkspaceChange> {
        self.sync.pending_workspace_change.take()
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
        let snapshots = thread_timeline::normalize_projected_messages(
            result.projected_messages.unwrap_or_default(),
        );
        self.rebase_timeline(result.timeline.len(), &snapshots, result.revision);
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

    /// Takes the daemon's projected conversation view as the baseline for
    /// subsequent incremental timeline pushes.
    fn rebase_timeline(
        &mut self,
        stored_turns: usize,
        view: &[ConversationMessageSnapshot],
        revision: u64,
    ) {
        // When the daemon has no persisted timeline yet (for example, a history-only
        // imported session whose view was synthesized from llm_history), leave the
        // baseline empty so the next push persists the projected turns.
        let projected = if stored_turns == 0 {
            Vec::new()
        } else {
            thread_timeline::reproject_view_timeline(view)
        };
        self.timeline = TimelinePushState::from_stored(stored_turns, &projected);
        self.timeline_revision = revision;
    }

    pub(super) fn mark_local_turn(&mut self) {
        self.drives_turns = true;
        self.timeline.mark_due();
    }

    /// The daemon accepted a new turn for the attached session.
    pub(super) fn mark_turn_started(&mut self) {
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
            self.try_reconnect(true)?;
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
        let messages = thread_timeline::normalize_projected_messages(
            result.projected_messages.unwrap_or_default(),
        );
        self.rebase_timeline(
            result.desktop_message_timeline.len(),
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
    pub(super) fn track_plan_file_change(&mut self, change: &Value) {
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
}
