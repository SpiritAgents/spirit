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
            let result = handler(&method, &params);
            let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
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
