use crate::host_runtime::{
    build_tool_preview_block, build_tool_result_block, format_tool_failed_message,
    format_tool_ui_message, normalize_shell_tool_snapshot, parse_shell_tool_result,
    tool_failed_block,
};
use crate::ports::{ArchivedLlmMessage, ArchivedLlmToolCall};
use crate::rewind::{
    ConversationMessageRole, ConversationMessageSnapshot, MessageAuxSnapshot, ToolBlockSnapshot,
};
use crate::tool_ui::tool_request_from_streaming_preview;
use crate::view::{AssistantAuxData, MessageRole, ThreadMessage};
use rust_i18n::t;
use std::collections::HashMap;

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
                let turn = PersistedTimelineTurn {
                    turn_id: next_turn_id,
                    created_order: next_created_order,
                    completed_at: None,
                    user_row: None,
                    segments: Vec::new(),
                };
                next_turn_id += 1;
                next_created_order += 1;
                current_turn = Some(turn);
                current_turn.as_ref().expect("turn inserted").turn_id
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

        let turn = current_turn.as_mut().expect("assistant turn");
        let segment = current_segment.as_mut().expect("assistant segment");
        if let Some(row) = row_from_assistant_message(
            message,
            turn.turn_id,
            segment.segment_id,
            next_created_order,
            next_row_id,
        ) {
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

    if let Some(tool) = message.tool.clone() {
        let mut row = base("tool", Some("tools"));
        row.tool = Some(tool);
        return Some(row);
    }

    let aux = sanitize_aux(message.aux.as_ref());
    if message.content.trim().is_empty() {
        if let Some(finish_task_notice) = aux
            .as_ref()
            .and_then(|value| value.finish_task_notice.clone())
        {
            return Some(PersistedTimelineRow {
                content: Some(String::new()),
                aux: Some(MessageAuxSnapshot {
                    finish_task_notice: Some(finish_task_notice),
                    ..aux.unwrap_or_default()
                }),
                section: Some("after-tools".to_string()),
                ..base("assistant-text", Some("after-tools"))
            });
        }
        if let Some(thinking) = aux.as_ref().and_then(|value| value.thinking.clone()) {
            return Some(PersistedTimelineRow {
                aux: Some(MessageAuxSnapshot {
                    thinking: Some(thinking),
                    ..Default::default()
                }),
                section: Some("before-tools".to_string()),
                ..base("assistant-thinking", Some("before-tools"))
            });
        }
        if let Some(compaction) = aux.as_ref().and_then(|value| value.compaction.clone()) {
            return Some(PersistedTimelineRow {
                aux: Some(MessageAuxSnapshot {
                    compaction: Some(compaction),
                    ..Default::default()
                }),
                ..base("assistant-compaction", None)
            });
        }
        return None;
    }

    Some(PersistedTimelineRow {
        content: Some(message.content),
        aux,
        section: Some("after-tools".to_string()),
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
        "assistant-thinking" => Some(ConversationMessageSnapshot {
            id: row.message_id,
            role: ConversationMessageRole::Assistant,
            content: String::new(),
            tool: None,
            aux: sanitize_aux(row.aux.as_ref()),
            pending: false,
        }),
        "assistant-compaction" => Some(ConversationMessageSnapshot {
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

/// UI projection from daemon `llm_history` for live session attach.
#[derive(Clone, Debug, Default)]
pub struct LiveThreadProjection {
    pub messages: Vec<ThreadMessage>,
    pub assistant_aux_by_message: HashMap<usize, AssistantAuxData>,
}

/// Project daemon `llm_history` into TUI thread rows, including tool cards.
pub fn project_live_thread_from_llm_history(
    history: &[ArchivedLlmMessage],
) -> LiveThreadProjection {
    project_live_thread_with_task_notices(history, &[])
}

pub(crate) fn project_live_thread_with_task_notices(
    history: &[ArchivedLlmMessage],
    notices: &[serde_json::Value],
) -> LiveThreadProjection {
    let mut projection = LiveThreadProjection::default();
    let mut index = 0usize;
    while index < history.len() {
        let entry = &history[index];
        match entry.role.as_str() {
            "user" => {
                if let Some(notice) = notices.iter().find(|notice| {
                    notice.get("content").and_then(serde_json::Value::as_str)
                        == Some(entry.text_content().as_str())
                }) {
                    let projected = notice
                        .get("output")
                        .cloned()
                        .map(serde_json::from_value::<crate::background_task_display::TaskOutput>)
                        .transpose()
                        .map_err(|error| error.to_string())
                        .and_then(|output| {
                            crate::background_task_display::task_tool_message(
                                &notice["task"],
                                &output.unwrap_or_default(),
                                true,
                                notice
                                    .get("restored")
                                    .and_then(serde_json::Value::as_bool)
                                    .unwrap_or(false),
                                notice
                                    .get("outputError")
                                    .and_then(serde_json::Value::as_str),
                            )
                        });
                    projection.messages.push(
                        projected
                            .unwrap_or_else(|error| ThreadMessage::new(MessageRole::Agent, error)),
                    );
                } else {
                    push_user_message(&mut projection, entry);
                }
                index += 1;
            }
            "assistant" => {
                index = push_assistant_turn(&mut projection, history, index);
            }
            "tool" => {
                index += 1;
            }
            _ => index += 1,
        }
    }
    projection
}

pub(crate) fn append_presentation_events(
    projection: &mut LiveThreadProjection,
    entries: &[serde_json::Value],
) -> Result<(), String> {
    use crate::host_runtime::RuntimeEvent;
    let mut sync = crate::runtime_sync::RuntimeSyncState::new();
    let mut active: Option<usize> = None;
    for entry in entries {
        match entry.get("kind").and_then(serde_json::Value::as_str) {
            Some("user") => {
                let text = entry
                    .get("text")
                    .and_then(serde_json::Value::as_str)
                    .ok_or("Invalid presentation user turn")?;
                projection
                    .messages
                    .push(ThreadMessage::new(MessageRole::User, text));
                active = None;
                continue;
            }
            Some("runtime") => sync.apply_bridge_events(vec![
                serde_json::from_value(entry["event"].clone())
                    .map_err(|error| error.to_string())?,
            ]),
            _ => return Err("Invalid presentation entry".into()),
        }
        for event in sync.events.drain(..) {
            match event {
                RuntimeEvent::BeginAssistantResponse => {
                    projection
                        .messages
                        .push(ThreadMessage::new(MessageRole::Agent, ""));
                    active = Some(projection.messages.len() - 1);
                }
                RuntimeEvent::AssistantChunk(text) => {
                    let index = *active.get_or_insert_with(|| {
                        projection
                            .messages
                            .push(ThreadMessage::new(MessageRole::Agent, ""));
                        projection.messages.len() - 1
                    });
                    projection.messages[index].content.push_str(&text);
                }
                RuntimeEvent::ReplacePendingAssistant(text) => {
                    if let Some(index) = active {
                        projection.messages[index].content = text;
                    }
                }
                RuntimeEvent::UpdatePendingAssistantThinking(text)
                | RuntimeEvent::AssistantThinkingSegmentFinalized(text) => {
                    if let Some(index) = active {
                        projection
                            .assistant_aux_by_message
                            .entry(index)
                            .or_default()
                            .thinking = Some(text);
                    }
                }
                RuntimeEvent::UpdatePendingAssistantCompaction(text) => {
                    if let Some(index) = active {
                        projection
                            .assistant_aux_by_message
                            .entry(index)
                            .or_default()
                            .compaction = Some(text);
                    }
                }
                RuntimeEvent::AssistantResponseCompleted => active = None,
                RuntimeEvent::RemovePendingAssistant => {
                    if let Some(index) = active.take() {
                        projection.messages[index].content.clear();
                    }
                }
                RuntimeEvent::PushMessage(message) => projection.messages.push(message),
                RuntimeEvent::UpsertToolMessage { message, insert } => {
                    crate::host_runtime::upsert_tool_message(
                        &mut projection.messages,
                        message,
                        insert,
                    );
                }
                RuntimeEvent::SetFinishTaskNotice(notice) => {
                    crate::host_runtime::apply_finish_task_notice(
                        &mut projection.messages,
                        &mut projection.assistant_aux_by_message,
                        notice,
                    );
                }
                RuntimeEvent::OpenAskQuestions { .. } => {}
            }
        }
    }
    Ok(())
}

fn push_user_message(projection: &mut LiveThreadProjection, entry: &ArchivedLlmMessage) {
    let content = entry.text_content();
    if content.trim().is_empty() {
        return;
    }
    projection.messages.push(ThreadMessage {
        role: MessageRole::User,
        content,
        tool_block: None,
    });
}

fn push_assistant_turn(
    projection: &mut LiveThreadProjection,
    history: &[ArchivedLlmMessage],
    start_index: usize,
) -> usize {
    let entry = &history[start_index];
    let mut next_index = start_index + 1;
    if let Some(tool_calls) = entry.tool_calls.as_ref().filter(|calls| !calls.is_empty()) {
        let tool_outputs = collect_following_tool_outputs(history, start_index + 1);
        next_index = start_index + 1 + tool_outputs.consumed;
        for tool_call in tool_calls {
            push_tool_call_message(
                projection,
                tool_call,
                tool_outputs.by_id.get(&tool_call.id).copied(),
            );
        }
    }

    let content = entry.text_content();
    if !content.trim().is_empty() {
        let message_index = projection.messages.len();
        projection.messages.push(ThreadMessage {
            role: MessageRole::Agent,
            content,
            tool_block: None,
        });
        if let Some(aux) = assistant_aux_from_provider_state(entry.provider_state.as_ref()) {
            projection
                .assistant_aux_by_message
                .insert(message_index, aux);
        }
    } else if let Some(aux) = assistant_aux_from_provider_state(entry.provider_state.as_ref()) {
        let message_index = projection.messages.len();
        projection.messages.push(ThreadMessage {
            role: MessageRole::Agent,
            content: String::new(),
            tool_block: None,
        });
        projection
            .assistant_aux_by_message
            .insert(message_index, aux);
    }

    next_index
}

struct FollowingToolOutputs<'a> {
    by_id: HashMap<String, &'a ArchivedLlmMessage>,
    consumed: usize,
}

fn collect_following_tool_outputs<'a>(
    history: &'a [ArchivedLlmMessage],
    start_index: usize,
) -> FollowingToolOutputs<'a> {
    let mut by_id = HashMap::new();
    let mut consumed = 0usize;
    for entry in history.iter().skip(start_index) {
        if entry.role != "tool" {
            break;
        }
        if let Some(tool_call_id) = entry.tool_call_id.as_deref() {
            by_id.entry(tool_call_id.to_string()).or_insert(entry);
        }
        consumed += 1;
    }
    FollowingToolOutputs { by_id, consumed }
}

fn push_tool_call_message(
    projection: &mut LiveThreadProjection,
    tool_call: &ArchivedLlmToolCall,
    tool_output: Option<&ArchivedLlmMessage>,
) {
    if matches!(tool_call.name.as_str(), "todo_write" | "finish_task") {
        return;
    }
    let request = tool_request_from_streaming_preview(&tool_call.name, &tool_call.arguments_json);
    let (content, tool_block) = if let Some(output) = tool_output {
        let output_text = output.text_content();
        let shell_failed = tool_call.name == "shell"
            && parse_shell_tool_result(&output_text)
                .is_some_and(|parsed| parsed.exit_code != Some(0));
        if shell_failed {
            (
                format_tool_failed_message(&tool_call.name, &output_text),
                tool_failed_block(
                    &tool_call.name,
                    Some(&tool_call.id),
                    Some(&request),
                    &t!("tui.tool.failed_headline"),
                    &output_text,
                ),
            )
        } else {
            (
                format_tool_ui_message(&request, &tool_call.name, &output_text),
                build_tool_result_block(
                    &request,
                    &tool_call.name,
                    Some(&tool_call.id),
                    &output_text,
                ),
            )
        }
    } else {
        (
            String::new(),
            build_tool_preview_block(&tool_call.name, &tool_call.id, &request),
        )
    };
    projection.messages.push(ThreadMessage {
        role: MessageRole::Agent,
        content,
        tool_block: Some(tool_block),
    });
}

fn assistant_aux_from_provider_state(
    provider_state: Option<&serde_json::Value>,
) -> Option<AssistantAuxData> {
    let provider_state = provider_state?;
    let thinking = provider_state
        .get("thinking")
        .or_else(|| provider_state.get("reasoning"))
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let compaction = provider_state
        .get("compaction")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    if thinking.is_none() && compaction.is_none() {
        None
    } else {
        Some(AssistantAuxData {
            thinking,
            compaction,
            ..Default::default()
        })
    }
}

/// Rebuilds the conversation of a stored session: its stored timeline plus the
/// presentation events that timeline does not reflect yet. A session whose
/// timeline yields no messages (no client ever pushed one) is projected from
/// its model history instead, so it never shows up as an empty thread.
pub(crate) fn conversation_from_stored_session(
    timeline: Option<&[PersistedTimelineTurn]>,
    presentation_entries: &[serde_json::Value],
    llm_history: &[ArchivedLlmMessage],
    task_notices: &[serde_json::Value],
) -> Result<Vec<ConversationMessageSnapshot>, String> {
    if let Some(timeline) = timeline {
        let stored = hydrate_desktop_messages_from_timeline(timeline);
        let (messages, assistant_aux_by_message) = crate::rewind::restore_conversation(&stored);
        let mut projection = LiveThreadProjection {
            messages,
            assistant_aux_by_message,
        };
        append_presentation_events(&mut projection, presentation_entries)?;
        let mut snapshots = crate::rewind::conversation_snapshots(
            &projection.messages,
            &projection.assistant_aux_by_message,
            None,
        );
        if !snapshots.is_empty() {
            crate::rewind::MessageIds::from_snapshots(&stored).apply(&mut snapshots);
            return Ok(snapshots);
        }
    }
    let projection = project_live_thread_with_task_notices(llm_history, task_notices);
    Ok(crate::rewind::conversation_snapshots(
        &projection.messages,
        &projection.assistant_aux_by_message,
        None,
    ))
}

/// This client's projection of stored turns: what `build_persisted_timeline`
/// yields for a view restored from them, with the stored message ids kept.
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

/// What the daemon stores of a session timeline, as far as this client knows.
/// A push sends only the turns this client added or changed since, so turns
/// another client authored are never replaced by this client's projection.
#[derive(Debug, Default)]
pub(crate) struct TimelinePushState {
    /// Serialized projection of each turn as last loaded or pushed.
    known_turns: Vec<String>,
    /// Stored position of a projected turn minus its index. Nonzero when the
    /// stored turns do not regroup one to one into this client's turns.
    position_offset: isize,
    /// Leading turns without a known stored position; they are never sent.
    protected_turns: usize,
    pending: PendingPush,
}

/// Whether this client still owes the daemon a push of its timeline.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum PendingPush {
    /// The daemon has everything this client knows of.
    #[default]
    None,
    /// A turn this client drives changed the timeline; push once it settles.
    Due,
    /// The last push failed. The turns are still owed, but another attempt
    /// waits for the next settled turn, a session switch or shutdown, so a
    /// failing daemon is not called on every UI tick.
    Failed,
}

#[derive(Debug)]
pub(crate) struct TimelinePush {
    pub(crate) turn_count: usize,
    /// New or changed turns by stored position.
    pub(crate) turns: Vec<(usize, serde_json::Value)>,
    known_turns: Vec<String>,
}

impl TimelinePushState {
    /// `projected` is this client's projection of the `stored_turns` turns the
    /// daemon holds.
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

    /// A turn this client drives is changing the timeline.
    pub(crate) fn mark_due(&mut self) {
        self.pending = PendingPush::Due;
    }

    /// A push is owed and has not failed since it became due.
    pub(crate) fn is_due(&self) -> bool {
        self.pending == PendingPush::Due
    }

    /// A push is owed, including one that failed and waits for its next
    /// trigger.
    pub(crate) fn is_pending(&self) -> bool {
        self.pending != PendingPush::None
    }

    /// Brings the stored timeline to `timeline` through `send`, which performs
    /// the RPC. Nothing is sent when the daemon already has the timeline. The
    /// push stays owed when `send` fails.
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

    /// Stored turns that precede the projected turn at `projected_index`.
    pub(crate) fn stored_turns_before(&self, projected_index: usize) -> usize {
        (projected_index as isize + self.position_offset).max(0) as usize
    }

    /// The update that brings the stored timeline to `timeline`, or `None`
    /// when the daemon already has it.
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
    let thinking = aux
        .thinking
        .clone()
        .filter(|value| !value.trim().is_empty());
    let compaction = aux
        .compaction
        .clone()
        .filter(|value| !value.trim().is_empty());
    let finish_task_notice = aux
        .finish_task_notice
        .clone()
        .filter(|value| !value.trim().is_empty());
    let turn_error = aux.turn_error.filter(|value| *value);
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

    #[test]
    fn build_persisted_timeline_omits_empty_assistant_content_for_tool_and_thinking() {
        let messages = vec![
            ConversationMessageSnapshot {
                id: 1,
                role: ConversationMessageRole::User,
                content: "hello".to_string(),
                tool: None,
                aux: None,
                pending: false,
            },
            ConversationMessageSnapshot {
                id: 2,
                role: ConversationMessageRole::Assistant,
                content: String::new(),
                tool: None,
                aux: Some(MessageAuxSnapshot {
                    thinking: Some("reasoning".to_string()),
                    ..Default::default()
                }),
                pending: false,
            },
            ConversationMessageSnapshot {
                id: 3,
                role: ConversationMessageRole::Assistant,
                content: String::new(),
                tool: Some(crate::rewind::ToolBlockSnapshot {
                    metadata: Default::default(),
                    tool_call_id: Some("call-1".to_string()),
                    parent_tool_call_id: None,
                    tool_name: "read_file".to_string(),
                    provider_tool_label: None,
                    phase: ToolBlockSnapshotPhase::Succeeded,
                    headline: "Read".to_string(),
                    detail_lines: Vec::new(),
                    image_paths: Vec::new(),
                    video_paths: Vec::new(),
                    args_excerpt: None,
                    output_excerpt: None,
                    suppress_expand: None,
                }),
                aux: None,
                pending: false,
            },
            ConversationMessageSnapshot {
                id: 4,
                role: ConversationMessageRole::Assistant,
                content: "answer".to_string(),
                tool: None,
                aux: None,
                pending: false,
            },
        ];

        let timeline = build_persisted_timeline(&messages);
        let rows = &timeline[0].segments[0].rows;
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].kind, "assistant-thinking");
        assert!(rows[0].content.is_none());
        assert_eq!(rows[1].kind, "tool");
        assert!(rows[1].content.is_none());
        assert_eq!(rows[2].content.as_deref(), Some("answer"));
    }

    #[test]
    fn project_thread_messages_from_llm_history_includes_tool_cards() {
        use crate::ports::ArchivedLlmToolCall;

        let history = vec![
            ArchivedLlmMessage::from_text_and_images(
                "user".to_string(),
                "hi".to_string(),
                Vec::new(),
            ),
            ArchivedLlmMessage::from_text_and_images(
                "assistant".to_string(),
                String::new(),
                Vec::new(),
            )
            .with_tool_calls(Some(vec![ArchivedLlmToolCall {
                id: "call-1".to_string(),
                name: "Shell".to_string(),
                arguments_json: r#"{"command":"echo hi"}"#.to_string(),
            }])),
            ArchivedLlmMessage::from_text_and_images(
                "tool".to_string(),
                "hi\n".to_string(),
                Vec::new(),
            )
            .with_tool_call_id(Some("call-1".to_string())),
            ArchivedLlmMessage::from_text_and_images(
                "assistant".to_string(),
                "done".to_string(),
                Vec::new(),
            ),
        ];

        let projection = project_live_thread_from_llm_history(&history);
        assert_eq!(projection.messages.len(), 3);
        assert_eq!(projection.messages[0].role, MessageRole::User);
        assert!(projection.messages[1].tool_block.is_some());
        assert_eq!(projection.messages[2].content, "done");
    }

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

    /// One user/assistant exchange per entry, numbered by position.
    fn exchanges(texts: &[(&str, &str)]) -> Vec<PersistedTimelineTurn> {
        let mut messages = Vec::new();
        for (question, answer) in texts {
            let id = messages.len() + 1;
            messages.push(snapshot(id, ConversationMessageRole::User, question));
            messages.push(snapshot(id + 1, ConversationMessageRole::Assistant, answer));
        }
        build_persisted_timeline(&messages)
    }

    fn pushed_positions(push: &TimelinePush) -> Vec<usize> {
        push.turns.iter().map(|(position, _)| *position).collect()
    }

    /// A push the daemon accepts.
    fn store(state: &mut TimelinePushState, timeline: &[PersistedTimelineTurn]) {
        state
            .push(timeline, |_| Ok(()))
            .expect("the daemon accepts the push");
    }

    fn history(texts: &[(&str, &str)]) -> Vec<ArchivedLlmMessage> {
        texts
            .iter()
            .map(|(role, text)| {
                ArchivedLlmMessage::from_text_and_images(
                    role.to_string(),
                    text.to_string(),
                    Vec::new(),
                )
            })
            .collect()
    }

    #[test]
    fn stored_session_conversation_uses_the_stored_timeline_and_its_message_ids() {
        let stored = build_persisted_timeline(&[
            snapshot(4, ConversationMessageRole::User, "Shown request."),
            snapshot(9, ConversationMessageRole::Assistant, "Shown answer."),
        ]);
        let conversation = conversation_from_stored_session(
            Some(&stored),
            &[],
            &history(&[("user", "Compacted context.")]),
            &[],
        )
        .expect("conversation rebuilds");

        assert_eq!(conversation.len(), 2);
        assert_eq!(conversation[0].content, "Shown request.");
        assert_eq!(
            conversation
                .iter()
                .map(|entry| entry.id)
                .collect::<Vec<_>>(),
            vec![4, 9]
        );
    }

    #[test]
    fn stored_session_conversation_appends_events_the_timeline_does_not_reflect() {
        let stored = exchanges(&[("First", "Done.")]);
        let conversation = conversation_from_stored_session(
            Some(&stored),
            &[serde_json::json!({ "kind": "user", "text": "Second", "sequence": 7 })],
            &[],
            &[],
        )
        .expect("conversation rebuilds");

        assert_eq!(
            conversation
                .iter()
                .map(|entry| (entry.id, entry.content.as_str()))
                .collect::<Vec<_>>(),
            vec![(1, "First"), (2, "Done."), (3, "Second")]
        );
    }

    #[test]
    fn stored_session_conversation_falls_back_to_history_without_timeline_messages() {
        let llm_history = history(&[
            ("user", "Imported request."),
            ("assistant", "Imported answer."),
        ]);
        for timeline in [None, Some(&[][..])] {
            let conversation = conversation_from_stored_session(timeline, &[], &llm_history, &[])
                .expect("conversation rebuilds");
            assert_eq!(
                conversation
                    .iter()
                    .map(|entry| entry.content.as_str())
                    .collect::<Vec<_>>(),
                vec!["Imported request.", "Imported answer."]
            );
        }
        assert!(
            conversation_from_stored_session(Some(&[]), &[], &[], &[])
                .expect("conversation rebuilds")
                .is_empty()
        );
    }

    #[test]
    fn reprojected_stored_turns_match_the_timeline_built_from_the_restored_view() {
        let stored = build_persisted_timeline(&[
            snapshot(1, ConversationMessageRole::User, "First"),
            snapshot(2, ConversationMessageRole::Assistant, "Done."),
            snapshot(6, ConversationMessageRole::User, "Second"),
            snapshot(7, ConversationMessageRole::Assistant, "Done again."),
        ]);
        assert_eq!(
            serialize_turns(&reproject_stored_timeline(&stored)),
            serialize_turns(&stored)
        );
    }

    #[test]
    fn timeline_push_sends_everything_for_a_new_session_and_nothing_when_unchanged() {
        let mut state = TimelinePushState::default();
        let timeline = exchanges(&[("First", "Done."), ("Second", "Done again.")]);

        let push = state.plan(&timeline).expect("new turns are pushed");
        assert_eq!(push.turn_count, 2);
        assert_eq!(pushed_positions(&push), vec![0, 1]);
        store(&mut state, &timeline);

        assert!(state.plan(&timeline).is_none());
    }

    #[test]
    fn timeline_push_sends_only_new_and_changed_turns_of_a_loaded_session() {
        let stored = exchanges(&[("First", "Done."), ("Second", "Done again.")]);
        let mut state = TimelinePushState::from_stored(stored.len(), &stored);
        assert!(state.plan(&stored).is_none());
        assert_eq!(state.stored_turns_before(2), 2);

        let grown = exchanges(&[
            ("First", "Done."),
            ("Second", "Done again."),
            ("Third", "Working"),
        ]);
        let push = state.plan(&grown).expect("the new turn is pushed");
        assert_eq!(push.turn_count, 3);
        assert_eq!(pushed_positions(&push), vec![2]);
        store(&mut state, &grown);

        let finished = exchanges(&[
            ("First", "Done."),
            ("Second", "Done again."),
            ("Third", "Finished."),
        ]);
        let push = state.plan(&finished).expect("the changed turn is pushed");
        assert_eq!(pushed_positions(&push), vec![2]);
        assert_eq!(
            push.turns[0].1["segments"][0]["rows"][0]["content"],
            "Finished."
        );
    }

    #[test]
    fn failed_timeline_push_stays_pending_until_its_next_trigger() {
        let mut state = TimelinePushState::default();
        let timeline = exchanges(&[("First", "Done.")]);
        assert!(!state.is_due() && !state.is_pending());

        state.mark_due();
        assert!(state.is_due() && state.is_pending());

        let failure = state.push(&timeline, |_| -> anyhow::Result<()> {
            Err(anyhow::anyhow!(
                "The timeline is older than the saved presentation cursor."
            ))
        });
        assert!(failure.is_err());
        // Still owed, but not offered to the per-tick check again.
        assert!(!state.is_due());
        assert!(state.is_pending());

        // The turns of the failed push are sent again with the retry.
        let mut sent = Vec::new();
        state
            .push(&timeline, |push| {
                sent = pushed_positions(push);
                Ok(())
            })
            .expect("the retry succeeds");
        assert_eq!(sent, vec![0]);
        assert!(!state.is_due() && !state.is_pending());
    }

    #[test]
    fn failed_timeline_push_is_due_again_after_the_next_turn() {
        let mut state = TimelinePushState::default();
        state.mark_due();
        let first = exchanges(&[("First", "Done.")]);
        assert!(
            state
                .push(&first, |_| -> anyhow::Result<()> {
                    Err(anyhow::anyhow!("offline"))
                })
                .is_err()
        );
        assert!(!state.is_due());

        state.mark_due();
        assert!(state.is_due());
        let second = exchanges(&[("First", "Done."), ("Second", "Done again.")]);
        let mut sent = Vec::new();
        state
            .push(&second, |push| {
                sent = pushed_positions(push);
                Ok(())
            })
            .expect("the push succeeds");
        assert_eq!(sent, vec![0, 1]);
        assert!(!state.is_pending());
    }

    #[test]
    fn unchanged_timeline_clears_a_due_push_without_calling_the_daemon() {
        let stored = exchanges(&[("First", "Done.")]);
        let mut state = TimelinePushState::from_stored(stored.len(), &stored);
        state.mark_due();

        let mut calls = 0;
        let sent = state
            .push(&stored, |_| {
                calls += 1;
                Ok(())
            })
            .expect("nothing to push");
        assert!(sent.is_none());
        assert_eq!(calls, 0);
        assert!(!state.is_due() && !state.is_pending());
    }

    #[test]
    fn timeline_push_drops_turns_the_view_no_longer_has() {
        let stored = exchanges(&[("First", "Done."), ("Second", "Done again.")]);
        let state = TimelinePushState::from_stored(stored.len(), &stored);

        let push = state
            .plan(&stored[..1])
            .expect("the shorter timeline is pushed");
        assert_eq!(push.turn_count, 1);
        assert!(push.turns.is_empty());
    }

    #[test]
    fn timeline_push_never_sends_turns_without_a_known_stored_position() {
        // Three stored turns regroup into two of this client's turns.
        let projected = exchanges(&[("First", "Done."), ("Second", "Done again.")]);
        let mut state = TimelinePushState::from_stored(3, &projected);
        assert_eq!(state.stored_turns_before(2), 3);

        let changed = exchanges(&[("First", "Rewritten."), ("Second", "Done again.")]);
        assert!(state.plan(&changed).is_none());
        assert!(state.plan(&changed[..1]).is_none());

        let grown = exchanges(&[
            ("First", "Rewritten."),
            ("Second", "Done again."),
            ("Third", "Finished."),
        ]);
        let push = state.plan(&grown).expect("the new turn is pushed");
        assert_eq!(push.turn_count, 4);
        assert_eq!(pushed_positions(&push), vec![3]);
        store(&mut state, &grown);
        assert!(state.plan(&grown).is_none());
    }

    #[test]
    fn timeline_push_appends_after_stored_turns_it_could_not_read() {
        // Two stored turns that yield no messages; the view came from the model history.
        let view = exchanges(&[("First", "Done."), ("Second", "Done."), ("Third", "Done.")]);
        let state = TimelinePushState::from_stored(2, &view);

        let grown = exchanges(&[
            ("First", "Done."),
            ("Second", "Done."),
            ("Third", "Done."),
            ("Fourth", "Finished."),
        ]);
        let push = state.plan(&grown).expect("the new turn is pushed");
        assert_eq!(push.turn_count, 3);
        assert_eq!(pushed_positions(&push), vec![2]);
    }

    /// Desktop-pushed timeline rows carry fields the CLI does not model
    /// (`canContinue`, `localFileAttachments`, `aux.finishTaskNotice`) and row
    /// kinds without a TUI projection (`standalone-subagent-status`); the
    /// daemon wire payload must still hydrate into the messages the CLI shows.
    #[test]
    fn hydrate_desktop_messages_from_daemon_timeline_payload() {
        let payload = serde_json::json!({
            "messages": [],
            "assistantAux": [],
            "llmHistory": [],
            "loopEnabled": false,
            "approvalLevel": "default",
            "subagentSessions": [],
            "desktopMessageTimeline": [{
                "turnId": 1,
                "createdOrder": 0,
                "userRow": {
                    "rowId": "row-1",
                    "messageId": 1,
                    "turnId": 1,
                    "kind": "user",
                    "createdOrder": 0,
                    "content": "Read Cargo.toml",
                    "pending": false,
                    "localFileAttachments": [{ "path": "Cargo.toml", "kind": "file" }]
                },
                "segments": [{
                    "segmentId": 1,
                    "turnId": 1,
                    "kind": "initial",
                    "status": "completed",
                    "createdOrder": 1,
                    "rows": [{
                        "rowId": "row-2",
                        "messageId": 2,
                        "turnId": 1,
                        "segmentId": 1,
                        "kind": "assistant-thinking",
                        "section": "before-tools",
                        "createdOrder": 2,
                        "pending": false,
                        "aux": { "thinking": "Check dependencies first", "finishTaskNotice": "ignored" }
                    }, {
                        "rowId": "row-3",
                        "messageId": 3,
                        "turnId": 1,
                        "segmentId": 1,
                        "kind": "tool",
                        "section": "tools",
                        "createdOrder": 3,
                        "pending": false,
                        "tool": {
                            "toolCallId": "call-1",
                            "toolName": "read_file",
                            "phase": "succeeded",
                            "headline": "Read Cargo.toml",
                            "detailLines": ["path: Cargo.toml"],
                            "argsExcerpt": "{\"path\":\"Cargo.toml\"}",
                            "outputExcerpt": "[package]"
                        }
                    }, {
                        "rowId": "row-4",
                        "messageId": 4,
                        "turnId": 1,
                        "segmentId": 1,
                        "kind": "standalone-subagent-status",
                        "createdOrder": 4,
                        "pending": false,
                        "content": "SubAgent running"
                    }, {
                        "rowId": "row-5",
                        "messageId": 5,
                        "turnId": 1,
                        "segmentId": 1,
                        "kind": "assistant-text",
                        "section": "after-tools",
                        "createdOrder": 5,
                        "pending": false,
                        "canContinue": true,
                        "content": "Read complete"
                    }]
                }]
            }],
            "desktopMessageTimelineRevision": 7
        });

        let archive: crate::host_protocol::BridgeChatArchive =
            serde_json::from_value(payload).expect("bridge archive parses");
        let timeline = archive.desktop_message_timeline.expect("timeline present");
        let messages = hydrate_desktop_messages_from_timeline(&timeline);

        assert_eq!(messages.len(), 4);
        assert_eq!(messages[0].role, ConversationMessageRole::User);
        assert_eq!(messages[0].content, "Read Cargo.toml");
        assert_eq!(
            messages[1]
                .aux
                .as_ref()
                .and_then(|aux| aux.thinking.as_deref()),
            Some("Check dependencies first")
        );
        let tool = messages[2].tool.as_ref().expect("tool snapshot");
        assert_eq!(tool.tool_name, "read_file");
        assert_eq!(tool.tool_call_id.as_deref(), Some("call-1"));
        assert_eq!(messages[3].content, "Read complete");
    }

    #[test]
    fn timeline_roundtrip_preserves_parent_tool_call_id_provider_label_and_finish_notice() {
        let mut projection = LiveThreadProjection::default();
        let entries = vec![
            serde_json::json!({ "kind": "user", "text": "Search and finish" }),
            serde_json::json!({
                "kind": "runtime",
                "event": {
                    "kind": "tool-call-started",
                    "toolCallId": "exec-1",
                    "toolName": "execute",
                    "request": { "name": "execute", "code": "await tools.web_search({ query: 'hi' })" }
                }
            }),
            serde_json::json!({
                "kind": "runtime",
                "event": {
                    "kind": "tool-call-started",
                    "toolCallId": "exec-1#cm1",
                    "toolName": "web_search",
                    "parentToolCallId": "exec-1",
                    "request": { "name": "web_search", "query": "hi" }
                }
            }),
            serde_json::json!({
                "kind": "runtime",
                "event": {
                    "kind": "tool-execution-finished",
                    "execution": {
                        "toolCallId": "exec-1#cm1",
                        "toolName": "web_search",
                        "request": { "name": "web_search", "query": "hi" },
                        "output": "ok",
                        "failed": false,
                        "hostUi": { "providerTool": { "label": "Web Search", "suppressExpand": true } }
                    }
                }
            }),
            serde_json::json!({
                "kind": "runtime",
                "event": {
                    "kind": "tool-execution-finished",
                    "execution": {
                        "toolCallId": "exec-1#cm2",
                        "toolName": "finish_task",
                        "request": { "name": "finish_task", "summary": "Done" },
                        "output": "Done",
                        "failed": false
                    }
                }
            }),
        ];
        append_presentation_events(&mut projection, &entries).expect("presentation replays");

        let snapshots = crate::rewind::conversation_snapshots(
            &projection.messages,
            &projection.assistant_aux_by_message,
            None,
        );
        let timeline = build_persisted_timeline(&snapshots);
        let hydrated = hydrate_desktop_messages_from_timeline(&timeline);
        let (restored_messages, restored_aux) = crate::rewind::restore_conversation(&hydrated);

        assert_eq!(restored_messages.len(), 4);
        let inner = restored_messages[2]
            .tool_block
            .as_ref()
            .expect("inner tool card restored");
        assert_eq!(inner.parent_tool_call_id.as_deref(), Some("exec-1"));
        assert_eq!(inner.provider_tool_label.as_deref(), Some("Web Search"));
        assert_eq!(inner.suppress_expand, Some(true));
        assert!(restored_messages[3].tool_block.is_none());
        assert_eq!(
            restored_aux
                .get(&3)
                .and_then(|aux| aux.finish_task_notice.as_deref()),
            Some("Task completed: Done.")
        );
    }

    #[test]
    fn hydrated_desktop_shell_snapshots_parse_shell_tool_result_json() {
        let ok_json = serde_json::json!({
            "terminal": "zsh",
            "workspace": "/repo",
            "command": "echo hi",
            "exitCode": 0,
            "output": "hi\nworld\n",
        })
        .to_string();
        let failed_json = serde_json::json!({
            "terminal": "zsh",
            "workspace": "/repo",
            "command": "cargo test",
            "exitCode": 101,
            "output": "test foo ... FAILED\nassertion left != right",
            "truncated": true,
        })
        .to_string();

        let timeline: Vec<PersistedTimelineTurn> = serde_json::from_value(serde_json::json!([
            {
                "turnId": 1,
                "createdOrder": 1,
                "userRow": {
                    "rowId": "u1",
                    "messageId": 1,
                    "turnId": 1,
                    "kind": "user",
                    "createdOrder": 1,
                    "content": "run checks",
                    "pending": false
                },
                "segments": [{
                    "segmentId": 1,
                    "turnId": 1,
                    "kind": "assistant",
                    "status": "completed",
                    "createdOrder": 2,
                    "rows": [
                        {
                            "rowId": "t1",
                            "messageId": 2,
                            "turnId": 1,
                            "segmentId": 1,
                            "kind": "tool",
                            "section": "tools",
                            "createdOrder": 2,
                            "pending": false,
                            "tool": {
                                "toolCallId": "call-ok",
                                "toolName": "shell",
                                "phase": "succeeded",
                                "headline": "Ran echo hi",
                                "detailLines": [],
                                "argsExcerpt": "{\"command\":\"echo hi\"}",
                                "outputExcerpt": ok_json
                            }
                        },
                        {
                            "rowId": "t2",
                            "messageId": 3,
                            "turnId": 1,
                            "segmentId": 1,
                            "kind": "tool",
                            "section": "tools",
                            "createdOrder": 3,
                            "pending": false,
                            "tool": {
                                "toolCallId": "call-fail",
                                "toolName": "shell",
                                "phase": "failed",
                                "headline": "Command failed",
                                "detailLines": [],
                                "argsExcerpt": "{\"command\":\"cargo test\"}",
                                "outputExcerpt": failed_json
                            }
                        }
                    ]
                }]
            }
        ]))
        .expect("deserialize desktop shell timeline");

        let hydrated = hydrate_desktop_messages_from_timeline(&timeline);
        let (messages, _) = crate::rewind::restore_conversation(&hydrated);
        assert_eq!(messages.len(), 3);

        let ok = messages[1].tool_block.as_ref().expect("ok shell block");
        assert_eq!(ok.phase, crate::view::ToolUiPhase::Succeeded);
        assert_eq!(ok.detail_lines, vec!["Command: echo hi"]);
        assert_eq!(ok.output_excerpt.as_deref(), Some("hi\nworld\n"));

        let failed = messages[2].tool_block.as_ref().expect("failed shell block");
        assert_eq!(failed.phase, crate::view::ToolUiPhase::Failed);
        assert_eq!(
            failed.detail_lines,
            vec![
                "Command: cargo test",
                "Exit code: 101",
                "Output was truncated.",
            ]
        );
        assert_eq!(
            failed.output_excerpt.as_deref(),
            Some("test foo ... FAILED\nassertion left != right")
        );

        // Reprojecting stays stable so Desktop-authored turns are never clobbered on push.
        let reprojected = reproject_stored_timeline(&timeline);
        let mut view_snapshots =
            crate::rewind::conversation_snapshots(&messages, &HashMap::new(), None);
        crate::rewind::MessageIds::from_snapshots(&hydrated).apply(&mut view_snapshots);
        let push_state = TimelinePushState::from_stored(timeline.len(), &reprojected);
        assert!(
            push_state
                .plan(&build_persisted_timeline(&view_snapshots))
                .is_none(),
            "hydrated Desktop shell turn must not trigger a timeline overwrite push"
        );
        let rehydrated = hydrate_desktop_messages_from_timeline(&reprojected);
        assert_eq!(
            rehydrated[2].tool.as_ref().map(|t| &t.detail_lines),
            Some(&failed.detail_lines)
        );
    }

    #[test]
    fn shell_snapshot_normalization_is_idempotent_and_skips_non_completed_phases() {
        let inner_json_stdout = serde_json::json!({
            "terminal": "bash",
            "workspace": "/fixture",
            "command": "false",
            "exitCode": 1,
            "output": "inner fixture output",
            "truncated": true,
        })
        .to_string();
        let outer_envelope = serde_json::json!({
            "terminal": "zsh",
            "workspace": "/repo",
            "command": "cat shell-fixture.json",
            "exitCode": 0,
            "output": inner_json_stdout,
        })
        .to_string();

        // 1. CLI-authored shell card whose stdout is itself a ShellToolResult JSON survives
        //    persist -> hydrate -> restore without double-unwrapping or flipping Succeeded -> Failed.
        let request = crate::host_runtime::ToolUiRequest::new(
            "shell",
            serde_json::json!({ "command": "cat shell-fixture.json" }),
        );
        let cli_messages = vec![
            ThreadMessage::new(MessageRole::User, "inspect fixture"),
            ThreadMessage::with_tool_block(
                MessageRole::Agent,
                format_tool_ui_message(&request, "shell", &outer_envelope),
                build_tool_result_block(&request, "shell", Some("cli-sh-1"), &outer_envelope),
            ),
        ];
        let cli_snapshots =
            crate::rewind::conversation_snapshots(&cli_messages, &HashMap::new(), None);
        let cli_timeline = build_persisted_timeline(&cli_snapshots);
        let cli_hydrated = hydrate_desktop_messages_from_timeline(&cli_timeline);
        let (cli_restored, _) = crate::rewind::restore_conversation(&cli_hydrated);
        let cli_block = cli_restored[1]
            .tool_block
            .as_ref()
            .expect("restored CLI shell card");
        assert_eq!(cli_block.phase, crate::view::ToolUiPhase::Succeeded);
        assert_eq!(
            cli_block.detail_lines,
            vec!["Command: cat shell-fixture.json"]
        );
        assert_eq!(
            cli_block.output_excerpt.as_deref(),
            Some(inner_json_stdout.as_str())
        );

        // 2. Desktop-authored completed shell card whose stdout is a ShellToolResult JSON unwraps
        //    once and stays idempotent across reprojection + rehydration, while a non-completed
        //    `running` shell card is left untouched.
        let desktop_timeline: Vec<PersistedTimelineTurn> =
            serde_json::from_value(serde_json::json!([
                {
                    "turnId": 1,
                    "createdOrder": 1,
                    "userRow": {
                        "rowId": "u1",
                        "messageId": 1,
                        "turnId": 1,
                        "kind": "user",
                        "createdOrder": 1,
                        "content": "inspect fixture",
                        "pending": false
                    },
                    "segments": [{
                        "segmentId": 1,
                        "turnId": 1,
                        "kind": "assistant",
                        "status": "completed",
                        "createdOrder": 2,
                        "rows": [
                            {
                                "rowId": "t1",
                                "messageId": 2,
                                "turnId": 1,
                                "segmentId": 1,
                                "kind": "tool",
                                "section": "tools",
                                "createdOrder": 2,
                                "pending": false,
                                "tool": {
                                    "toolCallId": "desk-ok",
                                    "toolName": "shell",
                                    "phase": "succeeded",
                                    "headline": "Ran cat shell-fixture.json",
                                    "detailLines": [],
                                    "outputExcerpt": outer_envelope
                                }
                            },
                            {
                                "rowId": "t2",
                                "messageId": 3,
                                "turnId": 1,
                                "segmentId": 1,
                                "kind": "tool",
                                "section": "tools",
                                "createdOrder": 3,
                                "pending": false,
                                "tool": {
                                    "toolCallId": "desk-running",
                                    "toolName": "shell",
                                    "phase": "running",
                                    "headline": "Running",
                                    "detailLines": [],
                                    "outputExcerpt": inner_json_stdout
                                }
                            }
                        ]
                    }]
                }
            ]))
            .expect("deserialize desktop idempotency timeline");

        let reprojected = reproject_stored_timeline(&desktop_timeline);
        let rehydrated = hydrate_desktop_messages_from_timeline(&reprojected);
        let desk_ok = rehydrated[1].tool.as_ref().expect("desktop ok tool");
        assert_eq!(
            desk_ok.phase,
            crate::rewind::ToolBlockSnapshotPhase::Succeeded
        );
        assert_eq!(
            desk_ok.detail_lines,
            vec!["Command: cat shell-fixture.json"]
        );
        assert_eq!(
            desk_ok.output_excerpt.as_deref(),
            Some(inner_json_stdout.as_str())
        );

        let desk_running = rehydrated[2].tool.as_ref().expect("desktop running tool");
        assert_eq!(
            desk_running.phase,
            crate::rewind::ToolBlockSnapshotPhase::Running
        );
        assert!(desk_running.detail_lines.is_empty());
        assert_eq!(
            desk_running.output_excerpt.as_deref(),
            Some(inner_json_stdout.as_str())
        );
    }

    #[test]
    fn llm_history_projection_restores_succeeded_and_failed_shell_cards() {
        let history = vec![
            ArchivedLlmMessage {
                role: "assistant".to_string(),
                content: Vec::new(),
                tool_calls: Some(vec![
                    ArchivedLlmToolCall {
                        id: "sh-1".to_string(),
                        name: "shell".to_string(),
                        arguments_json: r#"{"command":"echo ok"}"#.to_string(),
                    },
                    ArchivedLlmToolCall {
                        id: "sh-2".to_string(),
                        name: "shell".to_string(),
                        arguments_json: r#"{"command":"exit 42"}"#.to_string(),
                    },
                    ArchivedLlmToolCall {
                        id: "sh-3".to_string(),
                        name: "shell".to_string(),
                        arguments_json: r#"{"command":"sleep 60"}"#.to_string(),
                    },
                ]),
                tool_call_id: None,
                provider_state: None,
            },
            ArchivedLlmMessage {
                role: "tool".to_string(),
                content: vec![crate::ports::LlmContentPart::Text {
                    text: serde_json::json!({
                        "terminal": "zsh",
                        "workspace": "/repo",
                        "command": "echo ok",
                        "exitCode": 0,
                        "output": "ok\n",
                    })
                    .to_string(),
                }],
                tool_calls: None,
                tool_call_id: Some("sh-1".to_string()),
                provider_state: None,
            },
            ArchivedLlmMessage {
                role: "tool".to_string(),
                content: vec![crate::ports::LlmContentPart::Text {
                    text: serde_json::json!({
                        "terminal": "zsh",
                        "workspace": "/repo",
                        "command": "exit 42",
                        "exitCode": 42,
                        "output": "boom\nline 2",
                        "truncated": true,
                    })
                    .to_string(),
                }],
                tool_calls: None,
                tool_call_id: Some("sh-2".to_string()),
                provider_state: None,
            },
            ArchivedLlmMessage {
                role: "tool".to_string(),
                content: vec![crate::ports::LlmContentPart::Text {
                    text: serde_json::json!({
                        "terminal": "zsh",
                        "workspace": "/repo",
                        "command": "sleep 60",
                        "exitCode": null,
                        "output": "terminated",
                    })
                    .to_string(),
                }],
                tool_calls: None,
                tool_call_id: Some("sh-3".to_string()),
                provider_state: None,
            },
        ];

        let projection = project_live_thread_from_llm_history(&history);
        assert_eq!(projection.messages.len(), 3);

        let ok = projection.messages[0]
            .tool_block
            .as_ref()
            .expect("ok shell block");
        assert_eq!(ok.phase, crate::view::ToolUiPhase::Succeeded);
        assert_eq!(ok.detail_lines, vec!["Command: echo ok"]);
        assert_eq!(ok.output_excerpt.as_deref(), Some("ok\n"));

        let fail = projection.messages[1]
            .tool_block
            .as_ref()
            .expect("failed shell block");
        assert_eq!(fail.phase, crate::view::ToolUiPhase::Failed);
        assert_eq!(
            fail.detail_lines,
            vec!["Command: exit 42", "Exit code: 42", "Output was truncated."]
        );
        assert_eq!(fail.output_excerpt.as_deref(), Some("boom\nline 2"));

        let signal = projection.messages[2]
            .tool_block
            .as_ref()
            .expect("signal-killed shell block");
        assert_eq!(signal.phase, crate::view::ToolUiPhase::Failed);
        assert_eq!(signal.detail_lines, vec!["Command: sleep 60"]);
        assert_eq!(signal.output_excerpt.as_deref(), Some("terminated"));
    }
}
