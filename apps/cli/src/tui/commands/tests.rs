use super::super::*;
use super::extensions::format_extension_list_message;
use super::history_pickers::truncate_rewind_preview;
use super::model::parse_optional_knob_clear_or_value;
use super::*;
use crate::daemon::{
    client::DaemonClient,
    ws::test_support::{
        SERVER_OPCODE_CLOSE, SERVER_OPCODE_TEXT, accept_ws_handshake, read_client_frame,
        write_server_frame,
    },
};
use serde_json::{Value, json};
use std::net::TcpListener;
use std::thread;

fn spawn_mock_rpc_shell<F>(handler: F) -> (TuiShell, thread::JoinHandle<Vec<(String, Value)>>)
where
    F: Fn(&str, &Value) -> Value + Send + 'static,
{
    spawn_mock_rpc_shell_fallible(move |method, params| Ok(handler(method, params)))
}

fn spawn_mock_rpc_shell_fallible<F>(
    handler: F,
) -> (TuiShell, thread::JoinHandle<Vec<(String, Value)>>)
where
    F: Fn(&str, &Value) -> std::result::Result<Value, Value> + Send + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let mut calls = Vec::new();
        loop {
            let Ok(frame) = read_client_frame(&mut socket) else {
                break;
            };
            if frame.opcode == SERVER_OPCODE_CLOSE {
                break;
            }
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let method = req["method"].as_str().unwrap_or("").to_string();
            let params = req["params"].clone();
            calls.push((method.clone(), params.clone()));
            let resp = match handler(&method, &params) {
                Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string(),
                Err(error) => json!({ "jsonrpc": "2.0", "id": id, "error": error }).to_string(),
            };
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        }
        calls
    });
    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    (TuiShell::test_over_client(client, "sess-cmd-test"), server)
}

#[test]
fn parse_optional_knob_clear_or_value_handles_defaults_and_custom_values() {
    assert_eq!(parse_optional_knob_clear_or_value(""), None);
    assert_eq!(parse_optional_knob_clear_or_value("   "), None);
    assert_eq!(parse_optional_knob_clear_or_value("default"), None);
    assert_eq!(parse_optional_knob_clear_or_value("DEFAULT"), None);
    assert_eq!(parse_optional_knob_clear_or_value("off"), None);
    assert_eq!(parse_optional_knob_clear_or_value("OFF"), None);
    assert_eq!(
        parse_optional_knob_clear_or_value("  flex "),
        Some("flex".to_string())
    );
}

#[test]
fn split_first_token_extracts_head_and_trimmed_tail() {
    assert_eq!(split_first_token(""), None);
    assert_eq!(split_first_token("   \t  "), None);
    assert_eq!(split_first_token("list"), Some(("list", "")));
    assert_eq!(
        split_first_token("  run   daily digest  "),
        Some(("run", "daily digest"))
    );
}

#[test]
fn truncate_rewind_preview_takes_first_line_and_appends_unicode_ellipsis() {
    assert_eq!(
        truncate_rewind_preview("first line\nsecond line"),
        "first line"
    );
    let exact = "a".repeat(48);
    assert_eq!(truncate_rewind_preview(&exact), exact);
    let long = "b".repeat(60);
    let truncated = truncate_rewind_preview(&long);
    assert_eq!(truncated.chars().count(), 49);
    assert!(truncated.ends_with('…'));
}

#[test]
fn format_extension_list_message_renders_empty_and_populated_entries() {
    rust_i18n::set_locale("en-US");
    let empty = format_extension_list_message(&[]);
    assert!(!empty.is_empty());

    let entry: CliExtensionEntry = serde_json::from_value(json!({
        "id": "ext/demo",
        "displayName": "Demo Extension",
        "version": "1.2.0",
        "enabled": true,
        "description": "Adds demo helpers",
        "author": {
            "name": "Spirit",
            "email": "dev@spirit.local"
        },
        "main": "dist/index.mjs",
        "supportedHosts": ["cli"],
        "archiveFileName": "demo.zip",
        "installedAtUnixMs": 1
    }))
    .unwrap();
    let populated = format_extension_list_message(&[entry]);
    assert!(populated.contains("- Demo Extension"));
    assert!(populated.contains("id: ext/demo"));
    assert!(populated.contains("version: 1.2.0"));
    assert!(populated.contains("author: Spirit"));
    assert!(populated.contains("email: dev@spirit.local"));
    assert!(populated.contains("source: demo.zip"));
}

#[test]
fn handle_automation_slash_dispatches_list_run_toggle_and_usage() {
    rust_i18n::set_locale("en-US");
    let (mut shell, server) = spawn_mock_rpc_shell(|method, params| match method {
        "host.listAutomations" => json!({
            "items": [{
                "id": "auto_1",
                "title": "Morning Sync",
                "scheduleLabel": "Daily 08:00",
                "enabled": true
            }]
        }),
        "host.toggleAutomation" => json!({
            "id": params["id"],
            "title": "Morning Sync",
            "enabled": params["enabled"].as_bool().unwrap_or(false)
        }),
        "host.runAutomation" => json!({
            "automationId": "auto_1",
            "title": "Morning Sync",
            "runId": "run_9",
            "sessionId": "sess_9",
            "status": "running"
        }),
        other => panic!("unexpected RPC: {other}"),
    });

    shell.handle_automation_slash(&[]);
    assert!(
        shell
            .messages
            .last()
            .unwrap()
            .content
            .contains("Morning Sync")
    );

    shell.handle_automation_slash(&["toggle", "Morning", "Sync", "off"]);
    assert!(shell.messages.last().unwrap().content.contains("Disabled"));

    shell.handle_automation_slash(&["run", "auto_1"]);
    assert!(shell.messages.last().unwrap().content.contains("run_9"));

    shell.handle_automation_slash(&["bogus"]);
    assert!(
        shell
            .messages
            .last()
            .unwrap()
            .content
            .contains("/automation")
    );

    drop(shell);
    let calls = server.join().unwrap();
    assert_eq!(calls.len(), 3);
    assert_eq!(calls[0].0, "host.listAutomations");
    assert_eq!(calls[1].0, "host.toggleAutomation");
    assert_eq!(calls[1].1["id"], "Morning Sync");
    assert_eq!(calls[1].1["enabled"], false);
    assert_eq!(calls[2].0, "host.runAutomation");
    assert_eq!(calls[2].1["id"], "auto_1");
}

#[test]
fn handle_task_slash_dispatches_list_run_and_usage() {
    rust_i18n::set_locale("en-US");
    let (mut shell, server) = spawn_mock_rpc_shell(|method, params| match method {
        "host.listWorkspaceTasks" => json!({
            "trustStatus": "allow",
            "items": [{
                "key": "ws:test",
                "label": "Test Suite",
                "type": "shell",
                "commandPreview": "cargo test",
                "sourceFile": ".spirit/tasks.json",
                "isBackground": false
            }]
        }),
        "host.runWorkspaceTask" => json!({
            "key": "ws:test",
            "label": params["task"],
            "exitCode": 0,
            "stdout": "all green\n",
            "stderr": "",
            "timedOut": false,
            "durationMs": 42
        }),
        other => panic!("unexpected RPC: {other}"),
    });

    shell.handle_task_slash(&["list"]);
    assert!(
        shell
            .messages
            .last()
            .unwrap()
            .content
            .contains("Test Suite")
    );

    shell.handle_task_slash(&["run", "Test", "Suite"]);
    let run_msg = &shell.messages.last().unwrap().content;
    assert!(run_msg.contains("Test Suite"));
    assert!(run_msg.contains("all green"));

    shell.handle_task_slash(&["unknown"]);
    assert!(shell.messages.last().unwrap().content.contains("/task"));

    drop(shell);
    let calls = server.join().unwrap();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].0, "host.listWorkspaceTasks");
    assert_eq!(calls[1].0, "host.runWorkspaceTask");
    assert_eq!(calls[1].1["task"], "Test Suite");
}

#[test]
fn handle_git_slash_dispatches_status_worktrees_and_usage() {
    rust_i18n::set_locale("en-US");
    let (mut shell, server) = spawn_mock_rpc_shell(|method, _params| match method {
        "host.gitStatus" => json!({
            "isRepository": true,
            "branch": "perf/cli",
            "aheadCount": 1,
            "behindCount": 0,
            "hasChanges": true,
            "needsPush": true,
            "isWorktree": false,
            "changes": [{
                "path": "src/untracked.rs",
                "code": "??"
            }]
        }),
        "host.gitWorktrees" => json!({
            "isRepository": true,
            "primaryRepoRoot": "/repo",
            "currentWorkspaceRoot": "/repo",
            "worktrees": [{
                "path": "/repo",
                "branch": "perf/cli"
            }]
        }),
        other => panic!("unexpected RPC: {other}"),
    });

    shell.handle_git_slash(&[]);
    let status_msg = &shell.messages.last().unwrap().content;
    assert!(status_msg.contains("Branch: perf/cli"));
    assert!(status_msg.contains("  ?? src/untracked.rs"));

    shell.handle_git_slash(&["worktrees"]);
    assert!(
        shell
            .messages
            .last()
            .unwrap()
            .content
            .contains("* /repo  [perf/cli] (main)")
    );

    shell.handle_git_slash(&["invalid"]);
    assert!(shell.messages.last().unwrap().content.contains("/git"));

    drop(shell);
    let calls = server.join().unwrap();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].0, "host.gitStatus");
    assert_eq!(calls[1].0, "host.gitWorktrees");
}

#[test]
fn rewind_and_fork_overlays_remain_mutually_exclusive_and_restore_aux_details() {
    let (mut shell, server) = spawn_mock_rpc_shell(|_, _| json!({}));
    shell
        .messages
        .push(ThreadMessage::new(MessageRole::User, "first".to_string()));
    shell.messages.push(ThreadMessage::new(
        MessageRole::Agent,
        "reply 1".to_string(),
    ));
    shell
        .messages
        .push(ThreadMessage::new(MessageRole::User, "second".to_string()));
    shell.messages.push(ThreadMessage::new(
        MessageRole::Agent,
        "reply 2".to_string(),
    ));
    assert!(shell.show_aux_details);

    // Entering rewind picker collapses aux details and remembers prior true state.
    shell.enter_rewind_picker_mode(0);
    assert!(shell.is_rewind_picker_active());
    assert!(!shell.is_fork_picker_active());
    assert!(!shell.show_aux_details);

    // Switching directly to fork picker atomically exits rewind and restores aux details.
    shell.open_fork_picker();
    assert!(!shell.is_rewind_picker_active());
    assert!(shell.is_fork_picker_active());
    assert!(shell.show_aux_details);

    shell.select_prev_fork_target();
    shell.cancel_fork_picker();
    assert!(!shell.has_active_overlay());

    drop(shell);
    assert!(server.join().unwrap().is_empty());
}

#[test]
fn history_pickers_report_empty_targets_without_activating_overlay() {
    rust_i18n::set_locale("en-US");
    let (mut shell, server) = spawn_mock_rpc_shell(|_, _| json!({}));

    shell.open_rewind_picker();
    assert!(!shell.is_rewind_picker_active());
    assert_eq!(
        shell.messages.last().unwrap().content,
        t!("tui.session.rewind.empty").into_owned()
    );

    // Clear the notice so fork also sees zero agent targets.
    shell.messages.clear();
    shell.open_fork_picker();
    assert!(!shell.is_fork_picker_active());
    assert_eq!(
        shell.messages.last().unwrap().content,
        t!("tui.session.fork.empty").into_owned()
    );

    drop(shell);
    assert!(server.join().unwrap().is_empty());
}

#[test]
fn history_pickers_open_step_wrap_and_cancel_for_both_rewind_and_fork() {
    rust_i18n::set_locale("en-US");
    let (mut shell, server) = spawn_mock_rpc_shell(|method, _params| match method {
        "session.create" => json!({ "sessionId": "sess-cmd-test" }),
        other => panic!("unexpected RPC: {other}"),
    });

    shell
        .messages
        .push(ThreadMessage::new(MessageRole::User, "first".to_string()));
    shell.messages.push(ThreadMessage::new(
        MessageRole::Agent,
        "reply 1".to_string(),
    ));
    shell
        .messages
        .push(ThreadMessage::new(MessageRole::User, "second".to_string()));
    shell.messages.push(ThreadMessage::new(
        MessageRole::Agent,
        "reply 2".to_string(),
    ));

    let stored = crate::ports::ThreadSessionListItem {
        session_id: "sess-cmd-test".to_string(),
        display_name: "Test".to_string(),
        workspace_root: "/workspace".to_string(),
        modified_at_unix_ms: 1,
    };
    shell
        .runtime
        .open_stored_session(&stored, &[1, 3])
        .expect("register rewindable message ids");

    // Rewind picker starts at the last rewindable user target and wraps in both directions.
    shell.open_rewind_picker();
    assert!(shell.is_rewind_picker_active());
    assert_eq!(shell.overlay.rewind_index(), Some(1));
    assert!(!shell.show_aux_details);

    shell.select_next_rewind_target();
    assert_eq!(shell.overlay.rewind_index(), Some(0));

    shell.select_prev_rewind_target();
    assert_eq!(shell.overlay.rewind_index(), Some(1));

    shell.cancel_rewind_picker();
    assert!(!shell.is_rewind_picker_active());
    assert!(shell.show_aux_details);

    // Fork picker starts at the last non-pending agent target and wraps in both directions.
    shell.open_fork_picker();
    assert!(shell.is_fork_picker_active());
    assert_eq!(shell.overlay.fork_index(), Some(1));

    shell.select_next_fork_target();
    assert_eq!(shell.overlay.fork_index(), Some(0));

    shell.select_prev_fork_target();
    assert_eq!(shell.overlay.fork_index(), Some(1));

    shell.cancel_fork_picker();
    assert!(!shell.is_fork_picker_active());

    // Confirming while inactive is a safe no-op that sends no daemon RPC.
    shell.confirm_rewind_picker();
    shell.confirm_fork_picker();
    assert!(!shell.has_active_overlay());

    drop(shell);
    let calls = server.join().unwrap();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].0, "session.create");
}

#[test]
fn rewind_and_fork_slash_handlers_discard_echoed_command_and_validate_arguments() {
    rust_i18n::set_locale("en-US");
    let (mut shell, server) = spawn_mock_rpc_shell(|_, _| json!({}));

    shell.messages.push(ThreadMessage::new(
        MessageRole::User,
        "/fork extra".to_string(),
    ));
    shell.handle_fork_slash("/fork extra");
    assert_eq!(shell.messages.len(), 1);
    assert_eq!(shell.messages[0].role, MessageRole::Agent);
    assert_eq!(
        shell.messages[0].content,
        t!("tui.session.fork.usage").into_owned()
    );

    shell.messages.clear();
    shell.messages.push(ThreadMessage::new(
        MessageRole::User,
        "/rewind 0".to_string(),
    ));
    shell.handle_rewind_slash("/rewind 0");
    assert_eq!(shell.messages.len(), 1);
    assert_eq!(shell.messages[0].role, MessageRole::Agent);
    assert_eq!(
        shell.messages[0].content,
        t!("tui.session.rewind.ordinal_from_one").into_owned()
    );

    drop(shell);
    assert!(server.join().unwrap().is_empty());
}

#[test]
fn history_pickers_confirm_cancels_out_of_bounds_without_rpc() {
    rust_i18n::set_locale("en-US");
    let (mut shell, server) = spawn_mock_rpc_shell(|_, _| json!({}));
    shell
        .messages
        .push(ThreadMessage::new(MessageRole::User, "first".to_string()));
    shell.messages.push(ThreadMessage::new(
        MessageRole::Agent,
        "reply 1".to_string(),
    ));

    // Rewind out-of-bounds selection closes the overlay and restores aux details with zero RPCs.
    shell.enter_rewind_picker_mode(99);
    assert!(shell.is_rewind_picker_active());
    assert!(!shell.show_aux_details);
    shell.confirm_rewind_picker();
    assert!(!shell.is_rewind_picker_active());
    assert!(shell.show_aux_details);

    // Fork out-of-bounds selection also closes cleanly with zero RPCs.
    shell.enter_fork_picker_mode(99);
    assert!(shell.is_fork_picker_active());
    shell.confirm_fork_picker();
    assert!(!shell.is_fork_picker_active());

    drop(shell);
    assert!(server.join().unwrap().is_empty());
}

#[test]
fn history_pickers_confirm_dispatches_daemon_rpc_and_reports_failures() {
    rust_i18n::set_locale("en-US");
    let (mut shell, server) = spawn_mock_rpc_shell_fallible(|method, _params| match method {
        "session.create" => Ok(json!({ "sessionId": "sess-cmd-test" })),
        "session.rewind" => Err(json!({ "code": -32000, "message": "rewind boom" })),
        "session.exportArchive" => Err(json!({ "code": -32000, "message": "fork boom" })),
        other => panic!("unexpected RPC: {other}"),
    });

    shell
        .messages
        .push(ThreadMessage::new(MessageRole::User, "first".to_string()));
    shell.messages.push(ThreadMessage::new(
        MessageRole::Agent,
        "reply 1".to_string(),
    ));
    shell
        .messages
        .push(ThreadMessage::new(MessageRole::User, "second".to_string()));
    shell.messages.push(ThreadMessage::new(
        MessageRole::Agent,
        "reply 2".to_string(),
    ));

    let stored = crate::ports::ThreadSessionListItem {
        session_id: "sess-cmd-test".to_string(),
        display_name: "Test".to_string(),
        workspace_root: "/workspace".to_string(),
        modified_at_unix_ms: 1,
    };
    shell
        .runtime
        .open_stored_session(&stored, &[1, 3])
        .expect("register rewindable message ids");

    // Confirming rewind closes overlay, restores aux details, calls session.rewind, and surfaces failure.
    shell.open_rewind_picker();
    assert!(shell.is_rewind_picker_active());
    assert!(!shell.show_aux_details);
    shell.confirm_rewind_picker();
    assert!(!shell.is_rewind_picker_active());
    assert!(shell.show_aux_details);
    let rewind_err = &shell.messages.last().unwrap().content;
    assert!(
        rewind_err.starts_with(t!("tui.session.rewind.failed", err = "").as_ref()),
        "got: {rewind_err}"
    );
    assert!(rewind_err.contains("rewind boom"), "got: {rewind_err}");

    // Confirming fork closes overlay, calls session.exportArchive, and surfaces failure.
    shell.open_fork_picker();
    assert!(shell.is_fork_picker_active());
    shell.confirm_fork_picker();
    assert!(!shell.is_fork_picker_active());
    let fork_err = &shell.messages.last().unwrap().content;
    assert!(
        fork_err.starts_with(t!("tui.session.fork.failed", err = "").as_ref()),
        "got: {fork_err}"
    );
    assert!(fork_err.contains("fork boom"), "got: {fork_err}");

    drop(shell);
    let calls = server.join().unwrap();
    assert_eq!(calls.len(), 3);
    assert_eq!(calls[0].0, "session.create");
    assert_eq!(calls[1].0, "session.rewind");
    assert_eq!(calls[1].1["messageId"], 3);
    assert_eq!(calls[2].0, "session.exportArchive");
}

#[test]
fn dismissing_rules_skills_and_extensions_forms_closes_even_when_save_rpc_fails() {
    rust_i18n::set_locale("en-US");
    let (mut shell, server) = spawn_mock_rpc_shell_fallible(|method, _| {
        if matches!(
            method,
            "host.writeRuleState"
                | "host.writeSkillState"
                | "host.setExtensionEnabled"
                | "host.listExtensions"
        ) {
            return Err(json!({ "code": -32000, "message": "daemon write error" }));
        }
        Ok(json!({}))
    });

    shell.forms.active = Some(crate::shell::bottom_form::new_rules_form(&[]));
    shell.dismiss_bottom_form();
    assert!(
        !shell.is_bottom_form_active(),
        "Esc in Rules form must not trap user when save RPC fails"
    );
    assert!(
        shell
            .messages
            .last()
            .is_some_and(|m| m.content.contains("daemon write error"))
    );

    shell.forms.active = Some(crate::shell::bottom_form::new_skills_form(&[]));
    shell.dismiss_bottom_form();
    assert!(
        !shell.is_bottom_form_active(),
        "Esc in Skills form must not trap user when save RPC fails"
    );
    assert!(
        shell
            .messages
            .last()
            .is_some_and(|m| m.content.contains("daemon write error"))
    );

    shell.forms.active = Some(crate::shell::bottom_form::new_extensions_form(&[]));
    shell.dismiss_bottom_form();
    assert!(
        !shell.is_bottom_form_active(),
        "Esc in Extensions form must not trap user when refresh/save RPC fails"
    );
    assert!(
        shell
            .messages
            .last()
            .is_some_and(|m| m.content.contains("Failed to read extension list"))
    );

    drop(shell);
    let _ = server.join().unwrap();
}

#[test]
fn skills_and_extensions_forms_support_line_scrolling_and_overlays_block_background_mouse() {
    let (mut shell, server) = spawn_mock_rpc_shell(|_, _| json!({}));

    assert!(!shell.blocks_conversation_mouse_selection());

    // Skills form scrolls by line offset (just like Rules).
    shell.forms.active = Some(crate::shell::bottom_form::new_skills_form(&[]));
    assert!(shell.blocks_conversation_mouse_selection());
    assert!(shell.scroll_active_overlay_down(3));
    assert_eq!(shell.forms.active.as_ref().unwrap().scroll_offset, 3);
    assert!(shell.scroll_active_overlay_up(2));
    assert_eq!(shell.forms.active.as_ref().unwrap().scroll_offset, 1);

    // Extensions form scrolls by line offset too.
    shell.forms.active = Some(crate::shell::bottom_form::new_extensions_form(&[]));
    assert!(shell.blocks_conversation_mouse_selection());
    assert!(shell.scroll_active_overlay_down(4));
    assert_eq!(shell.forms.active.as_ref().unwrap().scroll_offset, 4);
    assert!(shell.scroll_active_overlay_up(1));
    assert_eq!(shell.forms.active.as_ref().unwrap().scroll_offset, 3);
    shell.forms.active = None;

    // Active picker consumes mouse scroll and blocks background selection.
    shell.open_approval_picker();
    assert!(shell.blocks_conversation_mouse_selection());
    let before_idx = shell.view_model().approval_picker_index;
    assert!(shell.scroll_active_overlay_down(3));
    assert_ne!(shell.view_model().approval_picker_index, before_idx);
    assert!(shell.scroll_active_overlay_up(3));
    assert_eq!(shell.view_model().approval_picker_index, before_idx);
    shell.cancel_approval_picker();

    assert!(!shell.blocks_conversation_mouse_selection());
    assert!(!shell.scroll_active_overlay_up(3));

    drop(shell);
    let _ = server.join().unwrap();
}

#[test]
fn bottom_form_validation_errors_display_inline_and_clear_on_edit() {
    rust_i18n::set_locale("en-US");
    let (mut shell, server) = spawn_mock_rpc_shell(|_, _| json!({}));
    let initial_msg_count = shell.messages.len();

    shell.forms.active = Some(crate::shell::bottom_form::new_mcp_add_form());
    shell.save_bottom_form();
    assert_eq!(
        shell.messages.len(),
        initial_msg_count,
        "validation failure must not push a hidden chat message behind the form"
    );
    let inline_err = shell
        .forms
        .active
        .as_ref()
        .and_then(|f| f.error_message.as_deref());
    assert!(
        inline_err.is_some_and(|e| !e.is_empty()),
        "expected inline error_message on active form"
    );

    shell.bottom_form_insert_char('a');
    assert_eq!(
        shell
            .forms
            .active
            .as_ref()
            .and_then(|f| f.error_message.as_deref()),
        None,
        "editing a field should clear the stale inline error"
    );

    // Same for ModelAddManual validation errors.
    shell.forms.active = Some(crate::shell::bottom_form::new_manual_model_add_form(
        "inst-1".to_string(),
        "Sample",
    ));
    shell.save_bottom_form();
    assert_eq!(shell.messages.len(), initial_msg_count);
    assert!(
        shell
            .forms
            .active
            .as_ref()
            .and_then(|f| f.error_message.as_deref())
            .is_some()
    );

    drop(shell);
    let _ = server.join().unwrap();
}

#[test]
fn no_workspace_binding_skips_file_references_localizes_notice_and_resyncs_on_new_session() {
    rust_i18n::set_locale("en-US");
    let (mut shell, server) = spawn_mock_rpc_shell(|method, _| match method {
        "host.loadCliMetadata" => json!({
            "ruleEntries": [],
            "skillEntries": [],
            "extensionSkillEntries": [],
            "planMetadata": {
                "agentMode": "agent",
                "path": "",
                "exists": false
            }
        }),
        "session.create" => json!({
            "sessionId": "sess-fresh",
            "workspaceRoot": "/workspace",
            "attachmentCount": 0
        }),
        "session.attach" => json!({
            "snapshot": {
                "pendingUserTurn": null,
                "pendingImagePaths": [],
                "pendingMcpResources": [],
                "pendingAuxState": null,
                "hasPendingApproval": false,
                "hasPendingManualApproval": false,
                "hasPendingQuestions": false,
                "currentPendingApproval": null,
                "childSessions": [],
                "currentPendingQuestions": null,
                "isBusy": false,
                "loopEnabled": false,
                "approvalLevel": "default",
                "backgroundToolStatus": null
            }
        }),
        "session.detach" => json!({ "ok": true }),
        "session.discardDraft" => json!({ "discarded": true }),
        "session.mcp" => json!({ "revision": 0, "servers": [] }),
        "host.primeWorkspaceFileReferenceIndex" => json!({ "ok": true }),
        other => panic!("unexpected RPC method: {other}"),
    });

    // Simulate daemon moving the session to "none" workspace via pending workspace change.
    shell.workspace_binding = crate::ports::WorkspaceBinding::None;
    shell.input.value = "@src/main".to_string();
    shell.input.cursor = shell.input.value.chars().count();
    shell.refresh_suggestions();
    assert!(shell.slash.suggestions.is_empty());
    assert!(!shell.file_reference_index_loading);

    // `/new` must resync workspace_binding back to Project (launch workspace).
    shell.start_new_session_for_slash();
    assert_eq!(
        shell.workspace_binding,
        crate::ports::WorkspaceBinding::Project
    );

    drop(shell);
    let calls = server.join().unwrap();
    assert!(
        !calls
            .iter()
            .any(|(method, _)| method == "host.listWorkspaceFileReferenceSuggestions"),
        "expected no file-reference RPC when workspace_binding is None: {calls:?}"
    );
    assert!(
        calls
            .iter()
            .any(|(method, params)| method == "session.create"
                && params["workspaceRoot"] == "/workspace"),
        "expected /new to create session in launch workspace: {calls:?}"
    );
}

#[test]
fn pending_no_workspace_change_skips_prime_localizes_notice_and_open_stored_resyncs_binding() {
    rust_i18n::set_locale("en-US");
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || -> Vec<(String, Value)> {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();

        let notif = json!({
            "jsonrpc": "2.0",
            "method": "session.workspaceChanged",
            "params": {
                "sessionId": "sess-cmd-test",
                "sessionKind": "default",
                "previousWorkspaceRoot": "/workspace",
                "workspaceRoot": "/tmp/fake-home",
                "workspaceBinding": "none",
                "workLocation": "local",
                "updatedAtUnixMs": 1
            }
        })
        .to_string();
        write_server_frame(&mut socket, SERVER_OPCODE_TEXT, notif.as_bytes(), true).unwrap();

        let mut recorded = Vec::new();
        loop {
            let frame = match read_client_frame(&mut socket) {
                Ok(frame) => frame,
                Err(_) => break,
            };
            if frame.opcode == SERVER_OPCODE_CLOSE {
                break;
            }
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let method = req["method"].as_str().unwrap_or("").to_string();
            let params = req["params"].clone();
            recorded.push((method.clone(), params));

            let result = match method.as_str() {
                "session.poll" => json!({
                    "snapshot": {
                        "pendingUserTurn": null,
                        "pendingImagePaths": [],
                        "pendingMcpResources": [],
                        "pendingAuxState": null,
                        "hasPendingApproval": false,
                        "hasPendingManualApproval": false,
                        "hasPendingQuestions": false,
                        "currentPendingApproval": null,
                        "childSessions": [],
                        "currentPendingQuestions": null,
                        "isBusy": false,
                        "loopEnabled": false,
                        "approvalLevel": "default",
                        "backgroundToolStatus": null
                    }
                }),
                "host.loadCliMetadata" => json!({
                    "ruleEntries": [],
                    "skillEntries": [],
                    "extensionSkillEntries": [],
                    "planMetadata": {
                        "agentMode": "agent",
                        "path": "",
                        "exists": false
                    }
                }),
                "session.loadStored" => json!({
                    "sessionId": "sess-proj",
                    "kind": "default",
                    "displayName": "Project Thread",
                    "workspaceRoot": "/workspace-proj",
                    "modifiedAtUnixMs": 1_700_000_000_000u64,
                    "transcriptPath": "/data/sessions/sess-proj/transcript.jsonl",
                    "sessionTitleSource": "seed",
                    "loopEnabled": false,
                    "llmHistory": [],
                    "subagentSessions": [],
                    "desktopMessageTimeline": [],
                    "desktopMessageTimelineRevision": 0,
                    "subagentDesktopTimelines": {},
                    "rewindableMessageIds": []
                }),
                "session.create" => json!({
                    "sessionId": "sess-proj",
                    "workspaceRoot": "/workspace-proj",
                    "attachmentCount": 0
                }),
                "session.attach" => json!({
                    "snapshot": {
                        "pendingUserTurn": null,
                        "pendingImagePaths": [],
                        "pendingMcpResources": [],
                        "pendingAuxState": null,
                        "hasPendingApproval": false,
                        "hasPendingManualApproval": false,
                        "hasPendingQuestions": false,
                        "currentPendingApproval": null,
                        "childSessions": [],
                        "currentPendingQuestions": null,
                        "isBusy": false,
                        "loopEnabled": false,
                        "approvalLevel": "default",
                        "backgroundToolStatus": null
                    }
                }),
                "session.detach" => json!({ "ok": true }),
                "session.discardDraft" => json!({ "discarded": true }),
                "session.exportArchive" => json!({
                    "messages": [],
                    "llmHistory": [],
                    "desktopMessages": []
                }),
                "session.mcp" => json!({ "revision": 0, "servers": [] }),
                "host.primeWorkspaceFileReferenceIndex" => json!({ "ok": true }),
                "session.listTodos" => json!({ "todos": [] }),
                other => panic!("unexpected RPC: {other}"),
            };
            let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        }
        recorded
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut shell = TuiShell::test_over_client(client, "sess-cmd-test");

    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    while std::time::Instant::now() < deadline {
        shell.runtime.poll();
        if shell.apply_pending_workspace_change() {
            break;
        }
        thread::sleep(std::time::Duration::from_millis(10));
    }

    assert_eq!(
        shell.workspace_binding,
        crate::ports::WorkspaceBinding::None
    );
    assert_eq!(
        shell.messages.last().map(|m| m.content.as_str()),
        Some("Moved workspace to No Workspace.")
    );

    // Opening a stored project session must resync workspace_binding back to Project.
    shell.load_stored_session("sess-proj");
    assert_eq!(
        shell.workspace_binding,
        crate::ports::WorkspaceBinding::Project
    );

    drop(shell);
    let calls = server.join().unwrap();
    let metadata_calls: Vec<&Value> = calls
        .iter()
        .filter(|(method, _)| method == "host.loadCliMetadata")
        .map(|(_, params)| params)
        .collect();
    assert!(
        metadata_calls
            .iter()
            .any(|params| params["workspaceBinding"] == "none"),
        "expected host.loadCliMetadata with workspaceBinding=none: {metadata_calls:?}"
    );
    let prime_calls: Vec<&Value> = calls
        .iter()
        .filter(|(method, _)| method == "host.primeWorkspaceFileReferenceIndex")
        .map(|(_, params)| params)
        .collect();
    assert!(
        !prime_calls
            .iter()
            .any(|params| params["workspaceRoot"] == "/tmp/fake-home"),
        "must not prime file reference index for no-workspace root: {prime_calls:?}"
    );
}
