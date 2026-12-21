use anyhow::{Result, anyhow};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    chat_archive::chat_archive_to_bridge_json,
    host_protocol::BridgeChatArchive,
    logging,
    ports::{ChatArchive, ThreadSessionListItem},
    rewind::{self, ConversationMessageSnapshot, RewindRestoreOutcome},
    runtime_sync::TodoCacheState,
    thread_timeline::{self, PersistedTimelineTurn, TimelinePushState},
};

use super::{DaemonRuntime, RpcScope, session::chat_archive_from_bridge};

/// `session.rewind` result. The daemon has already restored the files and the
/// live runtime when it answers; the client only rebuilds its view from this.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionRewindResult {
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

/// The stored timeline metadata a live archive export came with.
pub(super) struct StoredTimeline {
    pub(super) turn_count: usize,
    pub(super) revision: u64,
}

impl DaemonRuntime {
    /// Export the live archive and use its stored timeline as the baseline for later pushes.
    pub fn fetch_live_chat_archive(&mut self) -> Result<ChatArchive> {
        let (archive, stored) = self.export_live_archive(&[], &[])?;
        self.recovered_presentation_sequence = self.exported_presentation_sequence;
        self.sync.events.clear();
        self.sync.todos_dirty = true;
        self.sync.todo_cache = TodoCacheState::FreshEmpty;
        self.rebase_timeline(
            stored.turn_count,
            archive.desktop_messages.as_deref().unwrap_or_default(),
            stored.revision,
        );
        self.session_has_turn |= !archive.llm_history.is_empty();
        Ok(archive)
    }

    pub fn desktop_timeline_resync_pending(&self) -> bool {
        self.sync.desktop_timeline_resync_pending
    }

    pub fn clear_desktop_timeline_resync_pending(&mut self) {
        self.sync.desktop_timeline_resync_pending = false;
    }

    pub(crate) fn take_pending_session_title(
        &mut self,
    ) -> Option<crate::runtime_sync::PendingSessionTitle> {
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
        self.sync.todos_dirty = true;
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

    pub fn rewind_checkpoint_revision(&self) -> u64 {
        self.rewind_checkpoint_revision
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
        if !self.sync.todos_dirty {
            match &self.sync.todo_cache {
                TodoCacheState::Loaded {
                    session_id: cached_id,
                    todos,
                } if cached_id == &session_id => return Ok(todos.clone()),
                TodoCacheState::FreshEmpty => return Ok(Vec::new()),
                TodoCacheState::Failed {
                    session_id: failed_id,
                } if failed_id == &session_id => {
                    return Err(anyhow!(
                        "session todos fetch failed; awaiting next todo-relevant update"
                    ));
                }
                _ => {}
            }
        }
        let parsed: HostTodoListResponse = match self
            .call_rpc(
                RpcScope::Direct,
                "host.listSessionTodos",
                json!({ "sessionId": session_id }),
            )
            .and_then(|value| Ok(serde_json::from_value(value)?))
        {
            Ok(parsed) => parsed,
            Err(err) => {
                // Avoid retrying a failing RPC on every subsequent streaming chunk, and
                // invalidate any previously loaded cache so callers never observe stale todos.
                self.sync.todos_dirty = false;
                self.sync.todo_cache = TodoCacheState::Failed { session_id };
                return Err(err);
            }
        };
        self.sync.todos_dirty = false;
        self.sync.todo_cache = TodoCacheState::Loaded {
            session_id,
            todos: parsed.todos.clone(),
        };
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
            json!({ "sessionId": session_id, "records": &records }),
        )?;
        self.sync.todos_dirty = false;
        self.sync.todo_cache = TodoCacheState::Loaded {
            session_id,
            todos: records,
        };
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
        self.rewind_checkpoint_revision = self.rewind_checkpoint_revision.wrapping_add(1);
        self.sync.subagent_message_cache.clear();
        let messages = thread_timeline::normalize_projected_messages(
            result.projected_messages.unwrap_or_default(),
        );
        self.rebase_timeline(
            result.desktop_message_timeline.len(),
            &messages,
            result.desktop_message_timeline_revision,
        );
        self.sync_snapshot_remote()?;
        self.sync.todos_dirty = false;
        if let Some(session_id) = self.session_id.clone() {
            self.sync.todo_cache = TodoCacheState::Loaded {
                session_id,
                todos: result.todos.clone(),
            };
        }
        Ok(RewindRestoreOutcome {
            messages,
            todos: result.todos,
            restored: result.restored,
            skipped: result.skipped,
            warnings: result.warnings,
        })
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

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};
    use std::{
        net::TcpListener,
        sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        },
        thread,
    };

    use crate::daemon::{
        client::DaemonClient,
        runtime::DaemonRuntime,
        ws::test_support::{
            SERVER_OPCODE_CLOSE, SERVER_OPCODE_TEXT, accept_ws_handshake, read_client_frame,
            write_server_frame,
        },
    };

    #[test]
    fn list_session_todos_invalidates_stale_loaded_cache_after_rpc_error_and_retries_on_dirty() {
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
                        match attempt {
                            0 => json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": {
                                    "todos": [{
                                        "id": "todo-1",
                                        "title": "initial task",
                                        "status": "pending",
                                        "createdAtUnixMs": 1,
                                        "updatedAtUnixMs": 1
                                    }]
                                }
                            }),
                            1 => json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "error": { "code": -32000, "message": "transient rpc failure" }
                            }),
                            _ => json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": {
                                    "todos": [{
                                        "id": "todo-1",
                                        "title": "initial task",
                                        "status": "completed",
                                        "createdAtUnixMs": 1,
                                        "updatedAtUnixMs": 2,
                                        "completedAtUnixMs": 2
                                    }]
                                }
                            }),
                        }
                    }
                    "session.exportArchive" => json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "messages": [],
                            "assistantAux": [],
                            "llmHistory": [],
                            "approvalLevel": "default",
                            "subagentSessions": [],
                            "desktopMessages": []
                        }
                    }),
                    "session.getDesktopTimeline" => json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "revision": 2,
                            "timeline": [],
                            "projectedMessages": []
                        }
                    }),
                    _ => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
                }
                .to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
            }
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = DaemonRuntime::test_over_client(client, "sess-todo-stale");

        // First dirty fetch loads v1 todos into cache.
        let _ = runtime.fetch_live_chat_archive().unwrap();
        let v1 = runtime.list_session_todos().unwrap();
        assert_eq!(v1.len(), 1);
        assert_eq!(v1[0].status, "pending");
        assert_eq!(calls.load(Ordering::Relaxed), 1);

        // Next dirty trigger fails transiently: must invalidate stale Loaded cache instead of serving v1.
        let _ = runtime.fetch_live_desktop_timeline().unwrap();
        assert!(runtime.list_session_todos().is_err());
        assert_eq!(calls.load(Ordering::Relaxed), 2);
        assert!(
            runtime.list_session_todos().is_err(),
            "stale loaded todos must not be returned after a dirty refresh fails"
        );
        assert_eq!(calls.load(Ordering::Relaxed), 2);

        // Subsequent dirty trigger retries cleanly and returns updated v2 todos.
        let _ = runtime.fetch_live_desktop_timeline().unwrap();
        let v2 = runtime.list_session_todos().unwrap();
        assert_eq!(v2.len(), 1);
        assert_eq!(v2[0].status, "completed");
        assert_eq!(calls.load(Ordering::Relaxed), 3);

        drop(runtime);
        server.join().unwrap();
    }
}
