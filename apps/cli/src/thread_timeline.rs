//! Thin Rust presentation adapter for daemon-owned session timelines.
//!
//! Canonical timeline hydration, presentation-journal replay, and `llmHistory`
//! fallback projection run inside the TypeScript daemon (`@spiritagent/sessions`
//! / `@spiritagent/server`) and arrive as `projectedMessages`. This module keeps
//! only the minimal wire structs, local shell-card presentation normalization,
//! outgoing turn serialization, and incremental `TimelinePushState` diffing.

use crate::host_runtime::normalize_shell_tool_snapshot;
use crate::rewind::{
    ConversationMessageRole, ConversationMessageSnapshot, MessageAuxSnapshot, ToolBlockSnapshot,
};

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedTimelineRow {
    pub row_id: String,
    pub message_id: usize,
    pub turn_id: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub segment_id: Option<u64>,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section: Option<String>,
    pub created_order: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    pub pending: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<ToolBlockSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aux: Option<MessageAuxSnapshot>,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedTimelineSegment {
    pub segment_id: u64,
    pub turn_id: u64,
    pub kind: String,
    pub status: String,
    pub created_order: u64,
    pub rows: Vec<PersistedTimelineRow>,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedTimelineTurn {
    pub turn_id: u64,
    pub created_order: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_row: Option<PersistedTimelineRow>,
    pub segments: Vec<PersistedTimelineSegment>,
}

/// Normalizes daemon-projected conversation messages for CLI terminal rendering.
pub fn normalize_projected_messages(
    mut messages: Vec<ConversationMessageSnapshot>,
) -> Vec<ConversationMessageSnapshot> {
    for message in &mut messages {
        if let Some(tool) = message.tool.as_mut() {
            normalize_shell_tool_snapshot(tool);
        }
        message.aux = sanitize_aux(message.aux.as_ref());
    }
    messages
}

/// Resolves conversation messages from a daemon response: prefers canonical
/// `projectedMessages` from `@spiritagent/server`, falling back to minimal row
/// extraction from raw timeline turns only when `projectedMessages` is absent.
pub fn resolve_projected_messages(
    projected_messages: Option<Vec<ConversationMessageSnapshot>>,
    fallback_timeline: Option<&[PersistedTimelineTurn]>,
) -> Vec<ConversationMessageSnapshot> {
    if let Some(projected) = projected_messages {
        return normalize_projected_messages(projected);
    }
    fallback_timeline
        .map(hydrate_desktop_messages_from_timeline)
        .unwrap_or_default()
}

pub fn normalize_desktop_messages_for_persistence(
    messages: &[ConversationMessageSnapshot],
) -> Vec<ConversationMessageSnapshot> {
    messages
        .iter()
        .filter(|message| {
            let aux = sanitize_aux(message.aux.as_ref());
            !(message.role == ConversationMessageRole::Assistant
                && message.content.trim().is_empty()
                && message.tool.is_none()
                && aux.is_none())
        })
        .map(|message| ConversationMessageSnapshot {
            id: message.id,
            role: message.role,
            content: message.content.clone(),
            tool: message.tool.clone(),
            aux: sanitize_aux(message.aux.as_ref()),
            pending: false,
        })
        .collect()
}

pub fn build_persisted_timeline(
    messages: &[ConversationMessageSnapshot],
) -> Vec<PersistedTimelineTurn> {
    let normalized = normalize_desktop_messages_for_persistence(messages);
    let mut turns = Vec::new();
    let mut current_turn: Option<PersistedTimelineTurn> = None;
    let mut current_segment: Option<PersistedTimelineSegment> = None;
    let mut next_turn_id = 1u64;
    let mut next_segment_id = 1u64;
    let mut next_row_id = 1u64;
    let mut next_created_order = 0u64;

    let push_segment = |turn: &mut PersistedTimelineTurn, segment: PersistedTimelineSegment| {
        if !segment.rows.is_empty() {
            turn.segments.push(segment);
        }
    };

    for message in normalized {
        if message.role == ConversationMessageRole::User {
            if let Some(mut turn) = current_turn.take() {
                if let Some(segment) = current_segment.take() {
                    push_segment(&mut turn, segment);
                }
                turns.push(turn);
            }
            current_turn = Some(PersistedTimelineTurn {
                turn_id: next_turn_id,
                created_order: next_created_order,
                completed_at: None,
                user_row: Some(PersistedTimelineRow {
                    row_id: format!("row-{next_row_id}"),
                    message_id: message.id,
                    turn_id: next_turn_id,
                    segment_id: None,
                    kind: "user".to_string(),
                    section: None,
                    created_order: next_created_order,
                    content: Some(message.content.clone()),
                    pending: false,
                    tool: None,
                    aux: None,
                }),
                segments: Vec::new(),
            });
            next_turn_id += 1;
            next_row_id += 1;
            next_created_order += 1;
            continue;
        }

        if current_segment.is_none() {
            let turn_id = if let Some(turn) = current_turn.as_ref() {
                turn.turn_id
            } else {
                let id = next_turn_id;
                current_turn = Some(PersistedTimelineTurn {
                    turn_id: id,
                    created_order: next_created_order,
                    completed_at: None,
                    user_row: None,
                    segments: Vec::new(),
                });
                next_turn_id += 1;
                next_created_order += 1;
                id
            };
            current_segment = Some(PersistedTimelineSegment {
                segment_id: next_segment_id,
                turn_id,
                kind: "initial".to_string(),
                status: "completed".to_string(),
                created_order: next_created_order,
                rows: Vec::new(),
            });
            next_segment_id += 1;
            next_created_order += 1;
        }

        if let (Some(turn), Some(segment)) = (current_turn.as_mut(), current_segment.as_mut())
            && let Some(row) = row_from_assistant_message(
                message,
                turn.turn_id,
                segment.segment_id,
                next_created_order,
                next_row_id,
            )
        {
            segment.rows.push(row);
            next_row_id += 1;
            next_created_order += 1;
        }
    }

    if let Some(mut turn) = current_turn.take() {
        if let Some(segment) = current_segment.take() {
            push_segment(&mut turn, segment);
        }
        if turn.user_row.is_some() || !turn.segments.is_empty() {
            turns.push(turn);
        }
    }

    turns
}

fn row_from_assistant_message(
    message: ConversationMessageSnapshot,
    turn_id: u64,
    segment_id: u64,
    created_order: u64,
    row_id_num: u64,
) -> Option<PersistedTimelineRow> {
    let base = |kind: &str, section: Option<&str>| PersistedTimelineRow {
        row_id: format!("row-{row_id_num}"),
        message_id: message.id,
        turn_id,
        segment_id: Some(segment_id),
        kind: kind.to_string(),
        section: section.map(str::to_string),
        created_order,
        content: None,
        pending: false,
        tool: None,
        aux: None,
    };

    if let Some(tool) = message.tool {
        return Some(PersistedTimelineRow {
            tool: Some(tool),
            ..base("tool", Some("tools"))
        });
    }

    let aux = sanitize_aux(message.aux.as_ref());
    if message.content.trim().is_empty() {
        let aux = aux?;
        if aux.finish_task_notice.is_some() {
            return Some(PersistedTimelineRow {
                aux: Some(aux),
                ..base("assistant-text", Some("after-tools"))
            });
        }
        if aux.compaction.is_some() {
            return Some(PersistedTimelineRow {
                aux: Some(MessageAuxSnapshot {
                    compaction: aux.compaction,
                    ..Default::default()
                }),
                ..base("assistant-compaction", Some("before-tools"))
            });
        }
        if aux.thinking.is_some() {
            return Some(PersistedTimelineRow {
                aux: Some(MessageAuxSnapshot {
                    thinking: aux.thinking,
                    ..Default::default()
                }),
                ..base("assistant-thinking", Some("before-tools"))
            });
        }
        return None;
    }

    Some(PersistedTimelineRow {
        content: Some(message.content),
        aux,
        ..base("assistant-text", Some("after-tools"))
    })
}

pub fn hydrate_desktop_messages_from_timeline(
    timeline: &[PersistedTimelineTurn],
) -> Vec<ConversationMessageSnapshot> {
    let mut messages = Vec::new();
    for turn in timeline {
        if let Some(user_row) = turn.user_row.as_ref()
            && let Some(message) = row_to_message(user_row)
        {
            messages.push(message);
        }
        for segment in &turn.segments {
            for row in &segment.rows {
                if let Some(message) = row_to_message(row) {
                    messages.push(message);
                }
            }
        }
    }
    messages
}

fn row_to_message(row: &PersistedTimelineRow) -> Option<ConversationMessageSnapshot> {
    if row.pending {
        return None;
    }
    match row.kind.as_str() {
        "user" => {
            let content = row.content.as_deref()?.trim();
            if content.is_empty() {
                return None;
            }
            Some(ConversationMessageSnapshot {
                id: row.message_id,
                role: ConversationMessageRole::User,
                content: content.to_string(),
                tool: None,
                aux: None,
                pending: false,
            })
        }
        "assistant-text" => {
            let aux = sanitize_aux(row.aux.as_ref());
            let content = row.content.as_deref().unwrap_or("").trim();
            if content.is_empty()
                && aux
                    .as_ref()
                    .and_then(|value| value.finish_task_notice.as_deref())
                    .is_none()
            {
                return None;
            }
            Some(ConversationMessageSnapshot {
                id: row.message_id,
                role: ConversationMessageRole::Assistant,
                content: content.to_string(),
                tool: None,
                aux,
                pending: false,
            })
        }
        "assistant-thinking" | "assistant-compaction" => Some(ConversationMessageSnapshot {
            id: row.message_id,
            role: ConversationMessageRole::Assistant,
            content: String::new(),
            tool: None,
            aux: sanitize_aux(row.aux.as_ref()),
            pending: false,
        }),
        "tool" => {
            let mut tool = row.tool.clone();
            if let Some(tool) = tool.as_mut() {
                normalize_shell_tool_snapshot(tool);
            }
            Some(ConversationMessageSnapshot {
                id: row.message_id,
                role: ConversationMessageRole::Assistant,
                content: String::new(),
                tool,
                aux: None,
                pending: false,
            })
        }
        _ => None,
    }
}

pub fn derive_archive_projection(
    messages: &[ConversationMessageSnapshot],
) -> (
    Vec<(String, String)>,
    Vec<crate::ports::AssistantAuxArchiveEntry>,
) {
    let mut archive_messages = Vec::new();
    let mut assistant_aux = Vec::new();
    for message in messages {
        if message.role == ConversationMessageRole::User {
            archive_messages.push(("user".to_string(), message.content.clone()));
            continue;
        }
        if message.tool.is_some() {
            continue;
        }
        let aux = sanitize_aux(message.aux.as_ref());
        if message.content.trim().is_empty() && aux.is_none() {
            continue;
        }
        let index = archive_messages.len();
        archive_messages.push(("assistant".to_string(), message.content.clone()));
        if let Some(aux) = aux {
            assistant_aux.push(crate::ports::AssistantAuxArchiveEntry {
                message_index: index,
                thinking: aux.thinking,
                compaction: aux.compaction,
                finish_task_notice: aux.finish_task_notice,
            });
        }
    }
    (archive_messages, assistant_aux)
}

/// Re-projects a view restored from stored turns so incremental push diffs
/// match this client's canonical serialized representation.
pub(crate) fn reproject_stored_timeline(
    stored: &[PersistedTimelineTurn],
) -> Vec<PersistedTimelineTurn> {
    let stored_view = hydrate_desktop_messages_from_timeline(stored);
    let (messages, assistant_aux_by_message) = crate::rewind::restore_conversation(&stored_view);
    let mut snapshots =
        crate::rewind::conversation_snapshots(&messages, &assistant_aux_by_message, None);
    crate::rewind::MessageIds::from_snapshots(&stored_view).apply(&mut snapshots);
    build_persisted_timeline(&snapshots)
}

/// Tracks which turns the daemon already holds so pushes send only newly added
/// or modified turns without overwriting turns authored by other clients.
#[derive(Debug, Default)]
pub(crate) struct TimelinePushState {
    known_turns: Vec<String>,
    position_offset: isize,
    protected_turns: usize,
    pending: PendingPush,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum PendingPush {
    #[default]
    None,
    Due,
    Failed,
}

#[derive(Debug)]
pub(crate) struct TimelinePush {
    pub(crate) turn_count: usize,
    pub(crate) turns: Vec<(usize, serde_json::Value)>,
    known_turns: Vec<String>,
}

impl TimelinePushState {
    pub(crate) fn from_stored(stored_turns: usize, projected: &[PersistedTimelineTurn]) -> Self {
        let known_turns = serialize_turns(projected);
        let aligned = known_turns.len() == stored_turns;
        Self {
            position_offset: stored_turns as isize - known_turns.len() as isize,
            protected_turns: if aligned { 0 } else { known_turns.len() },
            known_turns,
            pending: PendingPush::None,
        }
    }

    pub(crate) fn mark_due(&mut self) {
        self.pending = PendingPush::Due;
    }

    pub(crate) fn is_due(&self) -> bool {
        self.pending == PendingPush::Due
    }

    pub(crate) fn is_pending(&self) -> bool {
        self.pending != PendingPush::None
    }

    pub(crate) fn push<T>(
        &mut self,
        timeline: &[PersistedTimelineTurn],
        send: impl FnOnce(&TimelinePush) -> anyhow::Result<T>,
    ) -> anyhow::Result<Option<T>> {
        let Some(push) = self.plan(timeline) else {
            self.pending = PendingPush::None;
            return Ok(None);
        };
        match send(&push) {
            Ok(sent) => {
                self.known_turns = push.known_turns;
                self.pending = PendingPush::None;
                Ok(Some(sent))
            }
            Err(err) => {
                self.pending = PendingPush::Failed;
                Err(err)
            }
        }
    }

    pub(crate) fn stored_turns_before(&self, projected_index: usize) -> usize {
        (projected_index as isize + self.position_offset).max(0) as usize
    }

    fn plan(&self, timeline: &[PersistedTimelineTurn]) -> Option<TimelinePush> {
        if timeline.len() < self.protected_turns {
            return None;
        }
        let known_turns = serialize_turns(timeline);
        let turns = timeline
            .iter()
            .zip(&known_turns)
            .enumerate()
            .skip(self.protected_turns)
            .filter(|(index, (_, serialized))| self.known_turns.get(*index) != Some(*serialized))
            .map(|(index, (turn, _))| {
                (
                    self.stored_turns_before(index),
                    serde_json::to_value(turn).unwrap_or(serde_json::Value::Null),
                )
            })
            .collect::<Vec<_>>();
        if turns.is_empty() && known_turns.len() == self.known_turns.len() {
            return None;
        }
        Some(TimelinePush {
            turn_count: self.stored_turns_before(known_turns.len()),
            turns,
            known_turns,
        })
    }
}

fn serialize_turns(turns: &[PersistedTimelineTurn]) -> Vec<String> {
    turns
        .iter()
        .map(|turn| serde_json::to_string(turn).unwrap_or_default())
        .collect()
}

fn sanitize_aux(aux: Option<&MessageAuxSnapshot>) -> Option<MessageAuxSnapshot> {
    let aux = aux?;
    let thinking = aux.thinking.clone().filter(|v| !v.trim().is_empty());
    let compaction = aux.compaction.clone().filter(|v| !v.trim().is_empty());
    let finish_task_notice = aux
        .finish_task_notice
        .clone()
        .filter(|v| !v.trim().is_empty());
    let turn_error = aux.turn_error.filter(|v| *v);
    let turn_error_detail = aux.turn_error_detail.clone();
    if thinking.is_none()
        && compaction.is_none()
        && finish_task_notice.is_none()
        && turn_error.is_none()
        && turn_error_detail.is_none()
    {
        None
    } else {
        Some(MessageAuxSnapshot {
            thinking,
            compaction,
            finish_task_notice,
            turn_error,
            turn_error_detail,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rewind::ToolBlockSnapshotPhase;

    fn snapshot(
        id: usize,
        role: ConversationMessageRole,
        content: &str,
    ) -> ConversationMessageSnapshot {
        ConversationMessageSnapshot {
            id,
            role,
            content: content.to_string(),
            tool: None,
            aux: None,
            pending: false,
        }
    }

    fn exchanges(texts: &[(&str, &str)]) -> Vec<PersistedTimelineTurn> {
        let mut messages = Vec::new();
        for (question, answer) in texts {
            let id = messages.len() + 1;
            messages.push(snapshot(id, ConversationMessageRole::User, question));
            messages.push(snapshot(id + 1, ConversationMessageRole::Assistant, answer));
        }
        build_persisted_timeline(&messages)
    }

    #[test]
    fn resolve_projected_messages_prefers_daemon_projection_and_normalizes_shell_cards() {
        let projected = vec![
            snapshot(1, ConversationMessageRole::User, "Run echo"),
            ConversationMessageSnapshot {
                id: 2,
                role: ConversationMessageRole::Assistant,
                content: String::new(),
                tool: Some(ToolBlockSnapshot {
                    metadata: Default::default(),
                    tool_call_id: Some("sh-1".to_string()),
                    parent_tool_call_id: None,
                    tool_name: "shell".to_string(),
                    provider_tool_label: None,
                    phase: ToolBlockSnapshotPhase::Succeeded,
                    headline: "echo hi".to_string(),
                    detail_lines: Vec::new(),
                    image_paths: Vec::new(),
                    video_paths: Vec::new(),
                    args_excerpt: None,
                    output_excerpt: Some(
                        r#"{"terminal":"zsh","workspace":"/repo","command":"echo hi","exitCode":0,"output":"hi\n"}"#
                            .to_string(),
                    ),
                    suppress_expand: None,
                }),
                aux: None,
                pending: false,
            },
        ];

        let resolved = resolve_projected_messages(Some(projected), None);
        assert_eq!(resolved.len(), 2);
        let tool = resolved[1].tool.as_ref().expect("tool block");
        assert_eq!(tool.output_excerpt.as_deref(), Some("hi\n"));
    }

    #[test]
    fn build_persisted_timeline_roundtrips_tool_and_aux_metadata() {
        let messages = vec![
            snapshot(1, ConversationMessageRole::User, "hello"),
            ConversationMessageSnapshot {
                id: 2,
                role: ConversationMessageRole::Assistant,
                content: String::new(),
                tool: Some(ToolBlockSnapshot {
                    metadata: Default::default(),
                    tool_call_id: Some("call-1".to_string()),
                    parent_tool_call_id: Some("exec-1".to_string()),
                    tool_name: "read_file".to_string(),
                    provider_tool_label: Some("Reader".to_string()),
                    phase: ToolBlockSnapshotPhase::Succeeded,
                    headline: "Read".to_string(),
                    detail_lines: Vec::new(),
                    image_paths: Vec::new(),
                    video_paths: Vec::new(),
                    args_excerpt: None,
                    output_excerpt: None,
                    suppress_expand: Some(true),
                }),
                aux: None,
                pending: false,
            },
            ConversationMessageSnapshot {
                id: 3,
                role: ConversationMessageRole::Assistant,
                content: "answer".to_string(),
                tool: None,
                aux: Some(MessageAuxSnapshot {
                    finish_task_notice: Some("Done".to_string()),
                    ..Default::default()
                }),
                pending: false,
            },
        ];

        let timeline = build_persisted_timeline(&messages);
        let hydrated = hydrate_desktop_messages_from_timeline(&timeline);
        assert_eq!(hydrated.len(), 3);
        let tool = hydrated[1].tool.as_ref().expect("tool");
        assert_eq!(tool.parent_tool_call_id.as_deref(), Some("exec-1"));
        assert_eq!(tool.provider_tool_label.as_deref(), Some("Reader"));
        assert_eq!(
            hydrated[2]
                .aux
                .as_ref()
                .and_then(|a| a.finish_task_notice.as_deref()),
            Some("Done")
        );
    }

    #[test]
    fn timeline_push_sends_only_changed_and_new_turns() {
        let stored = exchanges(&[("First", "Done."), ("Second", "Done again.")]);
        let mut state = TimelinePushState::from_stored(stored.len(), &stored);
        assert!(state.plan(&stored).is_none());

        let grown = exchanges(&[
            ("First", "Done."),
            ("Second", "Done again."),
            ("Third", "Working"),
        ]);
        let push = state.plan(&grown).expect("new turn planned");
        assert_eq!(push.turn_count, 3);
        assert_eq!(
            push.turns.iter().map(|(pos, _)| *pos).collect::<Vec<_>>(),
            vec![2]
        );
        state.push(&grown, |_| Ok(())).expect("push succeeds");
        assert!(state.plan(&grown).is_none());
    }

    #[test]
    fn timeline_push_retains_pending_state_on_failure_and_protects_unaligned_prefix() {
        let projected = exchanges(&[("First", "Done."), ("Second", "Done again.")]);
        let mut state = TimelinePushState::from_stored(3, &projected);
        assert_eq!(state.stored_turns_before(2), 3);

        let rewritten = exchanges(&[("First", "Rewritten."), ("Second", "Done again.")]);
        assert!(state.plan(&rewritten).is_none());

        state.mark_due();
        let grown = exchanges(&[
            ("First", "Rewritten."),
            ("Second", "Done again."),
            ("Third", "Finished."),
        ]);
        assert!(
            state
                .push(&grown, |_| -> anyhow::Result<()> {
                    Err(anyhow::anyhow!("offline"))
                })
                .is_err()
        );
        assert!(!state.is_due());
        assert!(state.is_pending());

        let mut sent_positions = Vec::new();
        state
            .push(&grown, |push| {
                sent_positions = push.turns.iter().map(|(pos, _)| *pos).collect();
                Ok(())
            })
            .expect("retry succeeds");
        assert_eq!(sent_positions, vec![3]);
        assert!(!state.is_pending());
    }

    #[test]
    fn empty_content_finish_task_notice_preserves_sibling_aux_fields() {
        let messages = vec![
            ConversationMessageSnapshot {
                id: 1,
                role: ConversationMessageRole::User,
                content: "finish up".to_string(),
                tool: None,
                aux: None,
                pending: false,
            },
            ConversationMessageSnapshot {
                id: 2,
                role: ConversationMessageRole::Assistant,
                content: "   ".to_string(),
                tool: None,
                aux: Some(MessageAuxSnapshot {
                    thinking: Some("final verification".to_string()),
                    compaction: Some("compacted summary".to_string()),
                    finish_task_notice: Some("All checks passed".to_string()),
                    turn_error: Some(true),
                    turn_error_detail: Some(crate::rewind::TurnErrorDetailSnapshot {
                        code: Some("rate_limited".to_string()),
                        status: Some(429),
                        ..Default::default()
                    }),
                }),
                pending: false,
            },
        ];

        let timeline = build_persisted_timeline(&messages);
        let hydrated = hydrate_desktop_messages_from_timeline(&timeline);
        assert_eq!(hydrated.len(), 2);
        let aux = hydrated[1].aux.as_ref().expect("aux preserved");
        assert_eq!(aux.thinking.as_deref(), Some("final verification"));
        assert_eq!(aux.compaction.as_deref(), Some("compacted summary"));
        assert_eq!(aux.finish_task_notice.as_deref(), Some("All checks passed"));
        assert_eq!(aux.turn_error, Some(true));
        assert_eq!(
            aux.turn_error_detail
                .as_ref()
                .and_then(|d| d.code.as_deref()),
            Some("rate_limited")
        );
    }
}
