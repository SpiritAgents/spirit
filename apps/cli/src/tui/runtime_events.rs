use super::*;
use crate::host_runtime::remove_aux_for_removed_message;

pub(super) fn apply_runtime_events(shell: &mut TuiShell) -> bool {
    let events = shell.runtime.drain_events();
    let had_events = !events.is_empty();
    let mut providers_changed_sync_config = false;
    let mut providers_changed_refresh_picker = false;
    for event in events {
        match event {
            RuntimeEvent::PushMessage(msg) => shell.push_message(msg),
            RuntimeEvent::UpsertToolMessage { message, insert } => {
                shell.upsert_tool_message(message, insert);
            }
            // The tool card already presents the generated files or failure.
            RuntimeEvent::DirectModelTurnFinished(_) => {}
            RuntimeEvent::OpenAskQuestions {
                request_id,
                tool_call_id,
                tool_name,
                questions,
            } => {
                shell.open_ask_questions_form(request_id, tool_call_id, tool_name, questions);
            }
            RuntimeEvent::BeginAssistantResponse => {
                let should_reanchor_persisted_subagent_status =
                    should_reanchor_persisted_subagent_status_on_begin_assistant_response(
                        shell.messages.last(),
                        shell.persisted_standalone_pending_aux.as_ref(),
                    );
                shell
                    .messages
                    .push(ThreadMessage::new(MessageRole::Agent, String::new()));
                let idx = shell.messages.len() - 1;
                shell.assistant_aux_by_message.remove(&idx);
                shell.pending_assistant_msg_index = Some(idx);
                shell.last_completed_assistant_msg_index = None;
                if should_reanchor_persisted_subagent_status {
                    let previous_anchor = shell.persisted_standalone_pending_aux_anchor;
                    shell.persisted_standalone_pending_aux_anchor = Some(idx);
                    if previous_anchor != Some(idx) {
                        logging::log_event(&format!(
                            "[tui-subagent-anchor] begin-response-reanchor prev_anchor={:?} next_anchor={:?} status={}",
                            previous_anchor,
                            Some(idx),
                            shell
                                .persisted_standalone_pending_aux
                                .as_ref()
                                .map(|aux| aux.status_text.as_str())
                                .unwrap_or("<none>"),
                        ));
                    }
                }
            }
            RuntimeEvent::UpdatePendingAssistantThinking(thinking) => {
                if let Some(idx) = shell.pending_assistant_msg_index {
                    let entry = shell.assistant_aux_by_message.entry(idx).or_default();
                    entry.thinking = if thinking.trim().is_empty() {
                        None
                    } else {
                        Some(thinking)
                    };
                    if entry.thinking.is_none() && entry.compaction.is_none() {
                        shell.assistant_aux_by_message.remove(&idx);
                    }
                }
            }
            RuntimeEvent::AssistantThinkingSegmentFinalized(thinking) => {
                if let Some(idx) = shell
                    .pending_assistant_msg_index
                    .or(shell.last_completed_assistant_msg_index)
                {
                    let entry = shell.assistant_aux_by_message.entry(idx).or_default();
                    entry.thinking = if thinking.trim().is_empty() {
                        None
                    } else {
                        Some(thinking)
                    };
                    if entry.thinking.is_none() && entry.compaction.is_none() {
                        shell.assistant_aux_by_message.remove(&idx);
                    }
                }
            }
            RuntimeEvent::BackgroundCompactionCompleted(text) => {
                // Keep any streaming response bound to its own row.
                let idx = shell.messages.len();
                shell
                    .messages
                    .push(ThreadMessage::new(MessageRole::Agent, String::new()));
                shell
                    .assistant_aux_by_message
                    .entry(idx)
                    .or_default()
                    .compaction = Some(text);
            }
            RuntimeEvent::UpdatePendingAssistantCompaction(compaction) => {
                if let Some(idx) = shell.pending_assistant_msg_index {
                    let entry = shell.assistant_aux_by_message.entry(idx).or_default();
                    entry.compaction = if compaction.trim().is_empty() {
                        None
                    } else {
                        Some(compaction)
                    };
                    if entry.thinking.is_none() && entry.compaction.is_none() {
                        shell.assistant_aux_by_message.remove(&idx);
                    }
                }
            }
            RuntimeEvent::AssistantChunk(chunk) => {
                if let Some(idx) = shell.pending_assistant_msg_index
                    && let Some(msg) = shell.messages.get_mut(idx)
                {
                    msg.content.push_str(&chunk);
                }
            }
            RuntimeEvent::ReplacePendingAssistant(content) => {
                if let Some(idx) = shell.pending_assistant_msg_index {
                    if let Some(msg) = shell.messages.get_mut(idx) {
                        msg.content = content;
                        if msg.tool_block.take().is_some() {
                            shell.tool_index.rebuild(&shell.messages);
                        }
                    }
                } else {
                    shell
                        .messages
                        .push(ThreadMessage::new(MessageRole::Agent, content));
                }
            }
            RuntimeEvent::AssistantResponseCompleted => {
                shell.last_completed_assistant_msg_index = shell.pending_assistant_msg_index;
                shell.pending_assistant_msg_index = None;
            }
            RuntimeEvent::RemovePendingAssistant => {
                if let Some(idx) = shell.pending_assistant_msg_index.take() {
                    let has_persisted_aux =
                        shell.assistant_aux_by_message.get(&idx).is_some_and(|aux| {
                            aux.thinking
                                .as_ref()
                                .is_some_and(|value| !value.trim().is_empty())
                                || aux
                                    .compaction
                                    .as_ref()
                                    .is_some_and(|value| !value.trim().is_empty())
                        });
                    if !has_persisted_aux && idx < shell.messages.len() {
                        shell.adjust_persisted_standalone_pending_aux_anchor_for_removed_message(
                            idx,
                        );
                        remove_aux_for_removed_message(&mut shell.assistant_aux_by_message, idx);
                        shell.remove_message(idx);
                    }
                }
            }
            RuntimeEvent::ProvidersChanged { reason, .. } => {
                providers_changed_refresh_picker = true;
                if reason != "catalog" {
                    providers_changed_sync_config = true;
                }
            }
            RuntimeEvent::ContextUsageUpdated(usage) => {
                shell.context_usage = Some(usage);
            }
        }
    }

    let mut changed = had_events;
    if had_events {
        shell.bump_conversation_revision();
    }
    if providers_changed_sync_config {
        shell.pending_provider_config_sync = true;
    }
    if shell.flush_pending_provider_config_sync() {
        changed = true;
    }
    if providers_changed_refresh_picker
        && shell.overlay.is_model()
        && let Ok(resp) = shell.runtime.provider_list_instances(None)
    {
        shell
            .overlay
            .update_model_items(pickers::model_picker_items_from_instances(&resp.instances));
    }

    shell.sync_persisted_standalone_pending_aux();
    shell.sync_subagent_approval_input_state();
    changed
}
