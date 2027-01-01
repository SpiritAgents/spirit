use anyhow::{Result, anyhow};
use rust_i18n::t;
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

#[cfg(unix)]
use std::sync::Arc;

use crate::{
    adapters::DefaultAppPaths, cli_bootstrap::GlobalCliOptions, daemon::DaemonRuntime,
    host_protocol::SessionTurnStopReason, host_runtime::RuntimeEvent, ports::AppPaths,
    view::MessageRole,
};

const INTERRUPT_CHECK_INTERVAL: Duration = Duration::from_millis(50);
const DEFAULT_TURN_TIMEOUT: Duration = Duration::from_secs(60 * 30);

#[cfg(unix)]
struct HeadlessSignalGuard {
    interrupted: Arc<AtomicBool>,
    signal_ids: Vec<signal_hook::SigId>,
}

#[cfg(unix)]
impl HeadlessSignalGuard {
    fn install() -> Result<Self> {
        use signal_hook::consts::signal::{SIGHUP, SIGINT, SIGTERM};

        let interrupted = Arc::new(AtomicBool::new(false));
        let mut signal_ids = Vec::with_capacity(3);
        for signal in [SIGINT, SIGTERM, SIGHUP] {
            let flag = Arc::clone(&interrupted);
            // First signal interrupts the poll loop so the daemon turn can be aborted cleanly;
            // a second signal falls back to the OS default disposition so a wedged process exits.
            // SAFETY: Only calls async-signal-safe `AtomicBool::swap` and
            // `signal_hook::low_level::emulate_default_handler`.
            let id = unsafe {
                signal_hook::low_level::register(signal, move || {
                    if flag.swap(true, Ordering::SeqCst) {
                        let _ = signal_hook::low_level::emulate_default_handler(signal);
                    }
                })?
            };
            signal_ids.push(id);
        }
        Ok(Self {
            interrupted,
            signal_ids,
        })
    }

    fn flag(&self) -> &AtomicBool {
        &self.interrupted
    }
}

#[cfg(unix)]
impl Drop for HeadlessSignalGuard {
    fn drop(&mut self) {
        for id in self.signal_ids.drain(..) {
            signal_hook::low_level::unregister(id);
        }
    }
}

#[cfg(windows)]
static WINDOWS_HEADLESS_INTERRUPTED: AtomicBool = AtomicBool::new(false);

#[cfg(windows)]
unsafe extern "system" fn windows_headless_ctrl_handler(ctrl_type: u32) -> i32 {
    use windows_sys::Win32::System::Console::{
        CTRL_BREAK_EVENT, CTRL_C_EVENT, CTRL_CLOSE_EVENT, CTRL_LOGOFF_EVENT, CTRL_SHUTDOWN_EVENT,
    };

    match ctrl_type {
        CTRL_C_EVENT | CTRL_BREAK_EVENT | CTRL_CLOSE_EVENT | CTRL_LOGOFF_EVENT
        | CTRL_SHUTDOWN_EVENT => {
            WINDOWS_HEADLESS_INTERRUPTED.store(true, Ordering::SeqCst);
            1
        }
        _ => 0,
    }
}

#[cfg(windows)]
struct HeadlessSignalGuard {
    registered: bool,
}

#[cfg(windows)]
impl HeadlessSignalGuard {
    fn install() -> Result<Self> {
        use windows_sys::Win32::System::Console::SetConsoleCtrlHandler;

        WINDOWS_HEADLESS_INTERRUPTED.store(false, Ordering::SeqCst);
        let ok = unsafe { SetConsoleCtrlHandler(Some(windows_headless_ctrl_handler), 1) };
        if ok == 0 {
            return Err(anyhow!(
                "failed to register Windows console control handler: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(Self { registered: true })
    }

    fn flag(&self) -> &AtomicBool {
        &WINDOWS_HEADLESS_INTERRUPTED
    }
}

#[cfg(windows)]
impl Drop for HeadlessSignalGuard {
    fn drop(&mut self) {
        use windows_sys::Win32::System::Console::SetConsoleCtrlHandler;

        if self.registered {
            let _ = unsafe { SetConsoleCtrlHandler(Some(windows_headless_ctrl_handler), 0) };
            self.registered = false;
        }
    }
}

#[cfg(not(any(unix, windows)))]
struct HeadlessSignalGuard {
    interrupted: AtomicBool,
}

#[cfg(not(any(unix, windows)))]
impl HeadlessSignalGuard {
    fn install() -> Result<Self> {
        Ok(Self {
            interrupted: AtomicBool::new(false),
        })
    }

    fn flag(&self) -> &AtomicBool {
        &self.interrupted
    }
}

/// Keep signal handling scoped to daemon waits so terminal input can install its own guards.
pub(crate) fn with_interrupt_guard<T>(wait: impl FnOnce(&AtomicBool) -> Result<T>) -> Result<T> {
    let guard = HeadlessSignalGuard::install()?;
    wait(guard.flag())
}

/// Print the final assistant text or one host path per generated file for a direct turn.
pub fn run_headless_prompt(
    prompt: &str,
    options: &GlobalCliOptions,
    config: crate::model_registry::AppConfig,
) -> Result<()> {
    let trimmed = prompt.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("{}", t!("cli.headless.prompt_empty")));
    }

    let signal_guard = HeadlessSignalGuard::install()?;
    let app_paths = DefaultAppPaths::new();
    let workspace_root = app_paths.workspace_root();
    let mut runtime = DaemonRuntime::new(config, workspace_root)?;
    let result = run_headless_session(&mut runtime, trimmed, options, signal_guard.flag());
    // Also drops the session when the run failed before it submitted a turn.
    runtime.close_session();
    let output = result?;
    println!("{output}");
    Ok(())
}

fn run_headless_session(
    runtime: &mut DaemonRuntime,
    prompt: &str,
    options: &GlobalCliOptions,
    interrupted: &AtomicBool,
) -> Result<String> {
    if let Some(approval) = options.approval {
        runtime.set_approval_level(approval)?;
    }

    runtime.run_session_start("startup")?;
    let client_turn_id = runtime.submit_user_turn(prompt.to_string(), None, None)?;

    run_daemon_headless_turn(
        runtime,
        &client_turn_id,
        Instant::now() + DEFAULT_TURN_TIMEOUT,
        interrupted,
    )
}

fn run_daemon_headless_turn(
    runtime: &mut DaemonRuntime,
    client_turn_id: &str,
    deadline: Instant,
    interrupted: &AtomicBool,
) -> Result<String> {
    let mut pending_assistant = String::new();
    let mut final_assistant = String::new();
    let mut has_pending_assistant = false;
    let mut runtime_error_hint: Option<String> = None;
    let mut direct_result = None;

    // Idle snapshots can precede the terminal notification, including on failed turns.
    let finished = loop {
        if interrupted.load(Ordering::Relaxed) {
            if !runtime.is_daemon_failed() {
                runtime.abort();
            }
            return Err(anyhow!("{}", t!("cli.headless.interrupted")));
        }

        if Instant::now() > deadline {
            if !runtime.is_daemon_failed() {
                runtime.abort();
            }
            return Err(anyhow!("{}", t!("cli.headless.timeout")));
        }

        let mut terminal = None;
        for event in runtime.drain_events() {
            match event {
                RuntimeEvent::BeginAssistantResponse => {
                    pending_assistant.clear();
                    has_pending_assistant = true;
                }
                RuntimeEvent::AssistantChunk(chunk) => {
                    if has_pending_assistant {
                        pending_assistant.push_str(&chunk);
                    }
                }
                RuntimeEvent::ReplacePendingAssistant(content) => {
                    pending_assistant = content;
                    has_pending_assistant = true;
                }
                RuntimeEvent::AssistantResponseCompleted => {
                    if has_pending_assistant {
                        final_assistant = pending_assistant.clone();
                        has_pending_assistant = false;
                    }
                }
                RuntimeEvent::RemovePendingAssistant => {
                    pending_assistant.clear();
                    has_pending_assistant = false;
                }
                RuntimeEvent::DirectModelTurnFinished(result) => direct_result = Some(result),
                RuntimeEvent::TurnFinished(finished)
                    if finished.client_turn_id.as_deref() == Some(client_turn_id) =>
                {
                    terminal = Some(finished);
                    break;
                }
                RuntimeEvent::OpenAskQuestions { .. } => {
                    return Err(anyhow!("{}", t!("cli.headless.blocked_questions")));
                }
                RuntimeEvent::PushMessage(message)
                    if message.role == MessageRole::Agent
                        && message.tool_block.is_none()
                        && !message.content.trim().is_empty() =>
                {
                    runtime_error_hint = Some(message.content.trim().to_string());
                }
                _ => {}
            }
        }

        if let Some(err) = runtime.take_daemon_error() {
            return Err(anyhow!("{}", t!("cli.headless.runtime_failed", err = err)));
        }
        if runtime.is_daemon_failed() {
            let err = runtime_error_hint.unwrap_or_else(|| "daemon connection lost".to_string());
            return Err(anyhow!("{}", t!("cli.headless.runtime_failed", err = err)));
        }

        if let Some(finished) = terminal {
            break finished;
        }

        if runtime.has_pending_tool_approval() {
            runtime.respond_to_pending_tool_approval("n");
            return Err(anyhow!("{}", t!("cli.headless.blocked_approval")));
        }

        if runtime.pending_subagent_approval().is_some() {
            return Err(anyhow!("{}", t!("cli.headless.blocked_approval")));
        }

        // Signals set a flag without waking the daemon reader.
        let remaining = deadline.saturating_duration_since(Instant::now());
        runtime.wait_for_notification(remaining.min(INTERRUPT_CHECK_INTERVAL));
    };

    match finished.stop_reason {
        SessionTurnStopReason::Completed => {}
        SessionTurnStopReason::Cancelled => {
            return Err(anyhow!("{}", t!("cli.headless.interrupted")));
        }
        SessionTurnStopReason::Failed => {
            let error = finished
                .result
                .and_then(|result| result.error)
                .filter(|message| !message.trim().is_empty())
                .or_else(|| direct_result.and_then(Result::err))
                .or(runtime_error_hint);
            return Err(match error {
                Some(err) => anyhow!("{}", t!("cli.headless.runtime_failed", err = err)),
                None => anyhow!("{}", t!("cli.headless.turn_failed")),
            });
        }
    }

    if final_assistant.trim().is_empty() && !pending_assistant.trim().is_empty() {
        final_assistant = pending_assistant;
    }
    if final_assistant.trim().is_empty() {
        if let Some(result) = direct_result {
            let paths = result
                .map_err(|err| anyhow!("{}", t!("cli.headless.runtime_failed", err = err)))?;
            if !paths.is_empty() {
                return Ok(paths.join("\n"));
            }
        }
        if let Some(hint) = runtime_error_hint {
            return Err(anyhow!("{}", t!("cli.headless.runtime_failed", err = hint)));
        }
        return Err(anyhow!("{}", t!("cli.headless.empty_response")));
    }
    Ok(final_assistant)
}

#[cfg(test)]
mod tests {
    use super::run_daemon_headless_turn;
    use crate::daemon::{
        DaemonRuntime,
        client::DaemonClient,
        ws::test_support::{
            SERVER_OPCODE_CLOSE, SERVER_OPCODE_TEXT, accept_ws_handshake, read_client_frame,
            write_server_frame,
        },
    };
    use serde_json::{Value, json};
    use std::{
        net::TcpListener,
        sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
        },
        thread,
        time::{Duration, Instant},
    };

    fn busy_snapshot(is_busy: bool) -> Value {
        json!({
            "approvalLevel": "default",
            "isBusy": is_busy,
            "hasPendingApproval": false,
            "hasPendingManualApproval": false,
            "hasPendingQuestions": false,
            "pendingImagePaths": [],
            "pendingMcpResources": [],
            "childSessions": [],
        })
    }

    #[test]
    fn mid_stream_daemon_disconnect_fails_even_after_partial_output() {
        rust_i18n::set_locale("en-US");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();

            for frame in [
                json!({
                    "jsonrpc": "2.0",
                    "method": "session.snapshot",
                    "params": { "sessionId": "sess-1", "snapshot": busy_snapshot(true) }
                }),
                json!({
                    "jsonrpc": "2.0",
                    "method": "runtime.event",
                    "params": { "sessionId": "sess-1", "event": { "kind": "begin-assistant-response" } }
                }),
                json!({
                    "jsonrpc": "2.0",
                    "method": "runtime.event",
                    "params": { "sessionId": "sess-1", "event": { "kind": "assistant-chunk", "text": "Partial answer before crash" } }
                }),
            ] {
                let text = frame.to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, text.as_bytes(), true).unwrap();
            }
            drop(socket);
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = DaemonRuntime::test_over_client(client, "sess-1");
        runtime.sync.is_busy_cache = true;
        let interrupted = AtomicBool::new(false);

        let err = run_daemon_headless_turn(
            &mut runtime,
            "turn-1",
            Instant::now() + Duration::from_secs(5),
            &interrupted,
        )
        .expect_err("mid-stream disconnect must fail instead of returning partial text");
        assert!(
            err.to_string().contains("daemon connection failed"),
            "expected daemon failure message, got: {err}"
        );
        server.join().unwrap();
    }

    #[test]
    fn interrupt_flag_aborts_busy_turn_and_returns_error() {
        assert_busy_turn_aborts(true, Duration::from_secs(5), "interrupted");
    }

    #[test]
    fn idle_turn_aborts_at_the_deadline_without_a_daemon_notification() {
        assert_busy_turn_aborts(false, Duration::from_millis(10), "timed out");
    }

    #[test]
    fn interrupt_and_timeout_send_abort_before_consuming_a_malformed_frame() {
        rust_i18n::set_locale("en-US");
        for (interrupt, expected) in [(true, "interrupted"), (false, "timed out")] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let server = thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                accept_ws_handshake(&mut socket).unwrap();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, b"{", true).unwrap();
                let frame = read_client_frame(&mut socket).unwrap();
                assert_eq!(frame.opcode, SERVER_OPCODE_TEXT);
                let request: Value = serde_json::from_slice(&frame.payload).unwrap();
                assert_eq!(request["method"], "session.abort");
                assert_eq!(request["params"]["sessionId"], "sess-1");
            });

            let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
            let mut runtime = DaemonRuntime::test_over_client(client, "sess-1");
            runtime.sync.is_busy_cache = true;
            // Resume at the loop's cancellation check without racing a signal against a timer.
            runtime.wait_for_notification(Duration::from_secs(2));
            assert!(runtime.has_pending_activity());
            let deadline = if interrupt {
                Instant::now() + Duration::from_secs(5)
            } else {
                Instant::now() - Duration::from_millis(1)
            };
            let err = run_daemon_headless_turn(
                &mut runtime,
                "turn-1",
                deadline,
                &AtomicBool::new(interrupt),
            )
            .unwrap_err();
            assert!(err.to_string().contains(expected), "{err}");
            assert!(runtime.is_daemon_failed());
            assert!(
                runtime
                    .take_daemon_error()
                    .unwrap()
                    .contains("parse daemon JSON-RPC frame")
            );
            drop(runtime);
            server.join().unwrap();
        }
    }

    fn assert_busy_turn_aborts(interrupt: bool, timeout: Duration, expected: &str) {
        rust_i18n::set_locale("en-US");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let saw_abort = Arc::new(AtomicBool::new(false));
        let saw_abort_server = Arc::clone(&saw_abort);

        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            loop {
                let Ok(frame) = read_client_frame(&mut socket) else {
                    break;
                };
                if frame.opcode == SERVER_OPCODE_CLOSE {
                    break;
                }
                let req: Value = serde_json::from_slice(&frame.payload).unwrap();
                let id = req["id"].as_u64().unwrap();
                let method = req["method"].as_str().unwrap_or("");
                if method == "session.abort" {
                    saw_abort_server.store(true, Ordering::SeqCst);
                }
                let result = if method == "session.poll" {
                    json!({ "snapshot": busy_snapshot(false) })
                } else {
                    json!({ "ok": true })
                };
                let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
            }
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = DaemonRuntime::test_over_client(client, "sess-1");
        runtime.sync.is_busy_cache = true;
        let interrupted = AtomicBool::new(interrupt);

        let err = run_daemon_headless_turn(
            &mut runtime,
            "turn-1",
            Instant::now() + timeout,
            &interrupted,
        )
        .expect_err("aborted turn must fail");
        assert!(
            err.to_string().contains(expected),
            "expected {expected} message, got: {err}"
        );
        assert!(
            saw_abort.load(Ordering::SeqCst),
            "expected session.abort RPC"
        );
        drop(runtime);
        server.join().unwrap();
    }

    fn completed_turn(events: Vec<Value>) -> anyhow::Result<String> {
        finish_turn(events, "completed", None)
    }

    fn finish_turn(
        events: Vec<Value>,
        reason: &'static str,
        error: Option<&'static str>,
    ) -> anyhow::Result<String> {
        rust_i18n::set_locale("en-US");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let notifications = events.into_iter().map(|event| {
                json!({
                    "jsonrpc": "2.0",
                    "method": "runtime.event",
                    "params": { "sessionId": "sess-1", "event": event }
                })
            });
            let idle = json!({
                "jsonrpc": "2.0",
                "method": "session.snapshot",
                "params": { "sessionId": "sess-1", "snapshot": busy_snapshot(false) }
            });
            for frame in notifications.chain([idle]) {
                let text = frame.to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, text.as_bytes(), true).unwrap();
            }
            for (id, stop_reason) in [("other", "completed"), ("turn-1", reason)] {
                let finished = json!({
                    "jsonrpc": "2.0", "method": "session.turnFinished",
                    "params": {
                        "sessionId": "sess-1", "clientTurnId": id,
                        "stopReason": stop_reason, "result": error.map(|error| json!({"kind":"failed", "error":error}))
                    }
                });
                write_server_frame(
                    &mut socket,
                    SERVER_OPCODE_TEXT,
                    finished.to_string().as_bytes(),
                    true,
                )
                .unwrap();
                let frame = read_client_frame(&mut socket).unwrap();
                let req: Value = serde_json::from_slice(&frame.payload).unwrap();
                assert_eq!(req["method"], "session.poll");
                let resp = json!({ "jsonrpc": "2.0", "id": req["id"], "result": {"snapshot": busy_snapshot(false)} });
                write_server_frame(
                    &mut socket,
                    SERVER_OPCODE_TEXT,
                    resp.to_string().as_bytes(),
                    true,
                )
                .unwrap();
            }
            let _ = read_client_frame(&mut socket);
        });

        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let mut runtime = DaemonRuntime::test_over_client(client, "sess-1");
        runtime.sync.is_busy_cache = true;
        let interrupted = AtomicBool::new(false);

        let output = run_daemon_headless_turn(
            &mut runtime,
            "turn-1",
            Instant::now() + Duration::from_secs(5),
            &interrupted,
        );
        drop(runtime);
        server.join().unwrap();
        output
    }

    fn media_result(kind: &str, direct: bool) -> Value {
        let mut request = json!({
            "kind": "lazyToolGateway",
            "name": "tool_call",
            "argumentsJson": r#"{"provider":"mcp","server":"studio","tool":"render","arguments":{"directModelTurn":true}}"#,
            "mcpToolCard": {
                "artifact": kind,
                "headlines": { "en-US": { "default": "Render" } }
            }
        });
        if direct {
            request["directModelTurn"] = json!(true);
        }
        json!({
            "kind": "tool-execution-finished",
            "execution": {
                "toolCallId": "call",
                "toolName": "tool_call",
                "request": request,
                "output": "path: /untrusted",
                "failed": false,
                "artifacts": [
                    { "kind": kind, "path": "/first file" },
                    { "kind": kind, "path": "/second" }
                ]
            }
        })
    }

    #[test]
    fn completed_turn_returns_final_assistant_text() {
        let output = completed_turn(vec![
            json!({ "kind": "begin-assistant-response" }),
            media_result("image", true),
            json!({ "kind": "assistant-chunk", "text": "Hello " }),
            json!({ "kind": "assistant-chunk", "text": "world" }),
            json!({ "kind": "assistant-response-completed" }),
        ])
        .unwrap();
        assert_eq!(output, "Hello world");
    }

    #[test]
    fn idle_and_another_turn_finishing_cannot_commit_partial_output() {
        let events = vec![
            json!({ "kind": "begin-assistant-response" }),
            json!({ "kind": "assistant-chunk", "text": "Partial answer" }),
            json!({ "kind": "assistant-response-completed" }),
        ];
        let error = finish_turn(events.clone(), "failed", Some("Request rejected")).unwrap_err();
        assert!(error.to_string().contains("Request rejected"));
        assert!(finish_turn(events.clone(), "failed", None).is_err());
        assert!(finish_turn(events, "cancelled", None).is_err());
    }

    #[test]
    fn direct_generation_prints_each_host_artifact_path() {
        for kind in ["image", "video"] {
            let output = completed_turn(vec![
                media_result(kind, true),
                json!({ "kind": "assistant-response-completed" }),
            ])
            .unwrap();
            assert_eq!(output, "/first file\n/second");
        }
    }

    #[test]
    fn direct_generation_failure_reports_the_tool_error_even_with_partial_artifacts() {
        let mut event = media_result("video", true);
        event["execution"]["failed"] = json!(true);
        event["execution"]["output"] = json!("Rendering failed");
        let error = completed_turn(vec![
            event,
            json!({ "kind": "assistant-response-completed" }),
        ])
        .unwrap_err();
        assert!(error.to_string().contains("Rendering failed"));
    }

    #[test]
    fn ordinary_mcp_artifacts_cannot_replace_an_empty_answer() {
        let error = completed_turn(vec![
            media_result("image", false),
            json!({ "kind": "assistant-response-completed" }),
        ])
        .unwrap_err();
        assert_eq!(
            error.to_string(),
            rust_i18n::t!("cli.headless.empty_response")
        );
    }

    #[test]
    fn direct_generation_requires_a_matching_host_artifact() {
        let mut event = media_result("video", true);
        event["execution"]["artifacts"] = json!([
            { "kind": "video", "path": " " },
            { "kind": "image", "path": "/preview" }
        ]);
        let error = completed_turn(vec![
            event,
            json!({ "kind": "assistant-response-completed" }),
        ])
        .unwrap_err();
        assert_eq!(
            error.to_string(),
            rust_i18n::t!("cli.headless.empty_response")
        );
    }
}
