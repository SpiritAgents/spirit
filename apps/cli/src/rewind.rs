use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

use crate::{
    ports::AssistantAuxArchiveEntry,
    view::{
        AssistantAuxData, LocalizedToolCardHeadlines, MessageRole, ThreadMessage, ToolUiBlock,
        ToolUiPhase,
    },
};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HostFileChangeKind {
    CreateFile,
    EditFile,
    DeleteFile,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostTodoRecord {
    pub id: String,
    pub title: String,
    pub status: String,
    pub created_at_unix_ms: u64,
    pub updated_at_unix_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at_unix_ms: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConversationMessageRole {
    User,
    Assistant,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationMessageSnapshot {
    pub id: usize,
    pub role: ConversationMessageRole,
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<ToolBlockSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aux: Option<MessageAuxSnapshot>,
    pub pending: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TurnErrorDetailSnapshot {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub param: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageAuxSnapshot {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compaction: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_error: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_error_detail: Option<TurnErrorDetailSnapshot>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolBlockSnapshot {
    #[serde(flatten)]
    pub metadata: serde_json::Map<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_tool_call_id: Option<String>,
    pub tool_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_card_headlines: Option<LocalizedToolCardHeadlines>,
    pub phase: ToolBlockSnapshotPhase,
    pub headline: String,
    pub detail_lines: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub image_paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub video_paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args_excerpt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_excerpt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suppress_expand: Option<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ToolBlockSnapshotPhase {
    Preview,
    PendingApproval,
    Running,
    Succeeded,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostFileRewindWarning {
    pub change_id: Option<String>,
    pub path: String,
    pub action: HostFileChangeKind,
    pub message: String,
}

/// The user message a submitted turn belongs to; the daemon records a rewind
/// checkpoint for it right before the turn starts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnRewindTarget {
    pub message_id: usize,
    pub message_index: usize,
    /// Stored timeline turns that precede the user message.
    pub timeline_turns: usize,
}

/// What the client rebuilds its view from after the daemon rewound a session.
#[derive(Clone, Debug)]
pub struct RewindRestoreOutcome {
    pub messages: Vec<ConversationMessageSnapshot>,
    pub todos: Vec<HostTodoRecord>,
    pub restored: usize,
    pub skipped: usize,
    pub warnings: Vec<HostFileRewindWarning>,
}

/// Rewind message ids of the stored conversation, by position in it. Messages
/// restored from a stored timeline keep the ids they were stored with;
/// messages added afterwards are numbered by position, continuing after the
/// highest restored id.
#[derive(Clone, Debug, Default)]
pub struct MessageIds {
    restored: Vec<usize>,
    offset: usize,
}

/// Where a row of the conversation view sits in the stored conversation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PersistedRow {
    /// Position among the stored messages.
    pub index: usize,
    /// Rewind message id; also the `messageId` of its timeline row.
    pub id: usize,
}

/// Maps every row of a conversation view to its place in the stored
/// conversation. Session notices are shown by this client only and are never
/// stored: they have no place, and the rows after them are numbered as if the
/// notices were not there. Rewind targets, the rewindable check and the ids of
/// pushed timeline rows all go through this mapping, so a message keeps one id.
pub fn persisted_rows(
    messages: &[ThreadMessage],
    session_notices: &[ThreadMessage],
    ids: &MessageIds,
) -> Vec<Option<PersistedRow>> {
    if session_notices.is_empty() {
        return (0..messages.len())
            .map(|stored| {
                Some(PersistedRow {
                    index: stored,
                    id: ids.id_at(stored),
                })
            })
            .collect();
    }

    let notice_set: Option<HashSet<&str>> = if session_notices.len() > 4 {
        Some(
            session_notices
                .iter()
                .map(|notice| notice.content.as_str())
                .collect(),
        )
    } else {
        None
    };

    let mut stored = 0;
    messages
        .iter()
        .map(|message| {
            let is_notice = message.role == MessageRole::Agent
                && message.tool_block.is_none()
                && match &notice_set {
                    Some(set) => set.contains(message.content.as_str()),
                    None => session_notices
                        .iter()
                        .any(|notice| notice.content == message.content),
                };
            if is_notice {
                return None;
            }
            let row = PersistedRow {
                index: stored,
                id: ids.id_at(stored),
            };
            stored += 1;
            Some(row)
        })
        .collect()
}

/// The stored form of view snapshots: rows without a place in the stored
/// conversation are dropped, the others carry their stored ids.
pub fn persisted_snapshots(
    view_snapshots: Vec<ConversationMessageSnapshot>,
    rows: &[Option<PersistedRow>],
) -> Vec<ConversationMessageSnapshot> {
    view_snapshots
        .into_iter()
        .zip(rows)
        .filter_map(|(snapshot, row)| {
            row.map(|row| ConversationMessageSnapshot {
                id: row.id,
                ..snapshot
            })
        })
        .collect()
}

impl MessageIds {
    pub fn from_snapshots(snapshots: &[ConversationMessageSnapshot]) -> Self {
        let restored = snapshots
            .iter()
            .map(|snapshot| snapshot.id)
            .collect::<Vec<_>>();
        let highest = restored.iter().copied().max().unwrap_or(0);
        Self {
            offset: highest.saturating_sub(restored.len()),
            restored,
        }
    }

    /// Id of the message at `stored_index` in the stored conversation.
    pub fn id_at(&self, stored_index: usize) -> usize {
        self.restored
            .get(stored_index)
            .copied()
            .unwrap_or(stored_index + 1 + self.offset)
    }

    /// Stamps the ids onto snapshots that were numbered by position.
    pub fn apply(&self, snapshots: &mut [ConversationMessageSnapshot]) {
        for (index, snapshot) in snapshots.iter_mut().enumerate() {
            snapshot.id = self.id_at(index);
        }
    }
}

pub fn conversation_snapshots(
    messages: &[ThreadMessage],
    assistant_aux_by_message: &HashMap<usize, AssistantAuxData>,
    pending_assistant_msg_index: Option<usize>,
) -> Vec<ConversationMessageSnapshot> {
    messages
        .iter()
        .enumerate()
        .map(|(index, message)| ConversationMessageSnapshot {
            id: index + 1,
            role: if message.role == MessageRole::User {
                ConversationMessageRole::User
            } else {
                ConversationMessageRole::Assistant
            },
            content: message.content.clone(),
            tool: message.tool_block.as_ref().map(tool_snapshot_from_block),
            aux: assistant_aux_by_message
                .get(&index)
                .and_then(message_aux_snapshot_from_data),
            pending: pending_assistant_msg_index == Some(index),
        })
        .collect()
}

pub fn restore_conversation(
    snapshots: &[ConversationMessageSnapshot],
) -> (Vec<ThreadMessage>, HashMap<usize, AssistantAuxData>) {
    let mut messages = Vec::with_capacity(snapshots.len());
    let mut assistant_aux_by_message = HashMap::new();
    for (index, snapshot) in snapshots.iter().enumerate() {
        let tool_block = snapshot.tool.as_ref().map(tool_block_from_snapshot);
        messages.push(ThreadMessage {
            role: if snapshot.role == ConversationMessageRole::User {
                MessageRole::User
            } else {
                MessageRole::Agent
            },
            content: snapshot.content.clone(),
            tool_block,
        });
        if let Some(aux) = snapshot
            .aux
            .as_ref()
            .and_then(assistant_aux_data_from_snapshot)
        {
            assistant_aux_by_message.insert(index, aux);
        }
    }
    (messages, assistant_aux_by_message)
}

pub fn assistant_aux_entries(
    assistant_aux_by_message: &HashMap<usize, AssistantAuxData>,
    message_count: usize,
) -> Vec<AssistantAuxArchiveEntry> {
    let mut entries = assistant_aux_by_message
        .iter()
        .filter_map(|(idx, aux)| {
            if *idx >= message_count {
                return None;
            }
            let thinking = aux
                .thinking
                .as_deref()
                .filter(|value| !value.trim().is_empty())
                .map(str::to_owned);
            let compaction = aux
                .compaction
                .as_deref()
                .filter(|value| !value.trim().is_empty())
                .map(str::to_owned);
            if thinking.is_none() && compaction.is_none() {
                None
            } else {
                Some(AssistantAuxArchiveEntry {
                    message_index: *idx,
                    thinking,
                    compaction,
                })
            }
        })
        .collect::<Vec<_>>();
    entries.sort_by_key(|entry| entry.message_index);
    entries
}

fn message_aux_snapshot_from_data(aux: &AssistantAuxData) -> Option<MessageAuxSnapshot> {
    let thinking = aux
        .thinking
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .map(str::to_owned);
    let compaction = aux
        .compaction
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .map(str::to_owned);
    let turn_error = aux.turn_error.filter(|value| *value);
    let turn_error_detail = aux.turn_error_detail.clone();
    if thinking.is_none()
        && compaction.is_none()
        && turn_error.is_none()
        && turn_error_detail.is_none()
    {
        None
    } else {
        Some(MessageAuxSnapshot {
            thinking,
            compaction,
            turn_error,
            turn_error_detail,
        })
    }
}

fn assistant_aux_data_from_snapshot(snapshot: &MessageAuxSnapshot) -> Option<AssistantAuxData> {
    let thinking = snapshot
        .thinking
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .map(str::to_owned);
    let compaction = snapshot
        .compaction
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .map(str::to_owned);
    let turn_error = snapshot.turn_error.filter(|value| *value);
    let turn_error_detail = snapshot.turn_error_detail.clone();
    if thinking.is_none()
        && compaction.is_none()
        && turn_error.is_none()
        && turn_error_detail.is_none()
    {
        None
    } else {
        Some(AssistantAuxData {
            thinking,
            compaction,
            turn_error,
            turn_error_detail,
        })
    }
}

fn tool_snapshot_from_block(block: &ToolUiBlock) -> ToolBlockSnapshot {
    ToolBlockSnapshot {
        metadata: block.metadata.clone(),
        tool_call_id: block.tool_call_id.clone(),
        parent_tool_call_id: block.parent_tool_call_id.clone(),
        tool_name: block.tool_name.clone(),
        tool_card_headlines: block.tool_card_headlines.clone(),
        phase: match block.phase {
            ToolUiPhase::Preview => ToolBlockSnapshotPhase::Preview,
            ToolUiPhase::PendingApproval => ToolBlockSnapshotPhase::PendingApproval,
            ToolUiPhase::Running => ToolBlockSnapshotPhase::Running,
            ToolUiPhase::Succeeded => ToolBlockSnapshotPhase::Succeeded,
            ToolUiPhase::Failed => ToolBlockSnapshotPhase::Failed,
        },
        headline: block.headline.clone(),
        detail_lines: block.detail_lines.clone(),
        image_paths: block.image_paths.clone(),
        video_paths: block.video_paths.clone(),
        args_excerpt: block.args_excerpt.clone(),
        output_excerpt: block.output_excerpt.clone(),
        suppress_expand: block.suppress_expand,
    }
}

fn tool_block_from_snapshot(snapshot: &ToolBlockSnapshot) -> ToolUiBlock {
    ToolUiBlock {
        metadata: snapshot.metadata.clone(),
        tool_call_id: snapshot.tool_call_id.clone(),
        parent_tool_call_id: snapshot.parent_tool_call_id.clone(),
        tool_name: snapshot.tool_name.clone(),
        tool_card_headlines: snapshot.tool_card_headlines.clone(),
        phase: match snapshot.phase {
            ToolBlockSnapshotPhase::Preview => ToolUiPhase::Preview,
            ToolBlockSnapshotPhase::PendingApproval => ToolUiPhase::PendingApproval,
            ToolBlockSnapshotPhase::Running => ToolUiPhase::Running,
            ToolBlockSnapshotPhase::Succeeded => ToolUiPhase::Succeeded,
            ToolBlockSnapshotPhase::Failed => ToolUiPhase::Failed,
        },
        headline: snapshot.headline.clone(),
        detail_lines: snapshot.detail_lines.clone(),
        image_paths: snapshot.image_paths.clone(),
        video_paths: snapshot.video_paths.clone(),
        args_excerpt: snapshot.args_excerpt.clone(),
        output_excerpt: snapshot.output_excerpt.clone(),
        suppress_expand: snapshot.suppress_expand,
    }
}

#[cfg(test)]
mod tests {
    use super::{
        ConversationMessageRole, ConversationMessageSnapshot, MessageIds, PersistedRow,
        conversation_snapshots, persisted_rows, persisted_snapshots,
    };
    use crate::view::{MessageRole, ThreadMessage};

    fn snapshot(id: usize) -> ConversationMessageSnapshot {
        ConversationMessageSnapshot {
            id,
            role: ConversationMessageRole::User,
            content: format!("message {id}"),
            tool: None,
            aux: None,
            pending: false,
        }
    }

    #[test]
    fn persisted_rows_number_messages_as_if_session_notices_were_absent() {
        let ids = MessageIds::from_snapshots(&[snapshot(1), snapshot(7)]);
        let notice = ThreadMessage::new(MessageRole::Agent, "Session loaded: Fixture");
        let messages = vec![
            ThreadMessage::new(MessageRole::User, "First"),
            ThreadMessage::new(MessageRole::Agent, "Done."),
            notice.clone(),
            ThreadMessage::new(MessageRole::User, "Second"),
            notice.clone(),
            // A user typing the notice text is still a stored message.
            ThreadMessage::new(MessageRole::User, "Session loaded: Fixture"),
        ];

        let rows = persisted_rows(&messages, std::slice::from_ref(&notice), &ids);
        assert_eq!(
            rows,
            vec![
                Some(PersistedRow { index: 0, id: 1 }),
                Some(PersistedRow { index: 1, id: 7 }),
                None,
                Some(PersistedRow { index: 2, id: 8 }),
                None,
                Some(PersistedRow { index: 3, id: 9 }),
            ]
        );

        let stored = persisted_snapshots(
            conversation_snapshots(&messages, &Default::default(), None),
            &rows,
        );
        assert_eq!(
            stored
                .iter()
                .map(|message| (message.id, message.content.as_str()))
                .collect::<Vec<_>>(),
            vec![
                (1, "First"),
                (7, "Done."),
                (8, "Second"),
                (9, "Session loaded: Fixture")
            ]
        );
    }

    #[test]
    fn message_ids_keep_restored_ids_and_continue_after_the_highest() {
        let ids = MessageIds::from_snapshots(&[snapshot(1), snapshot(2), snapshot(7), snapshot(8)]);
        assert_eq!(ids.id_at(2), 7);
        assert_eq!(ids.id_at(3), 8);
        assert_eq!(ids.id_at(4), 9);
        assert_eq!(ids.id_at(6), 11);

        let mut later = vec![
            snapshot(1),
            snapshot(2),
            snapshot(3),
            snapshot(4),
            snapshot(5),
        ];
        ids.apply(&mut later);
        assert_eq!(
            later.iter().map(|entry| entry.id).collect::<Vec<_>>(),
            vec![1, 2, 7, 8, 9]
        );
    }

    #[test]
    fn persisted_rows_hashset_path_matches_linear_notice_filtering() {
        let notices: Vec<ThreadMessage> = (0..8)
            .map(|i| ThreadMessage::new(MessageRole::Agent, format!("Notice {i}")))
            .collect();
        let messages = vec![
            ThreadMessage::new(MessageRole::User, "Hello"),
            notices[0].clone(),
            ThreadMessage::new(MessageRole::Agent, "World"),
            notices[7].clone(),
            ThreadMessage::new(MessageRole::User, "Notice 7"),
        ];
        let ids = MessageIds::default();
        let rows = persisted_rows(&messages, &notices, &ids);
        assert_eq!(
            rows,
            vec![
                Some(PersistedRow { index: 0, id: 1 }),
                None,
                Some(PersistedRow { index: 1, id: 2 }),
                None,
                Some(PersistedRow { index: 2, id: 3 }),
            ]
        );

        let no_notice_rows = persisted_rows(&messages, &[], &ids);
        assert_eq!(no_notice_rows.len(), messages.len());
        assert!(no_notice_rows.iter().all(Option::is_some));
    }
}
