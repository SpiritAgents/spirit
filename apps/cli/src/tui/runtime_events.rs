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
                let previous_len = shell.messages.len();
                shell.upsert_tool_message(message, insert);
                // Updating an existing card in place must not split text streamed
                // after that card, even when parallel calls finish out of order.
                if shell.messages.len() > previous_len
                    && let Some(idx) = shell.pending_assistant_msg_index.take()
                {
                    if shell.messages[idx].content.is_empty()
                        && !shell.assistant_aux_by_message.contains_key(&idx)
                    {
                        shell.adjust_persisted_standalone_pending_aux_anchor_for_removed_message(
                            idx,
                        );
                        remove_aux_for_removed_message(&mut shell.assistant_aux_by_message, idx);
                        shell.remove_message(idx);
                    } else {
                        shell.last_completed_assistant_msg_index = Some(idx);
                    }
                }
            }
            // The tool card already presents the generated files or failure.
            RuntimeEvent::DirectModelTurnFinished(_) | RuntimeEvent::TurnFinished(_) => {}
            RuntimeEvent::OpenAskQuestions {
                request_id,
                tool_call_id,
                tool_name,
                questions,
            } => {
                shell.open_ask_questions_form(request_id, tool_call_id, tool_name, questions);
            }
            RuntimeEvent::BeginAssistantResponse => {
                begin_assistant_segment(shell);
            }
            RuntimeEvent::UpdatePendingAssistantThinking(thinking) => {
                if shell.pending_assistant_msg_index.is_some() || !thinking.trim().is_empty() {
                    let idx = ensure_assistant_segment(shell);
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
                if shell.pending_assistant_msg_index.is_some() || !compaction.trim().is_empty() {
                    let idx = ensure_assistant_segment(shell);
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
                let idx = ensure_assistant_segment(shell);
                shell.messages[idx].content.push_str(&chunk);
            }
            RuntimeEvent::ReplacePendingAssistant(content) => {
                let idx = ensure_assistant_segment(shell);
                shell.messages[idx].content = content;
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

fn begin_assistant_segment(shell: &mut TuiShell) -> usize {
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
    idx
}

// An attached client can join a running turn after its begin event. Tools also
// delimit text segments without requiring a new begin event from the daemon.
fn ensure_assistant_segment(shell: &mut TuiShell) -> usize {
    shell
        .pending_assistant_msg_index
        .unwrap_or_else(|| begin_assistant_segment(shell))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::{
        client::DaemonClient,
        ws::test_support::{
            SERVER_OPCODE_TEXT, accept_ws_handshake, read_client_frame, write_server_frame,
        },
    };
    use serde_json::{Value, json};
    use std::{net::TcpListener, thread};

    #[test]
    fn attached_turn_streams_its_answer_below_parallel_tool_cards() {
        use ratatui::{Terminal, backend::TestBackend};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let mut send = |note: Value| {
                write_server_frame(
                    &mut socket,
                    SERVER_OPCODE_TEXT,
                    note.to_string().as_bytes(),
                    true,
                )
                .unwrap();
            };
            send(json!({
                "jsonrpc": "2.0", "method": "session.snapshot",
                "params": { "sessionId": "attached", "snapshot": {
                    "isBusy": true, "pendingImagePaths": [], "pendingMcpResources": [],
                    "hasPendingApproval": false, "hasPendingManualApproval": false, "hasPendingQuestions": false,
                    "threadModel": {"providerId":"local","name":"working","options":{"effort":"high"}}
                }}
            }));
            let mut sequence = 0;
            let mut emit = |event: Value| {
                sequence += 1;
                send(json!({
                    "jsonrpc":"2.0", "method":"runtime.event",
                    "params":{"sessionId":"attached","presentationSequence":sequence,"event":event}
                }));
            };
            // The initial begin event may have preceded the attachment.
            emit(json!({"kind":"assistant-chunk", "text":"Checking files"}));
            emit(json!({"kind":"assistant-response-completed"}));
            // A single begin can span all tools. The last tool can finish
            // after the answer starts, without breaking its text in two.
            emit(json!({"kind":"begin-assistant-response"}));
            let request = json!({
                "name": "read_file",
                "path": "/workspace/src/lib.rs",
                "input": {"Path": "/workspace/src/lib.rs"}
            });
            for i in 0..6 {
                emit(json!({
                    "kind": "tool-call-started", "toolName": "read_file",
                    "toolCallId": format!("read-{i}"), "request": request
                }));
            }
            for i in (0..6).rev() {
                if i == 0 {
                    emit(json!({"kind":"assistant-chunk","text":"Final "}));
                }
                emit(json!({"kind":"tool-execution-finished","execution":{
                    "toolName": "read_file", "toolCallId": format!("read-{i}"),
                    "request": request, "output": "ok", "failed": false
                }}));
            }
            emit(json!({"kind":"assistant-chunk","text":"answer"}));
            emit(json!({"kind":"assistant-response-completed"}));
            let _ = read_client_frame(&mut socket);
        });
        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut shell = TuiShell::test_over_client(client, "attached");
        let mut terminal = Terminal::new(TestBackend::new(80, 24)).unwrap();
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            shell.runtime.poll();
            if apply_runtime_events(&mut shell) {
                terminal
                    .draw(|frame| {
                        shell.draw(frame);
                    })
                    .unwrap();
                if shell.pending_assistant_msg_index.is_none()
                    && shell
                        .messages
                        .last()
                        .is_some_and(|msg| msg.content == "Final answer")
                {
                    break;
                }
            }
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(shell.messages.len(), 8);
        assert_eq!(shell.messages[0].content, "Checking files");
        assert!(shell.pending_assistant_msg_index.is_none());
        assert_eq!(shell.messages.last().unwrap().content, "Final answer");
        let screen = terminal
            .backend()
            .buffer()
            .content
            .iter()
            .map(|cell| cell.symbol())
            .collect::<String>();
        assert!(screen.contains("Final answer"), "{screen}");
        assert!(
            screen.contains("src/lib.rs") && !screen.contains("/workspace"),
            "{screen}"
        );
        assert!(screen.contains("working · High"), "{screen}");
        drop(shell);
        server.join().unwrap();
    }
}
