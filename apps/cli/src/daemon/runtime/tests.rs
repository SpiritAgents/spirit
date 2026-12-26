use super::*;
use crate::{
    daemon::{
        client::{DaemonClient, is_transport_failure},
        ws::test_support::{
            SERVER_OPCODE_CLOSE, SERVER_OPCODE_TEXT, accept_ws_handshake, read_client_frame,
            write_server_frame,
        },
    },
    host_protocol::{WorkspaceCapabilityTrustDecision, WorkspaceCapabilityTrustRequest},
    host_runtime::RuntimeEvent,
    ports::ApprovalLevel,
};
use serde_json::json;
use std::net::TcpListener;
use std::thread;

fn test_runtime_over_client(client: DaemonClient, session_id: &str) -> DaemonRuntime {
    DaemonRuntime::test_over_client(client, session_id)
}

fn minimal_snapshot_json() -> Value {
    json!({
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
        "approvalLevel": "default",
        "backgroundToolStatus": null
    })
}

#[test]
fn interrupted_browser_poll_allows_cancellation_before_the_poll_returns() {
    use std::sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    };
    let interrupted = Arc::new(AtomicBool::new(false));
    let flag = interrupted.clone();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let mut read = || -> Value {
            let frame = read_client_frame(&mut socket).unwrap();
            serde_json::from_slice(&frame.payload).unwrap()
        };
        let poll = read();
        assert_eq!(poll["method"], "provider.auth.poll");
        flag.store(true, Ordering::SeqCst);
        let cancel = read();
        assert_eq!(cancel["method"], "provider.auth.cancel");
        assert_eq!(cancel["params"]["sessionId"], "auth-1");
        for id in [&poll["id"], &cancel["id"]] {
            let response = json!({"jsonrpc":"2.0", "id":id, "result":{"ok":true}});
            write_server_frame(
                &mut socket,
                SERVER_OPCODE_TEXT,
                response.to_string().as_bytes(),
                true,
            )
            .unwrap();
        }
    });
    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "chat-session");
    let request = crate::host_protocol::ProviderAuthPollRequest {
        session_id: "auth-1".into(),
        authorization_code: None,
        advance: Some(true),
    };
    assert!(runtime.provider_auth_poll(&request, &interrupted).is_err());
    assert!(
        runtime
            .provider_auth_cancel(&request.session_id)
            .unwrap()
            .ok
    );
    server.join().unwrap();
}

#[test]
fn interactive_session_start_queues_trust_request_and_completes_after_reply() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();

    let server = thread::spawn(move || -> String {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();

        let mut start_id: Option<u64> = None;
        let mut recorded_decision: Option<String> = None;
        loop {
            let frame = read_client_frame(&mut socket).unwrap();
            if frame.opcode == SERVER_OPCODE_CLOSE {
                break;
            }
            assert_eq!(frame.opcode, SERVER_OPCODE_TEXT);
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            match req["method"].as_str().unwrap_or("") {
                "session.runSessionStart" => {
                    start_id = Some(id);
                    // Daemon broadcasts workspace.trustRequested while session.runSessionStart is awaiting.
                    let trust_notification = json!({
                        "jsonrpc": "2.0",
                        "method": "workspace.trustRequested",
                        "params": {
                            "sessionId": "sess-1",
                            "requestId": "trust-req-1",
                            "request": {
                                "workspaceRoot": "/workspace",
                                "contentHash": "abc123",
                                "hashChanged": false,
                                "hooks": [{
                                    "event": "SessionStart",
                                    "command": "echo hi",
                                    "resolvedPath": "/workspace/.spirit/hooks.json"
                                }]
                            }
                        }
                    })
                    .to_string();
                    write_server_frame(
                        &mut socket,
                        SERVER_OPCODE_TEXT,
                        trust_notification.as_bytes(),
                        true,
                    )
                    .unwrap();
                }
                "session.takeCompletedManualToolCommandResult" => {
                    let resp = json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": null
                    })
                    .to_string();
                    write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true)
                        .unwrap();
                }
                "session.replyWorkspaceCapabilityTrust" => {
                    recorded_decision = req["params"]["decision"].as_str().map(str::to_string);
                    let reply_resp =
                        json!({ "jsonrpc": "2.0", "id": id, "result": { "ok": true } }).to_string();
                    write_server_frame(
                        &mut socket,
                        SERVER_OPCODE_TEXT,
                        reply_resp.as_bytes(),
                        true,
                    )
                    .unwrap();
                    if let Some(pending_start_id) = start_id.take() {
                        let start_resp = json!({
                            "jsonrpc": "2.0",
                            "id": pending_start_id,
                            "result": { "ok": true }
                        })
                        .to_string();
                        write_server_frame(
                            &mut socket,
                            SERVER_OPCODE_TEXT,
                            start_resp.as_bytes(),
                            true,
                        )
                        .unwrap();
                    }
                }
                "session.poll" => {
                    let poll_resp = json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "snapshot": minimal_snapshot_json() }
                    })
                    .to_string();
                    write_server_frame(&mut socket, SERVER_OPCODE_TEXT, poll_resp.as_bytes(), true)
                        .unwrap();
                }
                other => panic!("unexpected RPC method: {other}"),
            }
        }
        recorded_decision.expect("expected trust decision")
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-1");
    runtime.set_interactive_workspace_trust(true);
    runtime.start_session_start("startup").unwrap();

    // Outer event loop polls until the trust request arrives (never blocking inside a raw-pointer callback).
    let mut pending = None;
    for _ in 0..40 {
        runtime.poll();
        if let Some(req) = runtime.take_pending_workspace_trust_request() {
            pending = Some(req);
            break;
        }
        thread::sleep(Duration::from_millis(5));
    }
    let pending = pending.expect("interactive trust request should be queued");
    assert_eq!(pending.request_id, "trust-req-1");
    assert_eq!(pending.request.hooks.len(), 1);

    runtime.reply_workspace_capability_trust(
        &pending.request_id,
        WorkspaceCapabilityTrustDecision::AllowOnce,
    );
    for _ in 0..40 {
        runtime.poll();
        if runtime.pending_session_start_rpc_id.is_none() {
            break;
        }
        thread::sleep(Duration::from_millis(5));
    }
    assert!(runtime.pending_session_start_rpc_id.is_none());
    assert!(!runtime.daemon_failed);
    runtime.client.close();

    assert_eq!(server.join().unwrap(), "allowOnce");
}

#[test]
fn noninteractive_run_session_start_auto_denies_trust_request_without_blocking() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();

    let server = thread::spawn(move || -> String {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();

        let start_frame = read_client_frame(&mut socket).unwrap();
        let start_req: Value = serde_json::from_slice(&start_frame.payload).unwrap();
        let start_id = start_req["id"].as_u64().unwrap();

        let trust_notification = json!({
            "jsonrpc": "2.0",
            "method": "workspace.trustRequested",
            "params": {
                "sessionId": "sess-2",
                "requestId": "trust-req-2",
                "request": {
                    "workspaceRoot": "/workspace",
                    "contentHash": "def456",
                    "hashChanged": true,
                    "hooks": []
                }
            }
        })
        .to_string();
        write_server_frame(
            &mut socket,
            SERVER_OPCODE_TEXT,
            trust_notification.as_bytes(),
            true,
        )
        .unwrap();

        let reply_frame = read_client_frame(&mut socket).unwrap();
        let reply_req: Value = serde_json::from_slice(&reply_frame.payload).unwrap();
        assert_eq!(reply_req["method"], "session.replyWorkspaceCapabilityTrust");
        let decision = reply_req["params"]["decision"]
            .as_str()
            .unwrap()
            .to_string();

        for resp in [
            json!({ "jsonrpc": "2.0", "id": reply_req["id"], "result": { "ok": true } }),
            json!({ "jsonrpc": "2.0", "id": start_id, "result": { "ok": true } }),
        ] {
            let text = resp.to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, text.as_bytes(), true).unwrap();
        }

        let poll_frame = read_client_frame(&mut socket).unwrap();
        let poll_req: Value = serde_json::from_slice(&poll_frame.payload).unwrap();
        let poll_resp = json!({
            "jsonrpc": "2.0",
            "id": poll_req["id"],
            "result": { "snapshot": minimal_snapshot_json() }
        })
        .to_string();
        write_server_frame(&mut socket, SERVER_OPCODE_TEXT, poll_resp.as_bytes(), true).unwrap();

        let _ = read_client_frame(&mut socket);
        decision
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-2");
    runtime.run_session_start("startup").unwrap();
    runtime.client.close();

    assert_eq!(server.join().unwrap(), "deny");
}

#[test]
fn session_start_rpc_error_does_not_mark_daemon_failed() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();

    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();

        loop {
            let frame = read_client_frame(&mut socket).unwrap();
            if frame.opcode == SERVER_OPCODE_CLOSE {
                break;
            }
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let resp = match req["method"].as_str().unwrap_or("") {
                "session.runSessionStart" => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32000, "message": "hook script exited with code 1" }
                }),
                "session.takeCompletedManualToolCommandResult" => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": null
                }),
                other => panic!("unexpected RPC method: {other}"),
            }
            .to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        }
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-err");
    runtime.set_interactive_workspace_trust(true);
    runtime.start_session_start("startup").unwrap();

    for _ in 0..40 {
        runtime.poll();
        if runtime.pending_session_start_rpc_id.is_none() {
            break;
        }
        thread::sleep(Duration::from_millis(5));
    }

    assert!(runtime.pending_session_start_rpc_id.is_none());
    assert!(
        !runtime.daemon_failed,
        "a regular session.runSessionStart RPC failure must not kill the daemon connection"
    );
    runtime.client.close();
    server.join().unwrap();
}

#[test]
fn extension_and_provider_rpcs_send_locale_and_web_fetch_enabled() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();

    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();

        let mut recorded = Vec::new();
        loop {
            let frame = read_client_frame(&mut socket).unwrap();
            if frame.opcode == SERVER_OPCODE_CLOSE {
                break;
            }
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let method = req["method"].as_str().unwrap_or("").to_string();
            let params = req["params"].clone();
            recorded.push((method.clone(), params));

            let result = match method.as_str() {
                "host.listExtensions" => json!([]),
                "provider.listCatalog" => json!({ "items": [] }),
                "provider.listInstances" => json!({ "instances": [] }),
                "session.setWebToolExposure" => json!({ "ok": true }),
                other => panic!("unexpected RPC method: {other}"),
            };
            let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        }
        recorded
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-provider");

    assert!(runtime.list_extensions().unwrap().is_empty());
    assert!(
        runtime
            .provider_list_catalog(Some("zh-Hans-CN"))
            .unwrap()
            .items
            .is_empty()
    );
    assert!(
        runtime
            .provider_list_instances(Some("ja"))
            .unwrap()
            .instances
            .is_empty()
    );
    runtime.apply_web_tool_exposure_to_daemon().unwrap();
    runtime.client.close();

    let recorded = server.join().unwrap();
    assert_eq!(recorded.len(), 4);
    assert!(
        recorded[0].1["locale"]
            .as_str()
            .is_some_and(|locale| !locale.is_empty())
    );
    assert_eq!(recorded[1].1["locale"], "zh-Hans-CN");
    assert_eq!(recorded[2].1["locale"], "ja");
    assert_eq!(recorded[3].1["webFetchEnabled"], true);
}

#[test]
fn reconnect_with_client_recovers_from_failed_state_and_reattaches_session() {
    let listener1 = TcpListener::bind("127.0.0.1:0").unwrap();
    let port1 = listener1.local_addr().unwrap().port();
    let server1 = thread::spawn(move || {
        let (mut socket, _) = listener1.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        drop(socket);
    });

    let client1 = DaemonClient::connect("127.0.0.1", port1, "token").unwrap();
    let mut runtime = test_runtime_over_client(client1, "sess-recover");
    let err = runtime.call_host_rpc("host.getConfig", json!({}));
    assert!(err.is_err());
    assert!(runtime.daemon_failed);
    server1.join().unwrap();

    let listener2 = TcpListener::bind("127.0.0.1:0").unwrap();
    let port2 = listener2.local_addr().unwrap().port();
    let server2 = thread::spawn(move || {
        let (mut socket, _) = listener2.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let mut methods = Vec::new();
        loop {
            let frame = read_client_frame(&mut socket).unwrap();
            if frame.opcode == SERVER_OPCODE_CLOSE {
                break;
            }
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let method = req["method"].as_str().unwrap_or("").to_string();
            methods.push((method.clone(), req["params"].clone()));
            let result = match method.as_str() {
                "server.setLlmClientVersion" => json!({ "ok": true }),
                "session.create" => {
                    json!({ "sessionId": "sess-recover", "workspaceRoot": "/workspace" })
                }
                "session.attach" => json!({ "snapshot": minimal_snapshot_json() }),
                "session.listStored" => json!([]),
                other => panic!("unexpected RPC method: {other}"),
            };
            let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        }
        methods
    });

    let client2 = DaemonClient::connect("127.0.0.1", port2, "token").unwrap();
    runtime
        .reconnect_with_client(client2)
        .expect("reconnect should succeed");
    assert!(!runtime.daemon_failed);
    assert_eq!(runtime.session_id.as_deref(), Some("sess-recover"));
    assert!(runtime.sync.desktop_timeline_resync_pending);
    let reconnect_events = runtime.drain_events();
    assert!(
        reconnect_events.iter().any(|event| matches!(
            event,
            RuntimeEvent::PushMessage(msg)
                if msg.content == rust_i18n::t!("tui.daemon.reconnected").as_ref()
        )),
        "expected localized reconnected notice after recovering from daemon_failed"
    );
    assert!(runtime.list_stored_sessions().unwrap().is_empty());
    runtime.client.close();

    let methods = server2.join().unwrap();
    let names: Vec<&str> = methods.iter().map(|(m, _)| m.as_str()).collect();
    assert_eq!(
        names,
        vec![
            "server.setLlmClientVersion",
            "session.create",
            "session.attach",
            "session.listStored"
        ]
    );
    assert_eq!(methods[1].1["sessionId"], "sess-recover");
}

#[test]
fn call_host_rpc_preserves_target_session_id_for_load_stored() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let frame = read_client_frame(&mut socket).unwrap();
        let req: Value = serde_json::from_slice(&frame.payload).unwrap();
        let id = req["id"].as_u64().unwrap();
        let requested_sid = req["params"]["sessionId"].as_str().unwrap().to_string();
        let resp = json!({ "jsonrpc": "2.0", "id": id, "result": { "ok": true } }).to_string();
        write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        let _ = read_client_frame(&mut socket);
        requested_sid
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "active-session-id");
    let _ = runtime
        .call_host_rpc(
            "session.loadStored",
            json!({ "sessionId": "other-stored-session" }),
        )
        .unwrap();
    runtime.client.close();

    assert_eq!(server.join().unwrap(), "other-stored-session");
}

#[test]
fn reconnect_backoff_grows_until_the_cap() {
    let next = DaemonRuntime::next_reconnect_backoff;
    assert!(next(INITIAL_RECONNECT_BACKOFF) > INITIAL_RECONNECT_BACKOFF);
    assert_eq!(next(MAX_RECONNECT_BACKOFF), MAX_RECONNECT_BACKOFF);
}

#[test]
fn runtime_event_notifications_set_wake_flag_and_deliver_text_deltas() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();

        for note in [
            json!({
                "jsonrpc": "2.0",
                "method": "runtime.event",
                "params": {
                    "sessionId": "sess-stream",
                    "event": { "kind": "assistant-chunk", "text": "Hello " }
                }
            }),
            json!({
                "jsonrpc": "2.0",
                "method": "runtime.event",
                "params": {
                    "sessionId": "sess-stream",
                    "event": { "kind": "assistant-chunk", "text": "world!" }
                }
            }),
            json!({
                "jsonrpc": "2.0",
                "method": "runtime.event",
                "params": {
                    "sessionId": "other-session",
                    "event": { "kind": "assistant-chunk", "text": "ignored" }
                }
            }),
        ] {
            let text = note.to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, text.as_bytes(), true).unwrap();
        }
        let _ = read_client_frame(&mut socket);
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-stream");

    let mut received = String::new();
    for _ in 0..40 {
        if runtime.has_pending_activity() {
            runtime.poll();
            for event in runtime.drain_events() {
                if let RuntimeEvent::AssistantChunk(delta) = event {
                    received.push_str(&delta);
                }
            }
            if received == "Hello world!" {
                break;
            }
        }
        thread::sleep(Duration::from_millis(5));
    }

    assert_eq!(received, "Hello world!");
    runtime.client.close();
    server.join().unwrap();
}

#[test]
fn snapshot_notification_syncs_busy_and_approval_state() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();

        let mut snap = minimal_snapshot_json();
        snap["isBusy"] = json!(true);
        snap["approvalLevel"] = json!("bypass-approval");
        snap["threadModel"] = json!({"providerId": "local", "name": "working", "options": {"thinkingEnabled": false}});
        snap["pendingImagePaths"] = json!(["/tmp/a.png"]);
        let note = json!({
            "jsonrpc": "2.0",
            "method": "session.snapshot",
            "params": {
                "sessionId": "sess-snap",
                "snapshot": snap
            }
        })
        .to_string();
        write_server_frame(&mut socket, SERVER_OPCODE_TEXT, note.as_bytes(), true).unwrap();
        let _ = read_client_frame(&mut socket);
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-snap");
    for _ in 0..40 {
        runtime.poll();
        if runtime.is_busy() {
            break;
        }
        thread::sleep(Duration::from_millis(5));
    }
    assert!(runtime.is_busy());
    assert_eq!(runtime.approval_level(), ApprovalLevel::BypassApproval);
    assert_eq!(runtime.session().pending_image_paths(), &["/tmp/a.png"]);
    assert_eq!(runtime.config().active_model.name, "working");
    assert_ne!(runtime.config.active_model.name, "working");
    runtime.apply_runtime_snapshot(serde_json::from_value(minimal_snapshot_json()).unwrap());
    assert_eq!(runtime.config().active_model, runtime.config.active_model);
    runtime.client.close();
    server.join().unwrap();
}

#[test]
fn remote_confirmation_notification_is_captured_and_cleared_once() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();

        let note = json!({
            "jsonrpc": "2.0",
            "method": "remote.confirmationRequested",
            "params": {
                "pairingId": "pair-42",
                "deviceName": "Laptop"
            }
        })
        .to_string();
        write_server_frame(&mut socket, SERVER_OPCODE_TEXT, note.as_bytes(), true).unwrap();
        let _ = read_client_frame(&mut socket);
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-remote");
    let mut captured = None;
    for _ in 0..40 {
        runtime.poll();
        if let Some(value) = runtime.take_remote_control_confirmation() {
            captured = Some(value);
            break;
        }
        thread::sleep(Duration::from_millis(5));
    }
    let captured = captured.expect("confirmation notification should arrive");
    assert_eq!(captured["pairingId"], "pair-42");
    assert!(runtime.take_remote_control_confirmation().is_none());
    runtime.client.close();
    server.join().unwrap();
}

#[test]
fn desktop_timeline_updated_notification_marks_resync_when_revision_advances() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();

        let note = json!({
            "jsonrpc": "2.0",
            "method": "session.desktopTimelineUpdated",
            "params": {
                "sessionId": "sess-tl",
                "revision": 7
            }
        })
        .to_string();
        write_server_frame(&mut socket, SERVER_OPCODE_TEXT, note.as_bytes(), true).unwrap();
        let _ = read_client_frame(&mut socket);
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-tl");
    assert!(!runtime.desktop_timeline_resync_pending());
    for _ in 0..40 {
        runtime.poll();
        if runtime.desktop_timeline_resync_pending() {
            assert_eq!(runtime.timeline_revision, 0);
            runtime.client.close();
            server.join().unwrap();
            return;
        }
        thread::sleep(Duration::from_millis(5));
    }
    panic!("desktopTimelineUpdated notification was not observed");
}

#[test]
fn save_config_and_load_stored_session_reuse_active_daemon_connection() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let mut seen = Vec::new();
        loop {
            let frame = read_client_frame(&mut socket).unwrap();
            if frame.opcode == SERVER_OPCODE_CLOSE {
                break;
            }
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let method = req["method"].as_str().unwrap_or("").to_string();
            seen.push(method.clone());
            let result = match method.as_str() {
                "host.replaceConfig" => json!({ "ok": true }),
                "session.loadStored" => json!({
                    "sessionId": "stored-1",
                    "displayName": "Saved Thread",
                    "titleSource": "manual",
                    "workspaceRoot": "/workspace",
                    "modifiedAtUnixMs": 1_700_000_000_000u64,
                    "llmHistory": [],
                    "projectedMessages": [
                        { "id": 1, "role": "user", "content": "hi", "pending": false }
                    ],
                    "desktopMessageTimeline": [],
                    "desktopMessageTimelineRevision": 2
                }),
                other => panic!("unexpected RPC method: {other}"),
            };
            let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        }
        seen
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-reuse");
    runtime
        .save_config_to_daemon(&AppConfig::default())
        .unwrap();
    let loaded = runtime.load_stored_session("stored-1").unwrap();
    assert_eq!(loaded.session.session_id, "stored-1");
    assert_eq!(loaded.session.display_name, "Saved Thread");
    assert_eq!(loaded.archive.messages.len(), 1);
    assert_eq!(loaded.archive.messages[0].1, "hi");
    assert_eq!(
        loaded
            .archive
            .desktop_messages
            .as_ref()
            .map(|m| m[0].content.as_str()),
        Some("hi")
    );
    runtime.client.close();

    assert_eq!(
        server.join().unwrap(),
        vec!["host.replaceConfig", "session.loadStored"]
    );
}

#[test]
fn poll_when_idle_issues_zero_rpcs_over_websocket() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let frame = read_client_frame(&mut socket).unwrap();
        frame.opcode
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-idle");
    for _ in 0..10 {
        runtime.poll();
    }
    assert!(!runtime.has_pending_activity());
    runtime.client.close();
    assert_eq!(server.join().unwrap(), SERVER_OPCODE_CLOSE);
}

#[test]
fn call_host_rpc_injects_workspace_root_without_overwriting_explicit_one() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let mut roots = Vec::new();
        for _ in 0..2 {
            let frame = read_client_frame(&mut socket).unwrap();
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            roots.push(req["params"]["workspaceRoot"].as_str().unwrap().to_string());
            let resp =
                json!({ "jsonrpc": "2.0", "id": req["id"], "result": { "ok": true } }).to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        }
        let _ = read_client_frame(&mut socket);
        roots
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-wsroot");
    runtime.call_host_rpc("host.gitStatus", json!({})).unwrap();
    runtime
        .call_host_rpc("host.gitStatus", json!({ "workspaceRoot": "/custom/repo" }))
        .unwrap();
    runtime.client.close();

    assert_eq!(server.join().unwrap(), vec!["/workspace", "/custom/repo"]);
}

#[test]
fn manual_tool_command_pending_and_queued_trust_do_not_trigger_has_pending_activity() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let _ = read_client_frame(&mut socket);
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-activity");
    assert!(!runtime.has_pending_activity());
    assert!(!runtime.has_pending_manual_tool_command());

    runtime.manual_tool_command_pending = true;
    assert!(
        !runtime.has_pending_activity(),
        "manual_tool_command_pending must not starve TUI input via has_pending_activity()"
    );
    assert!(runtime.has_pending_manual_tool_command());

    runtime
        .pending_workspace_trust_requests
        .push_back(PendingWorkspaceCapabilityTrustRequest {
            request_id: "trust-queued".to_string(),
            request: WorkspaceCapabilityTrustRequest {
                workspace_root: "/workspace".to_string(),
                content_hash: "hash".to_string(),
                hash_changed: false,
                hooks: Vec::new(),
                mcp: None,
            },
        });
    assert!(
        !runtime.has_pending_activity(),
        "queued workspace trust requests must not spin has_pending_activity()"
    );

    runtime.client.close();
    server.join().unwrap();
}

#[test]
fn continue_pending_manual_tool_approval_clears_pending_and_emits_result() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();

        let mut methods = Vec::new();
        loop {
            let frame = read_client_frame(&mut socket).unwrap();
            if frame.opcode == SERVER_OPCODE_CLOSE {
                break;
            }
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let method = req["method"].as_str().unwrap_or("").to_string();
            methods.push(method.clone());

            let result = match method.as_str() {
                "session.startManualToolCommand" => json!({
                    "result": {
                        "kind": "requires-approval",
                        "approval": {
                            "requestId": "req-manual-1",
                            "toolName": "bash",
                            "request": { "command": "echo hi" },
                            "prompt": { "kind": "hook", "message": "Run echo hi?" }
                        }
                    },
                    "snapshot": minimal_snapshot_json()
                }),
                "session.continuePendingManualToolApproval" => json!({
                    "result": {
                        "kind": "denied",
                        "request": { "command": "echo hi" },
                        "toolName": "bash",
                        "message": "Manual tool call was denied."
                    },
                    "snapshot": minimal_snapshot_json()
                }),
                other => panic!("unexpected RPC method: {other}"),
            };
            let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        }
        methods
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-manual");

    runtime.execute_manual_tool_command("!echo hi");
    assert!(runtime.has_pending_manual_tool_command());
    assert!(!runtime.has_pending_activity());

    runtime.sync.pending_approval_kind = Some(crate::runtime_sync::PendingApprovalKind::Manual);
    runtime.sync.current_pending_approval = Some(crate::host_protocol::BridgePendingApproval {
        request_id: Some("req-manual-1".to_string()),
        prompt: crate::host_protocol::BridgeToolApprovalPrompt::Hook {
            message: Some("Run echo hi?".to_string()),
            request: None,
        },
        request: json!({ "command": "echo hi" }),
        remember_target: None,
        tool_call_id: None,
        tool_name: "bash".to_string(),
        subagent_session_id: None,
        subagent_title: None,
    });

    runtime.respond_to_pending_tool_approval("n");
    assert!(
        !runtime.has_pending_manual_tool_command(),
        "denying manual tool approval must clear manual_tool_command_pending"
    );
    let events = runtime.drain_events();
    assert!(
        events.iter().any(|event| matches!(
            event,
            RuntimeEvent::PushMessage(msg) if msg.content.contains("Manual tool call was denied.")
        )),
        "expected denied manual tool result message to be emitted"
    );

    runtime.client.close();
    assert_eq!(
        server.join().unwrap(),
        vec![
            "session.startManualToolCommand",
            "session.continuePendingManualToolApproval"
        ]
    );
}

#[test]
fn reconnect_with_client_preserves_failed_state_and_backoff_on_reattach_error() {
    let listener1 = TcpListener::bind("127.0.0.1:0").unwrap();
    let port1 = listener1.local_addr().unwrap().port();
    let server1 = thread::spawn(move || {
        let (mut socket, _) = listener1.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let _ = read_client_frame(&mut socket);
    });

    let client1 = DaemonClient::connect("127.0.0.1", port1, "token").unwrap();
    let mut runtime = test_runtime_over_client(client1, "sess-backoff");
    let attempt_time = Instant::now();
    runtime.daemon_failed = true;
    runtime.last_reconnect_attempt = Some(attempt_time);
    runtime.reconnect_backoff = Duration::from_secs(2);

    let listener2 = TcpListener::bind("127.0.0.1:0").unwrap();
    let port2 = listener2.local_addr().unwrap().port();
    let server2 = thread::spawn(move || {
        let (mut socket, _) = listener2.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let frame = read_client_frame(&mut socket).unwrap();
        let req: Value = serde_json::from_slice(&frame.payload).unwrap();
        assert_eq!(req["method"], "server.setLlmClientVersion");
        // Drop socket mid-reattach to force post-handshake failure.
        drop(socket);
    });

    let client2 = DaemonClient::connect("127.0.0.1", port2, "token").unwrap();
    let err = runtime.reconnect_with_client(client2);
    assert!(err.is_err());
    assert!(runtime.daemon_failed);
    assert_eq!(runtime.session_id.as_deref(), Some("sess-backoff"));
    assert_eq!(runtime.last_reconnect_attempt, Some(attempt_time));
    assert_eq!(runtime.reconnect_backoff, Duration::from_secs(2));

    runtime.client.close();
    server1.join().unwrap();
    server2.join().unwrap();
}

#[test]
fn reconnect_with_client_preserves_unpushed_timeline_instead_of_clobbering_with_resync() {
    let listener1 = TcpListener::bind("127.0.0.1:0").unwrap();
    let port1 = listener1.local_addr().unwrap().port();
    let server1 = thread::spawn(move || {
        let (mut socket, _) = listener1.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        drop(socket);
    });

    let client1 = DaemonClient::connect("127.0.0.1", port1, "token").unwrap();
    let mut runtime = test_runtime_over_client(client1, "sess-unpushed");
    runtime.drives_turns = true;
    runtime.session_has_turn = true;
    runtime.timeline_revision = 4;
    runtime.presentation_sequence = 12;
    runtime.timeline.mark_due();
    assert!(runtime.timeline.is_pending());

    let listener2 = TcpListener::bind("127.0.0.1:0").unwrap();
    let port2 = listener2.local_addr().unwrap().port();
    let server2 = thread::spawn(move || {
        let (mut socket, _) = listener2.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        loop {
            let frame = read_client_frame(&mut socket).unwrap();
            if frame.opcode == SERVER_OPCODE_CLOSE {
                break;
            }
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let method = req["method"].as_str().unwrap_or("");
            let result = match method {
                "server.setLlmClientVersion" => json!({ "ok": true }),
                "session.create" => {
                    json!({ "sessionId": "sess-unpushed", "workspaceRoot": "/workspace" })
                }
                "session.attach" => json!({ "snapshot": minimal_snapshot_json() }),
                other => panic!("unexpected RPC method: {other}"),
            };
            let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        }
    });

    let client2 = DaemonClient::connect("127.0.0.1", port2, "token").unwrap();
    runtime
        .reconnect_with_client(client2)
        .expect("reconnect should succeed");

    assert!(runtime.timeline_push_due());
    assert!(runtime.timeline_push_pending());
    assert!(runtime.drives_turns);
    assert!(runtime.session_has_turn);
    assert_eq!(runtime.timeline_revision, 4);
    assert_eq!(runtime.presentation_sequence, 12);
    assert!(!runtime.desktop_timeline_resync_pending());

    runtime.client.close();
    server1.join().unwrap();
    server2.join().unwrap();
}

#[test]
fn call_daemon_preserves_domain_error_code_and_keeps_connection_healthy() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let frame = read_client_frame(&mut socket).unwrap();
        let req: Value = serde_json::from_slice(&frame.payload).unwrap();
        let resp = json!({
            "jsonrpc": "2.0",
            "id": req["id"],
            "error": {
                "code": -32000,
                "message": "Rewind checkpoint missing",
                "data": {
                    "domainError": {
                        "code": "rewind_checkpoint_missing",
                        "message": "Rewind checkpoint missing"
                    }
                }
            }
        })
        .to_string();
        write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        let _ = read_client_frame(&mut socket);
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-domain-err");
    let err = runtime
        .call_daemon("session.rewind", Some(json!({ "messageId": 7 })))
        .unwrap_err();
    assert_eq!(
        crate::daemon::domain_error_code(&err),
        Some("rewind_checkpoint_missing")
    );
    assert!(!is_transport_failure(&err));
    assert!(!runtime.daemon_failed);
    assert_eq!(err.to_string(), "Rewind checkpoint missing");

    runtime.handle_daemon_error(err);
    assert!(!runtime.daemon_failed);
    let events = runtime.drain_events();
    assert!(events.iter().any(|event| matches!(
        event,
        RuntimeEvent::PushMessage(msg)
            if msg.content == "daemon execution failed: Rewind checkpoint missing"
    )));

    runtime.client.close();
    server.join().unwrap();
}

#[test]
fn call_daemon_transport_error_marks_daemon_failed_and_reports_fatal() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        drop(socket);
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-transport-err");
    let err = runtime.call_daemon("session.poll", None).unwrap_err();
    assert!(is_transport_failure(&err));
    assert_eq!(crate::daemon::domain_error_code(&err), None);
    assert!(runtime.daemon_failed);

    runtime.daemon_failed = false;
    runtime.handle_daemon_error(err);
    assert!(runtime.daemon_failed);
    let events = runtime.drain_events();
    assert!(events.iter().any(|event| matches!(
        event,
        RuntimeEvent::PushMessage(msg) if msg.content.starts_with("daemon connection failed: ")
    )));

    server.join().unwrap();
}

#[test]
fn handle_daemon_error_treats_local_non_transport_errors_as_non_fatal() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let _ = read_client_frame(&mut socket);
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-local-err");
    runtime.handle_daemon_error(anyhow!("unexpected JSON response shape"));
    assert!(!runtime.daemon_failed);
    let events = runtime.drain_events();
    assert!(events.iter().any(|event| matches!(
        event,
        RuntimeEvent::PushMessage(msg)
            if msg.content == "daemon execution failed: unexpected JSON response shape"
    )));

    runtime.client.close();
    server.join().unwrap();
}

#[test]
fn update_config_in_daemon_validates_before_persisting_and_aborts_on_error() {
    use crate::model_registry::{ManualModelEntry, ModelRef, ProviderEntry};

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || -> Vec<String> {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let mut methods = Vec::new();
        loop {
            let frame = read_client_frame(&mut socket).unwrap();
            if frame.opcode == SERVER_OPCODE_CLOSE {
                break;
            }
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let method = req["method"].as_str().unwrap_or("").to_string();
            methods.push(method.clone());
            let resp = match method.as_str() {
                "host.getConfig" => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "schemaVersion": 1,
                        "providers": [{ "id": "acme", "manualModels": [{ "name": "acme-1" }, { "name": "acme-2" }] }],
                        "activeModel": { "providerId": "acme", "name": "acme-1" },
                        "tui": "inline"
                    }
                }),
                "host.validateConfig" => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32000, "message": "invalid active model" }
                }),
                other => panic!("must not persist after validation failure; got {other}"),
            }
            .to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        }
        methods
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-cfg-invalid");
    runtime.config = AppConfig {
        providers: vec![ProviderEntry {
            id: "acme".to_string(),
            manual_models: vec![
                ManualModelEntry {
                    name: "acme-1".to_string(),
                    ..ManualModelEntry::default()
                },
                ManualModelEntry {
                    name: "acme-2".to_string(),
                    ..ManualModelEntry::default()
                },
            ],
            ..ProviderEntry::default()
        }],
        active_model: ModelRef {
            provider_id: "acme".to_string(),
            name: "acme-1".to_string(),
        },
        ..AppConfig::default()
    };

    let err = runtime
        .update_config_in_daemon(|cfg| {
            cfg.active_model.name = "acme-2".to_string();
        })
        .unwrap_err();
    assert_eq!(err.to_string(), "invalid active model");
    assert_eq!(runtime.config.active_model.name, "acme-1");

    runtime.client.close();
    assert_eq!(
        server.join().unwrap(),
        vec!["host.getConfig", "host.validateConfig"]
    );
}

#[test]
fn update_config_in_daemon_reloads_canonical_config_orders_rpcs_and_propagates_reload_failure() {
    use crate::model_registry::{ManualModelEntry, ModelRef, ProviderEntry};

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || -> Vec<String> {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let mut methods = Vec::new();
        let mut get_count = 0usize;
        loop {
            let frame = read_client_frame(&mut socket).unwrap();
            if frame.opcode == SERVER_OPCODE_CLOSE {
                break;
            }
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let method = req["method"].as_str().unwrap_or("").to_string();
            methods.push(method.clone());
            let resp = match method.as_str() {
                "host.validateConfig" => {
                    let models = req["params"]["config"]["providers"][0]["manualModels"]
                        .as_array()
                        .unwrap();
                    assert!(
                        models.iter().any(|m| m["name"] == "acme-3"),
                        "validateConfig must include externally added provider manualModels"
                    );
                    json!({ "jsonrpc": "2.0", "id": id, "result": { "ok": true } })
                }
                "host.replaceConfig" | "session.setWebToolExposure" | "session.replaceConfig" => {
                    json!({ "jsonrpc": "2.0", "id": id, "result": { "ok": true } })
                }
                "host.getConfig" => {
                    get_count += 1;
                    match get_count {
                        // Initial canonical load before first mutation (includes external `acme-3`).
                        1 => json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": {
                                "schemaVersion": 1,
                                "providers": [{ "id": "acme", "manualModels": [{ "name": "acme-1" }, { "name": "acme-3" }] }],
                                "activeModel": { "providerId": "acme", "name": "acme-1" },
                                "tui": "inline"
                            }
                        }),
                        // Post-persist reload for first mutation (`acme-3` now active).
                        2 => json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": {
                                "schemaVersion": 1,
                                "providers": [{ "id": "acme", "manualModels": [{ "name": "acme-1" }, { "name": "acme-3" }] }],
                                "activeModel": { "providerId": "acme", "name": "acme-3" },
                                "tui": "inline"
                            }
                        }),
                        // Initial canonical load before second (non-transport) mutation.
                        3 => json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": {
                                "schemaVersion": 1,
                                "providers": [{ "id": "acme", "manualModels": [{ "name": "acme-1" }, { "name": "acme-3" }] }],
                                "activeModel": { "providerId": "acme", "name": "acme-3" },
                                "tui": "inline"
                            }
                        }),
                        // Post-persist reload failure for second mutation.
                        _ => json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "error": { "code": -32000, "message": "config reload failed" }
                        }),
                    }
                }
                other => panic!("unexpected RPC method: {other}"),
            }
            .to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        }
        methods
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-cfg-order");
    // Local cache is stale and only knows about `acme-1`, while the daemon has `acme-3`.
    runtime.config = AppConfig {
        providers: vec![ProviderEntry {
            id: "acme".to_string(),
            manual_models: vec![ManualModelEntry {
                name: "acme-1".to_string(),
                ..ManualModelEntry::default()
            }],
            ..ProviderEntry::default()
        }],
        active_model: ModelRef {
            provider_id: "acme".to_string(),
            name: "acme-1".to_string(),
        },
        ..AppConfig::default()
    };

    let updated = runtime
        .update_config_in_daemon(|cfg| {
            cfg.active_model.name = "acme-3".to_string();
        })
        .expect("switching to externally added model succeeds");
    assert_eq!(updated.active_model.name, "acme-3");
    assert_eq!(runtime.config.active_model.name, "acme-3");

    let reload_err = runtime
        .update_config_in_daemon(|cfg| {
            cfg.tui = crate::ports::TuiMode::Fullscreen;
        })
        .unwrap_err();
    assert_eq!(reload_err.to_string(), "config reload failed");
    assert_eq!(runtime.config.tui, crate::ports::TuiMode::Inline);

    runtime.client.close();
    assert_eq!(
        server.join().unwrap(),
        vec![
            "host.getConfig",
            "host.validateConfig",
            "host.replaceConfig",
            "host.getConfig",
            "session.setWebToolExposure",
            "session.replaceConfig",
            "host.getConfig",
            "host.replaceConfig",
            "host.getConfig",
        ]
    );
}

#[test]
fn sync_config_from_daemon_applies_daemon_config_without_revalidating() {
    use crate::model_registry::{ManualModelEntry, ModelRef, ProviderEntry};

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || -> Vec<String> {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let mut methods = Vec::new();
        loop {
            let frame = read_client_frame(&mut socket).unwrap();
            if frame.opcode == SERVER_OPCODE_CLOSE {
                break;
            }
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let method = req["method"].as_str().unwrap_or("").to_string();
            methods.push(method.clone());
            let resp = match method.as_str() {
                "host.getConfig" => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "schemaVersion": 1,
                        "providers": [{ "id": "acme", "manualModels": [{ "name": "acme-1" }, { "name": "acme-2" }] }],
                        "activeModel": { "providerId": "acme", "name": "acme-2" },
                        "tui": "inline"
                    }
                }),
                "session.setWebToolExposure" | "session.replaceConfig" => {
                    json!({ "jsonrpc": "2.0", "id": id, "result": { "ok": true } })
                }
                other => panic!("sync_config_from_daemon must not call {other}"),
            }
            .to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        }
        methods
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-cfg-sync");
    runtime.config = AppConfig {
        providers: vec![ProviderEntry {
            id: "acme".to_string(),
            manual_models: vec![ManualModelEntry {
                name: "acme-1".to_string(),
                ..ManualModelEntry::default()
            }],
            ..ProviderEntry::default()
        }],
        active_model: ModelRef {
            provider_id: "acme".to_string(),
            name: "acme-1".to_string(),
        },
        ..AppConfig::default()
    };

    let synced = runtime
        .sync_config_from_daemon()
        .expect("sync_config_from_daemon succeeds");
    assert_eq!(synced.active_model.name, "acme-2");
    assert_eq!(runtime.config.active_model.name, "acme-2");

    runtime.client.close();
    assert_eq!(
        server.join().unwrap(),
        vec![
            "host.getConfig",
            "session.setWebToolExposure",
            "session.replaceConfig",
        ]
    );
}

#[test]
fn classify_reconnect_error_preserves_domain_failure_and_wraps_transport_errors() {
    let listener1 = TcpListener::bind("127.0.0.1:0").unwrap();
    let port1 = listener1.local_addr().unwrap().port();
    let server1 = thread::spawn(move || {
        let (mut socket, _) = listener1.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let _ = read_client_frame(&mut socket);
    });
    let client1 = DaemonClient::connect("127.0.0.1", port1, "token").unwrap();
    let mut runtime = test_runtime_over_client(client1, "sess-reattach-domain");
    runtime.daemon_failed = true;

    let listener2 = TcpListener::bind("127.0.0.1:0").unwrap();
    let port2 = listener2.local_addr().unwrap().port();
    let server2 = thread::spawn(move || {
        let (mut socket, _) = listener2.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        loop {
            let frame = read_client_frame(&mut socket).unwrap();
            if frame.opcode == SERVER_OPCODE_CLOSE {
                break;
            }
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let resp = match req["method"].as_str().unwrap_or("") {
                "server.setLlmClientVersion" => {
                    json!({ "jsonrpc": "2.0", "id": id, "result": { "ok": true } })
                }
                "session.create" => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": {
                        "code": -32000,
                        "message": "workspace rejected",
                        "data": { "domainError": { "code": "workspace_not_trusted" } }
                    }
                }),
                other => panic!("unexpected RPC during reconnect: {other}"),
            }
            .to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        }
    });

    let client2 = DaemonClient::connect("127.0.0.1", port2, "token").unwrap();
    let reattach_err = runtime
        .reconnect_with_client(client2)
        .expect_err("domain error from session.create fails reattach");
    assert!(runtime.daemon_failed);

    let classified_domain = DaemonRuntime::classify_reconnect_error(reattach_err);
    assert_eq!(
        crate::daemon::domain_error_code(&classified_domain),
        Some("workspace_not_trusted")
    );
    assert!(!is_transport_failure(&classified_domain));

    let classified_transport =
        DaemonRuntime::classify_reconnect_error(anyhow::anyhow!("connection refused"));
    assert!(is_transport_failure(&classified_transport));
    assert_eq!(
        crate::daemon::domain_error_code(&classified_transport),
        None
    );

    runtime.client.close();
    server1.join().unwrap();
    server2.join().unwrap();
}

#[test]
fn sync_config_from_daemon_retries_session_replace_config_after_previous_failure() {
    use crate::model_registry::{ManualModelEntry, ModelRef, ProviderEntry};

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || -> Vec<String> {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let mut methods = Vec::new();
        let mut replace_attempts = 0usize;
        loop {
            let frame = read_client_frame(&mut socket).unwrap();
            if frame.opcode == SERVER_OPCODE_CLOSE {
                break;
            }
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let method = req["method"].as_str().unwrap_or("").to_string();
            methods.push(method.clone());
            let resp = match method.as_str() {
                "host.getConfig" => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "schemaVersion": 1,
                        "providers": [{ "id": "acme", "manualModels": [{ "name": "acme-1" }, { "name": "acme-2" }] }],
                        "activeModel": { "providerId": "acme", "name": "acme-2" },
                        "tui": "inline"
                    }
                }),
                "session.setWebToolExposure" => {
                    json!({ "jsonrpc": "2.0", "id": id, "result": { "ok": true } })
                }
                "session.replaceConfig" => {
                    replace_attempts += 1;
                    if replace_attempts == 1 {
                        json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "error": { "code": -32000, "message": "temporary transport refresh error" }
                        })
                    } else {
                        json!({ "jsonrpc": "2.0", "id": id, "result": { "ok": true } })
                    }
                }
                other => panic!("unexpected method {other}"),
            }
            .to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        }
        methods
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-cfg-retry");
    runtime.config = AppConfig {
        providers: vec![ProviderEntry {
            id: "acme".to_string(),
            manual_models: vec![ManualModelEntry {
                name: "acme-1".to_string(),
                ..ManualModelEntry::default()
            }],
            ..ProviderEntry::default()
        }],
        active_model: ModelRef {
            provider_id: "acme".to_string(),
            name: "acme-1".to_string(),
        },
        ..AppConfig::default()
    };

    runtime
        .sync_config_from_daemon()
        .expect("first sync returns refreshed config");
    assert_eq!(runtime.config.active_model.name, "acme-2");
    assert!(runtime.session_transport_sync_pending);

    runtime
        .sync_config_from_daemon()
        .expect("second sync retries session.replaceConfig");
    assert!(!runtime.session_transport_sync_pending);

    runtime
        .sync_config_from_daemon()
        .expect("third sync skips session.replaceConfig");

    runtime.client.close();
    assert_eq!(
        server.join().unwrap(),
        vec![
            "host.getConfig",
            "session.setWebToolExposure",
            "session.replaceConfig",
            "host.getConfig",
            "session.setWebToolExposure",
            "session.replaceConfig",
            "host.getConfig",
            "session.setWebToolExposure",
        ]
    );
}

#[test]
fn provider_changed_notification_emits_providers_changed_runtime_event() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();

        let note = json!({
            "jsonrpc": "2.0",
            "method": "provider.changed",
            "params": {
                "reason": "catalog",
                "instanceId": "acme"
            }
        })
        .to_string();
        write_server_frame(&mut socket, SERVER_OPCODE_TEXT, note.as_bytes(), true).unwrap();
        let _ = read_client_frame(&mut socket);
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-provider-changed");
    let mut received = None;
    for _ in 0..40 {
        for event in runtime.drain_events() {
            if let RuntimeEvent::ProvidersChanged {
                reason,
                instance_id,
            } = event
            {
                received = Some((reason, instance_id));
            }
        }
        if received.is_some() {
            break;
        }
        thread::sleep(Duration::from_millis(5));
    }

    assert_eq!(
        received,
        Some(("catalog".to_string(), Some("acme".to_string())))
    );
    runtime.client.close();
    server.join().unwrap();
}

#[test]
fn poll_background_reconnect_is_non_blocking_and_recovers_when_ready() {
    let listener1 = TcpListener::bind("127.0.0.1:0").unwrap();
    let port1 = listener1.local_addr().unwrap().port();
    let server1 = thread::spawn(move || {
        let (mut socket, _) = listener1.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        drop(socket);
    });
    let client1 = DaemonClient::connect("127.0.0.1", port1, "token").unwrap();
    let mut runtime = test_runtime_over_client(client1, "sess-bg-reconnect");
    runtime.daemon_failed = true;
    server1.join().unwrap();

    // An empty channel represents a reconnect attempt that is still in flight.
    let (tx, rx) = std::sync::mpsc::channel();
    runtime.pending_reconnect = Some(rx);
    assert!(runtime.is_reconnecting());
    let started = std::time::Instant::now();
    assert!(!runtime.poll());
    assert!(started.elapsed() < Duration::from_millis(200));
    assert!(runtime.pending_reconnect.is_some());

    let initial_backoff = runtime.reconnect_backoff;
    tx.send(Err(anyhow::anyhow!("connection refused"))).unwrap();
    assert!(!runtime.poll());
    assert!(runtime.daemon_failed);
    assert!(runtime.pending_reconnect.is_none());
    assert_eq!(
        runtime.reconnect_backoff,
        DaemonRuntime::next_reconnect_backoff(initial_backoff)
    );

    let listener2 = TcpListener::bind("127.0.0.1:0").unwrap();
    let port2 = listener2.local_addr().unwrap().port();
    let server2 = thread::spawn(move || {
        let (mut socket, _) = listener2.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        loop {
            let frame = read_client_frame(&mut socket).unwrap();
            if frame.opcode == SERVER_OPCODE_CLOSE {
                break;
            }
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let method = req["method"].as_str().unwrap_or("");
            let result = match method {
                "server.setLlmClientVersion" => json!({ "ok": true }),
                "session.create" => {
                    json!({ "sessionId": "sess-bg-reconnect", "workspaceRoot": "/workspace" })
                }
                "session.attach" => json!({ "snapshot": minimal_snapshot_json() }),
                other => panic!("unexpected RPC method: {other}"),
            };
            let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        }
    });

    let (tx2, rx2) = std::sync::mpsc::channel();
    runtime.pending_reconnect = Some(rx2);
    let client2 = DaemonClient::connect("127.0.0.1", port2, "token").unwrap();
    tx2.send(Ok(client2)).unwrap();

    assert!(runtime.poll());
    assert!(!runtime.daemon_failed);
    assert!(!runtime.is_reconnecting());
    assert!(runtime.pending_reconnect.is_none());
    assert_eq!(runtime.reconnect_backoff, INITIAL_RECONNECT_BACKOFF);

    runtime.client.close();
    server2.join().unwrap();
}

#[test]
fn session_workspace_changed_updates_runtime_paths_and_queues_tui_change() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let notif = json!({
            "jsonrpc": "2.0",
            "method": "session.workspaceChanged",
            "params": {
                "sessionId": "sess-ws-move",
                "sessionKind": "default",
                "previousWorkspaceRoot": "/workspace",
                "workspaceRoot": "/workspace-next",
                "workspaceBinding": "project",
                "workLocation": "local",
                "gitBranch": "main",
                "updatedAtUnixMs": 1234567890
            }
        })
        .to_string();
        write_server_frame(&mut socket, SERVER_OPCODE_TEXT, notif.as_bytes(), true).unwrap();
        let _ = read_client_frame(&mut socket);
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-ws-move");

    let deadline = Instant::now() + Duration::from_secs(2);
    let mut received = None;
    while Instant::now() < deadline {
        let _ = runtime.poll();
        if let Some(change) = runtime.take_pending_workspace_change() {
            received = Some(change);
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }

    let change = received.expect("expected pending workspace change from daemon notification");
    assert_eq!(change.workspace_root, "/workspace-next");
    assert_eq!(change.workspace_binding, "project");
    assert_eq!(change.git_branch.as_deref(), Some("main"));
    assert_eq!(
        runtime.session_workspace_root(),
        Path::new("/workspace-next")
    );
    // Launch workspace root stays unchanged so `/new` still starts in launch cwd.
    assert_eq!(runtime.workspace_root, PathBuf::from("/workspace"));

    runtime.client.close();
    server.join().unwrap();
}

#[test]
fn host_rpcs_use_session_workspace_root_and_new_session_uses_launch_workspace_root() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || -> Vec<(String, Value)> {
        let (mut socket, _) = listener.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();

        let notif = json!({
            "jsonrpc": "2.0",
            "method": "session.workspaceChanged",
            "params": {
                "sessionId": "sess-1",
                "sessionKind": "default",
                "previousWorkspaceRoot": "/workspace",
                "workspaceRoot": "/moved-none-home",
                "workspaceBinding": "none",
                "workLocation": "local",
                "updatedAtUnixMs": 1
            }
        })
        .to_string();
        write_server_frame(&mut socket, SERVER_OPCODE_TEXT, notif.as_bytes(), true).unwrap();

        let mut recorded = Vec::new();
        loop {
            let frame = read_client_frame(&mut socket).unwrap();
            if frame.opcode == SERVER_OPCODE_CLOSE {
                break;
            }
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let method = req["method"].as_str().unwrap_or("").to_string();
            let params = req["params"].clone();
            recorded.push((method.clone(), params));

            let result = match method.as_str() {
                "host.loadCliMetadata" => json!({
                    "ruleEntries": [],
                    "skillEntries": [],
                    "extensionSkillEntries": [],
                }),
                "session.create" => json!({
                    "sessionId": "sess-2",
                    "workspaceRoot": "/workspace",
                    "attachmentCount": 0
                }),
                "session.attach" => json!({ "snapshot": minimal_snapshot_json() }),
                "session.detach" => json!({ "ok": true }),
                "session.discardDraft" => json!({ "discarded": true }),
                other => panic!("unexpected RPC: {other}"),
            };
            let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        }
        recorded
    });

    let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
    let mut runtime = test_runtime_over_client(client, "sess-1");

    let deadline = Instant::now() + Duration::from_secs(2);
    while Instant::now() < deadline {
        let _ = runtime.poll();
        if runtime.take_pending_workspace_change().is_some() {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(
        runtime.session_workspace_root(),
        Path::new("/moved-none-home")
    );
    assert_eq!(
        runtime.session_workspace_binding(),
        crate::ports::WorkspaceBinding::None
    );

    let _ = runtime.load_cli_host_metadata().unwrap();
    runtime.start_new_session().unwrap();
    assert_eq!(runtime.session_workspace_root(), Path::new("/workspace"));
    assert_eq!(
        runtime.session_workspace_binding(),
        crate::ports::WorkspaceBinding::Project
    );

    runtime.client.close();
    let calls = server.join().unwrap();
    let metadata_call = calls
        .iter()
        .find(|(method, _)| method == "host.loadCliMetadata")
        .expect("expected host.loadCliMetadata call");
    assert_eq!(metadata_call.1["workspaceRoot"], "/moved-none-home");
    assert_eq!(metadata_call.1["workspaceBinding"], "none");

    let create_call = calls
        .iter()
        .find(|(method, _)| method == "session.create")
        .expect("expected session.create call for /new");
    assert_eq!(create_call.1["workspaceRoot"], "/workspace");
}

#[test]
fn reconnect_emits_pending_workspace_change_when_session_drifted_while_disconnected() {
    let listener1 = TcpListener::bind("127.0.0.1:0").unwrap();
    let port1 = listener1.local_addr().unwrap().port();
    let server1 = thread::spawn(move || {
        let (mut socket, _) = listener1.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        let _ = read_client_frame(&mut socket);
    });

    let listener2 = TcpListener::bind("127.0.0.1:0").unwrap();
    let port2 = listener2.local_addr().unwrap().port();
    let server2 = thread::spawn(move || {
        let (mut socket, _) = listener2.accept().unwrap();
        accept_ws_handshake(&mut socket).unwrap();
        loop {
            let frame = read_client_frame(&mut socket).unwrap();
            if frame.opcode == SERVER_OPCODE_CLOSE {
                break;
            }
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let result = match req["method"].as_str().unwrap_or("") {
                "server.setLlmClientVersion" => json!({ "ok": true }),
                "session.create" => json!({
                    "sessionId": "sess-drift",
                    "workspaceRoot": "/workspace-moved-offline",
                    "attachmentCount": 1
                }),
                "session.attach" => json!({ "snapshot": minimal_snapshot_json() }),
                other => panic!("unexpected RPC on reconnect: {other}"),
            };
            let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
            write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
        }
    });

    let client1 = DaemonClient::connect("127.0.0.1", port1, "token").unwrap();
    let mut runtime = test_runtime_over_client(client1, "sess-drift");
    runtime.daemon_failed = true;

    let client2 = DaemonClient::connect("127.0.0.1", port2, "token").unwrap();
    runtime.reconnect_with_client(client2).unwrap();

    assert_eq!(
        runtime.session_workspace_root(),
        Path::new("/workspace-moved-offline")
    );
    let change = runtime
        .take_pending_workspace_change()
        .expect("expected PendingWorkspaceChange when workspace drifted while disconnected");
    assert_eq!(change.workspace_root, "/workspace-moved-offline");
    assert_eq!(change.workspace_binding, "project");

    runtime.client.close();
    server1.join().unwrap();
    server2.join().unwrap();
}
