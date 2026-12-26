//! The daemon hydrates timelines and replays the presentation journal. The CLI
//! normalizes shell cards and sends incremental changes to the projected turns.

use std::collections::{HashMap, hash_map::DefaultHasher};
use std::hash::{Hash, Hasher};

use crate::host_runtime::normalize_shell_tool_snapshot;
use crate::rewind::{
    ConversationMessageRole, ConversationMessageSnapshot, MessageAuxSnapshot, PersistedRow,
    ToolBlockSnapshot, TurnErrorDetailSnapshot,
};
use crate::view::{AssistantAuxData, MessageRole, MessageSender, ThreadMessage};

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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sender: Option<MessageSender>,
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

/// An empty session may omit `projectedMessages`.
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

pub fn normalize_desktop_messages_for_persistence(
    messages: &[ConversationMessageSnapshot],
) -> Vec<ConversationMessageSnapshot> {
    messages
        .iter()
        .filter_map(|message| {
            let aux = sanitize_aux(message.aux.as_ref());
            if message.role == ConversationMessageRole::Assistant
                && message.content.trim().is_empty()
                && message.tool.is_none()
                && aux.is_none()
            {
                return None;
            }
            Some(ConversationMessageSnapshot {
                id: message.id,
                role: message.role,
                content: message.content.clone(),
                sender: message.sender.clone(),
                tool: message.tool.clone(),
                aux,
                pending: false,
            })
        })
        .collect()
}

/// Counts persisted timeline turns in O(N) with zero message/tool/aux cloning, matching
/// `build_persisted_timeline(messages).len()` exactly.
pub fn count_persisted_timeline_turns(messages: &[ConversationMessageSnapshot]) -> usize {
    let mut turns = 0usize;
    let mut has_current_turn = false;
    let mut current_turn_has_user = false;
    let mut current_turn_has_rows = false;

    for message in messages {
        if message.role == ConversationMessageRole::Assistant
            && message.content.trim().is_empty()
            && message.tool.is_none()
            && !has_non_empty_aux(message.aux.as_ref())
        {
            continue;
        }
        if message.role == ConversationMessageRole::User {
            if has_current_turn {
                turns += 1;
            }
            has_current_turn = true;
            current_turn_has_user = true;
            current_turn_has_rows = false;
            continue;
        }

        if !has_current_turn {
            has_current_turn = true;
            current_turn_has_user = false;
            current_turn_has_rows = false;
        }
        if assistant_message_produces_row(
            &message.content,
            message.tool.is_some(),
            message.aux.as_ref(),
        ) {
            current_turn_has_rows = true;
        }
    }

    if has_current_turn && (current_turn_has_user || current_turn_has_rows) {
        turns += 1;
    }
    turns
}

/// Zero-clone O(N) counter for `turn_rewind_target`, matching
/// `build_persisted_timeline(&persisted_snapshots(conversation_snapshots(messages, aux, None), rows)).len()`.
pub fn count_persisted_timeline_turns_from_view(
    messages: &[ThreadMessage],
    assistant_aux_by_message: &HashMap<usize, AssistantAuxData>,
    rows: &[Option<PersistedRow>],
) -> usize {
    let mut turns = 0usize;
    let mut has_current_turn = false;
    let mut current_turn_has_user = false;
    let mut current_turn_has_rows = false;

    for ((index, message), row) in messages.iter().enumerate().zip(rows) {
        if row.is_none() {
            continue;
        }
        if message.role == MessageRole::User {
            if has_current_turn {
                turns += 1;
            }
            has_current_turn = true;
            current_turn_has_user = true;
            current_turn_has_rows = false;
            continue;
        }

        let aux = assistant_aux_by_message.get(&index);
        let has_tool = message.tool_block.is_some();
        let content_empty = message.content.trim().is_empty();
        if content_empty && !has_tool && !has_non_empty_aux_data(aux) {
            continue;
        }
        if !has_current_turn {
            has_current_turn = true;
            current_turn_has_user = false;
            current_turn_has_rows = false;
        }
        if has_tool
            || !content_empty
            || aux.is_some_and(|a| {
                a.compaction
                    .as_deref()
                    .is_some_and(|v| !v.trim().is_empty())
                    || a.thinking.as_deref().is_some_and(|v| !v.trim().is_empty())
            })
        {
            current_turn_has_rows = true;
        }
    }

    if has_current_turn && (current_turn_has_user || current_turn_has_rows) {
        turns += 1;
    }
    turns
}

pub fn build_persisted_timeline(
    messages: &[ConversationMessageSnapshot],
) -> Vec<PersistedTimelineTurn> {
    build_timeline_suffix(messages, 0, TurnBaseline::default())
}

fn build_timeline_suffix(
    messages: &[ConversationMessageSnapshot],
    retained: usize,
    prefix: TurnBaseline,
) -> Vec<PersistedTimelineTurn> {
    let mut turns = Vec::new();
    let mut current_turn: Option<PersistedTimelineTurn> = None;
    let mut current_segment: Option<PersistedTimelineSegment> = None;
    let mut next_turn_id = retained as u64 + 1;
    let mut next_segment_id = prefix.segments + 1;
    let mut next_row_id = prefix.rows as u64 + 1;
    let mut next_created_order = prefix.next_order;

    let push_segment = |turn: &mut PersistedTimelineTurn, segment: PersistedTimelineSegment| {
        if !segment.rows.is_empty() {
            turn.segments.push(segment);
        }
    };

    for message in messages {
        if message.role == ConversationMessageRole::Assistant
            && message.content.trim().is_empty()
            && message.tool.is_none()
            && !has_non_empty_aux(message.aux.as_ref())
        {
            continue;
        }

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
                    sender: message.sender.clone(),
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

fn assistant_message_produces_row(
    content: &str,
    has_tool: bool,
    aux: Option<&MessageAuxSnapshot>,
) -> bool {
    if has_tool || !content.trim().is_empty() {
        return true;
    }
    aux.is_some_and(|a| {
        a.compaction
            .as_deref()
            .is_some_and(|v| !v.trim().is_empty())
            || a.thinking.as_deref().is_some_and(|v| !v.trim().is_empty())
    })
}

fn row_from_assistant_message(
    message: &ConversationMessageSnapshot,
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
        sender: None,
        tool: None,
        aux: None,
    };

    if let Some(tool) = &message.tool {
        return Some(PersistedTimelineRow {
            sender: None,
            tool: Some(tool.clone()),
            ..base("tool", Some("tools"))
        });
    }

    let aux = sanitize_aux(message.aux.as_ref());
    if message.content.trim().is_empty() {
        let aux = aux?;
        if aux.compaction.is_some() {
            return Some(PersistedTimelineRow {
                aux: Some(MessageAuxSnapshot {
                    compaction: aux.compaction,
                    ..Default::default()
                }),
                // Standalone summaries keep their position on daemon reload.
                ..base("assistant-compaction", None)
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
        content: Some(message.content.clone()),
        aux,
        ..base("assistant-text", Some("after-tools"))
    })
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
            });
        }
    }
    (archive_messages, assistant_aux)
}

/// Serialize the projected turns in the same form used for incremental pushes.
fn reproject_view_timeline(
    view: &[ConversationMessageSnapshot],
    retained: usize,
    prefix: TurnBaseline,
) -> Vec<PersistedTimelineTurn> {
    let (messages, assistant_aux_by_message) = crate::rewind::restore_conversation(view);
    let mut snapshots =
        crate::rewind::conversation_snapshots(&messages, &assistant_aux_by_message, None);
    crate::rewind::MessageIds::from_snapshots(view).apply(&mut snapshots);
    build_timeline_suffix(&snapshots, retained, prefix)
}

/// Resume the CLI's generated row and segment numbering at a stored turn
/// boundary so a suffix hashes identically to the same turns in a full push.
#[derive(Clone, Copy, Debug, Default)]
struct TurnBaseline {
    hash: Option<u64>,
    last_id: usize,
    rows: usize,
    segments: u64,
    next_order: u64,
}

impl TurnBaseline {
    fn append(self, turn: &PersistedTimelineTurn) -> Self {
        let last = turn
            .segments
            .last()
            .and_then(|s| s.rows.last())
            .or(turn.user_row.as_ref());
        Self {
            hash: Some(hash_timeline_turn(turn)),
            last_id: last.map_or(0, |row| row.message_id),
            rows: self.rows
                + usize::from(turn.user_row.is_some())
                + turn.segments.iter().map(|s| s.rows.len()).sum::<usize>(),
            segments: self.segments + turn.segments.len() as u64,
            next_order: last.map_or(turn.created_order, |row| row.created_order) + 1,
        }
    }
}

/// Tracks which turns the daemon already holds via 64-bit structural hashes so
/// pushes send only newly added or modified turns without retaining serialized
/// session JSON in memory or re-serializing unchanged turns.
#[derive(Debug, Default)]
pub(crate) struct TimelinePushState {
    known_turns: Vec<TurnBaseline>,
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
    new_len: usize,
    changed: Vec<(usize, TurnBaseline)>,
}

impl TimelinePushState {
    fn from_stored(stored_turns: usize, projected: &[PersistedTimelineTurn]) -> Self {
        let protected_turns = if projected.len() == stored_turns {
            0
        } else {
            projected.len()
        };
        let mut state = Self {
            position_offset: stored_turns as isize - projected.len() as isize,
            protected_turns,
            known_turns: Vec::with_capacity(projected.len()),
            pending: PendingPush::None,
        };
        if protected_turns > 0 {
            // Protected turns are never diffed or used as suffix anchors.
            state
                .known_turns
                .resize(protected_turns, TurnBaseline::default());
        } else {
            state.extend(projected);
        }
        state
    }

    fn extend(&mut self, turns: &[PersistedTimelineTurn]) {
        for turn in turns {
            let prefix = self.known_turns.last().copied().unwrap_or_default();
            self.known_turns.push(prefix.append(turn));
        }
    }

    pub(crate) fn from_view(
        stored_turns: usize,
        view: &[ConversationMessageSnapshot],
        stored_messages: Option<usize>,
    ) -> Self {
        if stored_turns == 0 {
            return Self::default();
        }
        let count = stored_messages.unwrap_or(view.len()).min(view.len());
        let projected = reproject_view_timeline(&view[..count], 0, TurnBaseline::default());
        let mut state = Self::from_stored(stored_turns, &projected);
        // Replay can edit the last assistant or tool in place, even if the
        // number of messages did not change. Include it in the next push.
        if stored_messages.is_some()
            && let Some(last) = state.known_turns.last_mut()
        {
            last.hash = None;
        }
        state
    }

    pub(crate) fn apply_suffix(
        &mut self,
        anchor: PersistedRow,
        stored_turns: usize,
        suffix: &[ConversationMessageSnapshot],
    ) -> bool {
        if self.protected_turns != 0
            || self.position_offset != 0
            || suffix
                .first()
                .is_some_and(|m| m.role != ConversationMessageRole::User)
        {
            return false;
        }
        let Some(retained) = stored_turns.checked_sub(count_persisted_timeline_turns(suffix))
        else {
            return false;
        };
        let Some(prefix) = retained
            .checked_sub(1)
            .and_then(|i| self.known_turns.get(i))
            .copied()
        else {
            return false;
        };
        if prefix.hash.is_none() || prefix.last_id != anchor.id || prefix.rows != anchor.index + 1 {
            return false;
        }
        let projected = reproject_view_timeline(suffix, retained, prefix);
        self.known_turns.truncate(retained);
        self.extend(&projected);
        self.pending = PendingPush::None;
        true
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
                self.known_turns
                    .resize(push.new_len, TurnBaseline::default());
                for &(index, baseline) in &push.changed {
                    self.known_turns[index] = baseline;
                }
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
        let mut turns = Vec::new();
        let mut changed = Vec::new();
        let mut prefix = self.known_turns[..self.protected_turns]
            .last()
            .copied()
            .unwrap_or_default();

        for (index, turn) in timeline.iter().enumerate().skip(self.protected_turns) {
            prefix = prefix.append(turn);
            if self.known_turns.get(index).and_then(|t| t.hash) != prefix.hash {
                changed.push((index, prefix));
                turns.push((
                    self.stored_turns_before(index),
                    serde_json::to_value(turn).unwrap_or(serde_json::Value::Null),
                ));
            }
        }
        if turns.is_empty() && timeline.len() == self.known_turns.len() {
            return None;
        }
        Some(TimelinePush {
            turn_count: self.stored_turns_before(timeline.len()),
            turns,
            new_len: timeline.len(),
            changed,
        })
    }
}

fn hash_json_value(value: &serde_json::Value, h: &mut DefaultHasher) {
    match value {
        serde_json::Value::Null => 0u8.hash(h),
        serde_json::Value::Bool(b) => {
            1u8.hash(h);
            b.hash(h);
        }
        serde_json::Value::Number(n) => {
            2u8.hash(h);
            if let Some(u) = n.as_u64() {
                0u8.hash(h);
                u.hash(h);
            } else if let Some(i) = n.as_i64() {
                1u8.hash(h);
                i.hash(h);
            } else if let Some(f) = n.as_f64() {
                2u8.hash(h);
                f.to_bits().hash(h);
            }
        }
        serde_json::Value::String(s) => {
            3u8.hash(h);
            s.len().hash(h);
            s.hash(h);
        }
        serde_json::Value::Array(items) => {
            4u8.hash(h);
            items.len().hash(h);
            for item in items {
                hash_json_value(item, h);
            }
        }
        serde_json::Value::Object(map) => {
            5u8.hash(h);
            map.len().hash(h);
            for (k, v) in map {
                k.len().hash(h);
                k.hash(h);
                hash_json_value(v, h);
            }
        }
    }
}

fn hash_tool_snapshot(tool: &ToolBlockSnapshot, h: &mut DefaultHasher) {
    let ToolBlockSnapshot {
        metadata,
        tool_call_id,
        parent_tool_call_id,
        tool_name,
        tool_card_headlines,
        artifact,
        phase,
        headline,
        detail_lines,
        image_paths,
        video_paths,
        args_excerpt,
        output_excerpt,
        suppress_expand,
    } = tool;
    metadata.len().hash(h);
    for (k, v) in metadata {
        k.len().hash(h);
        k.hash(h);
        hash_json_value(v, h);
    }
    tool_call_id.hash(h);
    parent_tool_call_id.hash(h);
    tool_name.hash(h);
    tool_card_headlines.hash(h);
    artifact.hash(h);
    (*phase as u8).hash(h);
    headline.hash(h);
    detail_lines.hash(h);
    image_paths.hash(h);
    video_paths.hash(h);
    args_excerpt.hash(h);
    output_excerpt.hash(h);
    suppress_expand.hash(h);
}

fn hash_aux_snapshot(aux: &MessageAuxSnapshot, h: &mut DefaultHasher) {
    let MessageAuxSnapshot {
        thinking,
        compaction,
        turn_error,
        turn_error_detail,
    } = aux;
    thinking.hash(h);
    compaction.hash(h);
    turn_error.hash(h);
    if let Some(TurnErrorDetailSnapshot {
        code,
        status,
        param,
        request_id,
        provider_id,
    }) = turn_error_detail
    {
        1u8.hash(h);
        code.hash(h);
        status.hash(h);
        param.hash(h);
        request_id.hash(h);
        provider_id.hash(h);
    } else {
        0u8.hash(h);
    }
}

fn hash_timeline_row(row: &PersistedTimelineRow, h: &mut DefaultHasher) {
    let PersistedTimelineRow {
        row_id,
        message_id,
        turn_id,
        segment_id,
        kind,
        section,
        created_order,
        content,
        sender,
        pending,
        tool,
        aux,
    } = row;
    row_id.hash(h);
    message_id.hash(h);
    turn_id.hash(h);
    segment_id.hash(h);
    kind.hash(h);
    section.hash(h);
    created_order.hash(h);
    content.hash(h);
    sender.hash(h);
    pending.hash(h);
    match tool {
        Some(tool) => {
            1u8.hash(h);
            hash_tool_snapshot(tool, h);
        }
        None => 0u8.hash(h),
    }
    match aux {
        Some(aux) => {
            1u8.hash(h);
            hash_aux_snapshot(aux, h);
        }
        None => 0u8.hash(h),
    }
}

pub(crate) fn hash_timeline_turn(turn: &PersistedTimelineTurn) -> u64 {
    let PersistedTimelineTurn {
        turn_id,
        created_order,
        completed_at,
        user_row,
        segments,
    } = turn;
    let mut h = DefaultHasher::new();
    turn_id.hash(&mut h);
    created_order.hash(&mut h);
    completed_at.hash(&mut h);
    match user_row {
        Some(row) => {
            1u8.hash(&mut h);
            hash_timeline_row(row, &mut h);
        }
        None => 0u8.hash(&mut h),
    }
    segments.len().hash(&mut h);
    for PersistedTimelineSegment {
        segment_id,
        turn_id,
        kind,
        status,
        created_order,
        rows,
    } in segments
    {
        segment_id.hash(&mut h);
        turn_id.hash(&mut h);
        kind.hash(&mut h);
        status.hash(&mut h);
        created_order.hash(&mut h);
        rows.len().hash(&mut h);
        for row in rows {
            hash_timeline_row(row, &mut h);
        }
    }
    h.finish()
}

fn has_non_empty_aux(aux: Option<&MessageAuxSnapshot>) -> bool {
    let Some(aux) = aux else {
        return false;
    };
    aux.thinking
        .as_deref()
        .is_some_and(|v| !v.trim().is_empty())
        || aux
            .compaction
            .as_deref()
            .is_some_and(|v| !v.trim().is_empty())
        || aux.turn_error == Some(true)
        || aux.turn_error_detail.is_some()
}

fn has_non_empty_aux_data(aux: Option<&AssistantAuxData>) -> bool {
    let Some(aux) = aux else {
        return false;
    };
    aux.thinking
        .as_deref()
        .is_some_and(|v| !v.trim().is_empty())
        || aux
            .compaction
            .as_deref()
            .is_some_and(|v| !v.trim().is_empty())
        || aux.turn_error == Some(true)
        || aux.turn_error_detail.is_some()
}

fn sanitize_aux(aux: Option<&MessageAuxSnapshot>) -> Option<MessageAuxSnapshot> {
    let aux = aux?;
    let thinking = aux
        .thinking
        .as_deref()
        .filter(|v| !v.trim().is_empty())
        .map(str::to_owned);
    let compaction = aux
        .compaction
        .as_deref()
        .filter(|v| !v.trim().is_empty())
        .map(str::to_owned);
    let turn_error = aux.turn_error.filter(|v| *v);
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
            sender: None,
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
    fn normalize_projected_messages_normalizes_shell_cards() {
        let projected = vec![
            snapshot(1, ConversationMessageRole::User, "Run echo"),
            ConversationMessageSnapshot {
                id: 2,
                role: ConversationMessageRole::Assistant,
                content: String::new(),
                sender: None,
                tool: Some(ToolBlockSnapshot {
                    metadata: Default::default(),
                    tool_call_id: Some("sh-1".to_string()),
                    parent_tool_call_id: None,
                    tool_name: "shell".to_string(),
                    artifact: None,
                    tool_card_headlines: None,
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

        let resolved = normalize_projected_messages(projected);
        assert_eq!(resolved.len(), 2);
        let tool = resolved[1].tool.as_ref().expect("tool block");
        assert_eq!(tool.output_excerpt.as_deref(), Some("hi\n"));
    }

    #[test]
    fn build_persisted_timeline_preserves_tool_and_aux_metadata() {
        let messages = vec![
            snapshot(1, ConversationMessageRole::User, "hello"),
            ConversationMessageSnapshot {
                id: 2,
                role: ConversationMessageRole::Assistant,
                content: String::new(),
                sender: None,
                tool: Some(ToolBlockSnapshot {
                    metadata: Default::default(),
                    tool_call_id: Some("call-1".to_string()),
                    parent_tool_call_id: Some("exec-1".to_string()),
                    tool_name: "read_file".to_string(),
                    artifact: None,
                    tool_card_headlines: Some(std::collections::BTreeMap::from([(
                        "en-US".to_string(),
                        crate::view::ToolCardHeadlineCopy {
                            default: "Reader".to_string(),
                            running: None,
                            succeeded: None,
                        },
                    )])),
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
                sender: None,
                tool: None,
                aux: Some(MessageAuxSnapshot {
                    thinking: Some("Done".to_string()),
                    ..Default::default()
                }),
                pending: false,
            },
            ConversationMessageSnapshot {
                aux: Some(MessageAuxSnapshot {
                    compaction: Some("Checked files".to_string()),
                    ..Default::default()
                }),
                ..snapshot(4, ConversationMessageRole::Assistant, "")
            },
        ];

        let timeline = build_persisted_timeline(&messages);
        assert_eq!(timeline.len(), 1);
        assert_eq!(
            timeline[0]
                .user_row
                .as_ref()
                .and_then(|row| row.content.as_deref()),
            Some("hello")
        );
        let rows = &timeline[0].segments[0].rows;
        assert_eq!(rows.len(), 3);
        let tool = rows[0].tool.as_ref().expect("tool");
        assert_eq!(tool.parent_tool_call_id.as_deref(), Some("exec-1"));
        assert_eq!(
            tool.tool_card_headlines
                .as_ref()
                .and_then(|map| map.get("en-US"))
                .map(|copy| copy.default.as_str()),
            Some("Reader")
        );
        assert_eq!(
            rows[1].aux.as_ref().and_then(|a| a.thinking.as_deref()),
            Some("Done")
        );
        assert_eq!(rows[2].kind, "assistant-compaction");
        assert_eq!(rows[2].section, None);
        assert_eq!(
            rows[2].aux.as_ref().and_then(|a| a.compaction.as_deref()),
            Some("Checked files")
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
    fn count_persisted_timeline_turns_matches_build_across_edge_cases() {
        let aux_error = MessageAuxSnapshot {
            turn_error: Some(true),
            ..Default::default()
        };
        let aux_thinking = MessageAuxSnapshot {
            thinking: Some("pondering".to_string()),
            ..Default::default()
        };
        let aux_whitespace = MessageAuxSnapshot {
            thinking: Some("   ".to_string()),
            ..Default::default()
        };

        let cases: Vec<Vec<ConversationMessageSnapshot>> = vec![
            vec![],
            vec![snapshot(1, ConversationMessageRole::Assistant, "   ")],
            vec![ConversationMessageSnapshot {
                id: 1,
                role: ConversationMessageRole::Assistant,
                content: String::new(),
                sender: None,
                tool: None,
                aux: Some(aux_whitespace.clone()),
                pending: false,
            }],
            vec![ConversationMessageSnapshot {
                id: 1,
                role: ConversationMessageRole::Assistant,
                content: String::new(),
                sender: None,
                tool: None,
                aux: Some(aux_error.clone()),
                pending: false,
            }],
            vec![
                ConversationMessageSnapshot {
                    id: 1,
                    role: ConversationMessageRole::Assistant,
                    content: String::new(),
                    sender: None,
                    tool: None,
                    aux: Some(aux_error.clone()),
                    pending: false,
                },
                snapshot(2, ConversationMessageRole::User, "hi"),
            ],
            vec![
                ConversationMessageSnapshot {
                    id: 1,
                    role: ConversationMessageRole::Assistant,
                    content: String::new(),
                    sender: None,
                    tool: None,
                    aux: Some(aux_thinking.clone()),
                    pending: false,
                },
                snapshot(2, ConversationMessageRole::User, "first"),
                snapshot(3, ConversationMessageRole::Assistant, "reply"),
                snapshot(4, ConversationMessageRole::User, "second"),
            ],
        ];

        for (case_idx, msgs) in cases.iter().enumerate() {
            assert_eq!(
                count_persisted_timeline_turns(msgs),
                build_persisted_timeline(msgs).len(),
                "case {case_idx} mismatch"
            );
        }

        // Also verify count_persisted_timeline_turns_from_view parity with rewind notices.
        let notice = ThreadMessage::new(MessageRole::Agent, "Session loaded");
        let view_msgs = vec![
            ThreadMessage::new(MessageRole::User, "First"),
            ThreadMessage::new(MessageRole::Agent, "Reply 1"),
            notice.clone(),
            ThreadMessage::new(MessageRole::User, "Second"),
            ThreadMessage::new(MessageRole::Agent, ""),
        ];
        let mut aux_map = HashMap::new();
        aux_map.insert(
            4,
            AssistantAuxData {
                thinking: Some("Deep thought".to_string()),
                ..Default::default()
            },
        );
        let rows = crate::rewind::persisted_rows(
            &view_msgs,
            std::slice::from_ref(&notice),
            &crate::rewind::MessageIds::default(),
        );
        let snapshots = crate::rewind::persisted_snapshots(
            crate::rewind::conversation_snapshots(&view_msgs, &aux_map, None),
            &rows,
        );
        assert_eq!(
            count_persisted_timeline_turns_from_view(&view_msgs, &aux_map, &rows),
            build_persisted_timeline(&snapshots).len()
        );
    }

    #[test]
    fn timeline_push_state_tracks_dirty_tail_mid_edit_and_truncation() {
        let initial = exchanges(&[("Q1", "A1"), ("Q2", "A2"), ("Q3", "A3")]);
        let mut state = TimelinePushState::from_stored(initial.len(), &initial);
        assert!(state.plan(&initial).is_none());

        // Mid-history edit must be detected via structural hash.
        let edited = exchanges(&[("Q1", "A1"), ("Q2", "A2-edited"), ("Q3", "A3")]);
        let push = state.plan(&edited).expect("mid-history edit detected");
        assert_eq!(push.turn_count, 3);
        assert_eq!(
            push.turns.iter().map(|(pos, _)| *pos).collect::<Vec<_>>(),
            vec![1]
        );
        state.push(&edited, |_| Ok(())).expect("push edited");
        assert!(state.plan(&edited).is_none());

        // Truncation (e.g. rewind) with unchanged prefix must still plan a count update.
        let truncated = exchanges(&[("Q1", "A1")]);
        let trunc_push = state.plan(&truncated).expect("truncation detected");
        assert_eq!(trunc_push.turn_count, 1);
        assert!(trunc_push.turns.is_empty());
        state.push(&truncated, |_| Ok(())).expect("push truncation");
        assert!(state.plan(&truncated).is_none());
    }
}
