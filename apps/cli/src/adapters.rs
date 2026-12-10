use anyhow::Result;
use serde::Deserialize;
use std::{env, path::PathBuf};

use crate::{
    daemon::config::call_config_rpc,
    logging,
    model_registry::{AppConfig, config_file_path},
    ports::{
        AppPaths, ArchivedLlmMessage, ChatArchive, ChatRepository, ConfigStore,
        StoredSessionDocument, SubagentSessionArchiveEntry, ThreadSessionListItem,
        normalize_approval_level,
    },
    thread_timeline::PersistedTimelineTurn,
};

pub struct DefaultAppPaths {
    workspace_root: PathBuf,
}

impl Default for DefaultAppPaths {
    fn default() -> Self {
        Self::new()
    }
}

impl DefaultAppPaths {
    pub fn new() -> Self {
        Self {
            workspace_root: env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
        }
    }
}

impl AppPaths for DefaultAppPaths {
    fn workspace_root(&self) -> PathBuf {
        self.workspace_root.clone()
    }

    fn config_file(&self) -> PathBuf {
        config_file_path()
    }

    fn log_file(&self) -> PathBuf {
        logging::log_file_path()
    }
}

pub struct JsonConfigStore;

impl ConfigStore for JsonConfigStore {
    fn load(&self) -> Result<AppConfig> {
        let workspace_root = env::current_dir()?;
        let value = call_config_rpc(&workspace_root, "host.getConfig", serde_json::json!({}))?;
        Ok(serde_json::from_value(value)?)
    }

    fn save(&self, config: &AppConfig) -> Result<()> {
        let workspace_root = env::current_dir()?;
        let payload = config.serialize_non_provider_config()?;
        call_config_rpc(
            &workspace_root,
            "host.replaceConfig",
            serde_json::json!({ "config": payload }),
        )?;
        Ok(())
    }
}

pub struct JsonChatRepository;

impl ChatRepository for JsonChatRepository {
    fn list(&self) -> Result<Vec<ThreadSessionListItem>> {
        let workspace_root = env::current_dir()?;
        let value = call_config_rpc(&workspace_root, "session.listStored", serde_json::json!({}))?;
        Ok(serde_json::from_value(value)?)
    }

    fn load(&self, session_id: &str) -> Result<StoredSessionDocument> {
        let workspace_root = env::current_dir()?;
        let stored = call_config_rpc(
            &workspace_root,
            "session.loadStored",
            serde_json::json!({ "sessionId": session_id }),
        )?;
        stored_session_document(stored)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredSessionConversation {
    #[serde(default)]
    session_title_source: Option<String>,
    #[serde(default)]
    approval_level: Option<String>,
    #[serde(default)]
    loop_enabled: bool,
    llm_history: Vec<ArchivedLlmMessage>,
    #[serde(default)]
    subagent_sessions: Vec<SubagentSessionArchiveEntry>,
    #[serde(default)]
    desktop_message_timeline: Vec<PersistedTimelineTurn>,
    #[serde(default)]
    projected_messages: Option<Vec<crate::rewind::ConversationMessageSnapshot>>,
    #[serde(default)]
    rewindable_message_ids: Vec<usize>,
}

/// Projects a `session.loadStored` result into the CLI's view of a stored session.
pub(crate) fn stored_session_document(stored: serde_json::Value) -> Result<StoredSessionDocument> {
    let session = ThreadSessionListItem::deserialize(&stored)?;
    let conversation: StoredSessionConversation = serde_json::from_value(stored)?;
    let desktop_messages = crate::thread_timeline::resolve_projected_messages(
        conversation.projected_messages,
        Some(conversation.desktop_message_timeline.as_slice()),
    );
    let (messages, assistant_aux) =
        crate::thread_timeline::derive_archive_projection(&desktop_messages);
    Ok(StoredSessionDocument {
        session,
        title_source: conversation.session_title_source,
        archive: ChatArchive {
            messages,
            assistant_aux,
            llm_history: conversation.llm_history,
            loop_enabled: conversation.loop_enabled,
            approval_level: normalize_approval_level(
                conversation.approval_level.as_deref().unwrap_or("default"),
            ),
            subagent_sessions: conversation.subagent_sessions,
            desktop_messages: Some(desktop_messages),
        },
        rewindable_message_ids: conversation.rewindable_message_ids,
    })
}

#[cfg(test)]
mod tests {
    use super::stored_session_document;
    use serde_json::json;

    fn stored_session(timeline: serde_json::Value) -> serde_json::Value {
        json!({
            "sessionId": "0b6f7d1e-0000-4000-8000-000000000001",
            "kind": "default",
            "displayName": "Fixture",
            "workspaceRoot": "/workspace",
            "modifiedAtUnixMs": 1_700_000_000_000u64,
            "transcriptPath": "/data/sessions/fixture/transcript.jsonl",
            "sessionTitleSource": "seed",
            "loopEnabled": false,
            "llmHistory": [
                { "role": "user", "content": [{ "type": "text", "text": "Imported request." }] },
                { "role": "assistant", "content": [{ "type": "text", "text": "Imported answer." }] }
            ],
            "subagentSessions": [],
            "desktopMessageTimeline": timeline,
            "desktopMessageTimelineRevision": 3,
            "subagentDesktopTimelines": {},
            "rewindableMessageIds": [1]
        })
    }

    #[test]
    fn stored_session_document_builds_the_view_from_the_stored_timeline() {
        let document = stored_session_document(stored_session(json!([{
            "turnId": 1,
            "createdOrder": 0,
            "userRow": {
                "rowId": "row-1", "messageId": 1, "turnId": 1, "kind": "user",
                "createdOrder": 0, "content": "Shown request.", "pending": false
            },
            "segments": []
        }])))
        .expect("stored session parses");

        assert_eq!(
            document.session.session_id,
            "0b6f7d1e-0000-4000-8000-000000000001"
        );
        assert_eq!(document.title_source.as_deref(), Some("seed"));
        assert_eq!(document.rewindable_message_ids, vec![1]);
        assert_eq!(
            document.archive.messages,
            vec![("user".to_string(), "Shown request.".to_string())]
        );
        assert_eq!(document.archive.llm_history.len(), 2);
    }

    #[test]
    fn stored_session_document_prefers_daemon_projected_messages() {
        let mut payload = stored_session(json!([]));
        payload["projectedMessages"] = json!([
            { "id": 1, "role": "user", "content": "Imported request.", "pending": false },
            { "id": 2, "role": "assistant", "content": "Imported answer.", "pending": false }
        ]);
        let document = stored_session_document(payload).expect("stored session parses");

        assert_eq!(
            document.archive.messages,
            vec![
                ("user".to_string(), "Imported request.".to_string()),
                ("assistant".to_string(), "Imported answer.".to_string()),
            ]
        );
        let view = document.archive.desktop_messages.expect("view present");
        assert_eq!(view.len(), 2);
        assert_eq!(view[1].content, "Imported answer.");
    }
}
