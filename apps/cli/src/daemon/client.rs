//! A reader thread receives daemon WebSocket frames. The caller drives JSON-RPC
//! requests and drains notifications between responses.

use anyhow::{Context, Result, anyhow};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, Sender},
    },
    thread,
    time::{Duration, Instant},
};

const HANDSHAKE_RPC_TIMEOUT: Duration = Duration::from_secs(5);
const DEFAULT_RPC_TIMEOUT: Duration = Duration::from_secs(30);
const LONG_RPC_TIMEOUT: Duration = Duration::from_secs(120);
// Advancing an authorization step can wait ten minutes for a browser callback.
// Allow the provider time to return its own timeout and release its resources.
pub(super) const AUTH_POLL_TIMEOUT: Duration = Duration::from_secs(10 * 60 + 30);

fn rpc_timeout_for_method(method: &str) -> Duration {
    match method {
        "server.health" | "server.initialize" => HANDSHAKE_RPC_TIMEOUT,
        "session.compactHistory"
        | "session.startManualToolCommand"
        | "session.continueManualToolCommand"
        | "host.installMarketplaceExtension"
        | "host.updateExtension" => LONG_RPC_TIMEOUT,
        "provider.auth.poll" => AUTH_POLL_TIMEOUT,
        other if other.starts_with("provider.") => LONG_RPC_TIMEOUT,
        _ => DEFAULT_RPC_TIMEOUT,
    }
}

fn format_timeout_duration(timeout: Duration) -> String {
    if timeout < Duration::from_secs(1) {
        format!("{}ms", timeout.as_millis())
    } else {
        format!("{}s", timeout.as_secs())
    }
}

use super::resolve::is_loopback_host;
use super::ws::{WsReadEvent, WsStream};

pub(super) fn validate_product_build(health: &Value) -> Result<()> {
    let actual = health.get("productBuildId").and_then(Value::as_str);
    if actual != Some(crate::product::PRODUCT_BUILD_ID) {
        return Err(anyhow!(
            "{} client requires product build {} ({}), but the daemon reported {}. Use matching client and daemon builds.",
            crate::product::NAME,
            crate::product::PRODUCT_BUILD_ID,
            crate::product::QUALITY,
            actual.unwrap_or("no product build identity"),
        ));
    }
    Ok(())
}

/// A JSON-RPC error answered by the daemon. `domain_code` is the stable code of
/// `error.data.domainError` when the failure is a domain error.
#[derive(Debug)]
pub struct DaemonRpcError {
    pub(crate) message: String,
    pub(crate) domain_code: Option<String>,
}

impl std::fmt::Display for DaemonRpcError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for DaemonRpcError {}

impl DaemonRpcError {
    pub(crate) fn from_response(error: &Value) -> Self {
        Self {
            message: error
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("unknown daemon error")
                .to_string(),
            domain_code: error
                .get("data")
                .and_then(|data| data.get("domainError"))
                .and_then(|domain_error| domain_error.get("code"))
                .and_then(Value::as_str)
                .map(str::to_string),
        }
    }
}

/// A domain error leaves the WebSocket usable. A transport failure requires reconnection.
#[derive(Debug)]
pub enum RpcFailure {
    Domain(DaemonRpcError),
    Transport(anyhow::Error),
}

impl RpcFailure {
    pub fn is_transport(&self) -> bool {
        matches!(self, Self::Transport(_))
    }

    pub fn is_domain(&self) -> bool {
        matches!(self, Self::Domain(_))
    }

    pub fn domain_code(&self) -> Option<&str> {
        match self {
            Self::Domain(err) => err.domain_code.as_deref(),
            Self::Transport(_) => None,
        }
    }
}

impl std::fmt::Display for RpcFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Domain(err) => std::fmt::Display::fmt(err, formatter),
            Self::Transport(err) => std::fmt::Display::fmt(err, formatter),
        }
    }
}

impl std::error::Error for RpcFailure {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Domain(err) => Some(err),
            Self::Transport(err) => Some(err.as_ref()),
        }
    }
}

/// The stable domain error code of a daemon RPC failure, if it has one.
pub fn domain_error_code(err: &anyhow::Error) -> Option<&str> {
    if let Some(failure) = err.downcast_ref::<RpcFailure>() {
        return failure.domain_code();
    }
    err.downcast_ref::<DaemonRpcError>()?.domain_code.as_deref()
}

/// Returns true when an error represents a fatal daemon transport failure rather
/// than a daemon JSON-RPC domain/application error or local parse error.
pub fn is_transport_failure(err: &anyhow::Error) -> bool {
    err.downcast_ref::<RpcFailure>()
        .is_some_and(RpcFailure::is_transport)
}

#[derive(Serialize)]
struct JsonRpcRequest<'a> {
    jsonrpc: &'static str,
    id: u64,
    method: &'a str,
    params: &'a Value,
}

enum WsOutbound {
    Text(String),
    Pong(Vec<u8>),
    Close,
}

pub(crate) struct DaemonClient {
    writer_tx: Sender<WsOutbound>,
    write_ack_rx: Receiver<Result<()>>,
    rx: Receiver<Result<Value>>,
    /// The wait can wake on any frame. Leave it unread until after cancellation checks.
    prefetched_frame: Option<Result<Value>>,
    has_pending_frames: Arc<AtomicBool>,
    closed: Arc<AtomicBool>,
    next_id: u64,
    /// Server-initiated notifications buffered while waiting for responses.
    notifications: VecDeque<Value>,
    /// Reader/writer transport error observed while draining ready frames after an RPC response.
    pending_error: Option<anyhow::Error>,
    /// Responses for in-flight requests received while polling or awaiting another request.
    responses: HashMap<u64, std::result::Result<Value, RpcFailure>>,
    /// In-flight request ids whose eventual response should be dropped rather than buffered.
    discarded_response_ids: HashSet<u64>,
}

impl DaemonClient {
    #[cfg(test)]
    pub(crate) fn connect(host: &str, port: u16, token: &str) -> Result<Self> {
        if !is_loopback_host(host) {
            return Err(anyhow!("daemon host must be loopback: {host}"));
        }
        let ws = WsStream::connect(host, port, "/", Some(token))?;
        Self::from_ws_stream(ws)
    }

    pub(crate) fn connect_with_timeout(
        host: &str,
        port: u16,
        token: &str,
        connect_timeout: Duration,
    ) -> Result<Self> {
        if !is_loopback_host(host) {
            return Err(anyhow!("daemon host must be loopback: {host}"));
        }
        let ws = WsStream::connect_with_timeout(host, port, "/", Some(token), connect_timeout)?;
        Self::from_ws_stream(ws)
    }

    fn from_ws_stream(ws: WsStream) -> Result<Self> {
        let (mut writer_stream, mut reader) = ws.into_split()?;

        let (tx, rx) = mpsc::channel::<Result<Value>>();
        let (writer_tx, writer_rx) = mpsc::channel::<WsOutbound>();
        let (write_ack_tx, write_ack_rx) = mpsc::channel::<Result<()>>();
        let has_pending_frames = Arc::new(AtomicBool::new(false));
        let closed = Arc::new(AtomicBool::new(false));
        let wake_for_writer = Arc::clone(&has_pending_frames);
        let wake_for_reader = Arc::clone(&has_pending_frames);
        let closed_for_writer = Arc::clone(&closed);
        let closed_for_reader = Arc::clone(&closed);

        // Dedicated single-owner writer thread serializes all outbound WebSocket
        // frames while keeping the reader thread non-blocking on PING replies.
        let tx_for_writer = tx.clone();
        thread::spawn(move || {
            while let Ok(item) = writer_rx.recv() {
                match item {
                    WsOutbound::Text(payload) => {
                        let result = writer_stream.send_text(&payload);
                        let failed = result.is_err();
                        let _ = write_ack_tx.send(result);
                        if failed {
                            break;
                        }
                    }
                    WsOutbound::Pong(payload) => {
                        if let Err(err) = writer_stream.send_pong(&payload) {
                            let _ = tx_for_writer.send(Err(err));
                            wake_for_writer.store(true, Ordering::SeqCst);
                            break;
                        }
                    }
                    WsOutbound::Close => {
                        let _ = writer_stream.send_close();
                        break;
                    }
                }
            }
            closed_for_writer.store(true, Ordering::SeqCst);
        });

        let writer_tx_for_reader = writer_tx.clone();
        thread::spawn(move || {
            loop {
                match reader.read_event() {
                    Ok(WsReadEvent::Text(text)) => {
                        let parsed = serde_json::from_str::<Value>(&text)
                            .with_context(|| "parse daemon JSON-RPC frame");
                        let sent = tx.send(parsed).is_ok();
                        wake_for_reader.store(true, Ordering::SeqCst);
                        if !sent {
                            break;
                        }
                    }
                    Ok(WsReadEvent::Binary) => {}
                    Ok(WsReadEvent::Ping(payload)) => {
                        if writer_tx_for_reader
                            .send(WsOutbound::Pong(payload))
                            .is_err()
                        {
                            let _ = tx.send(Err(anyhow!("daemon writer thread ended")));
                            wake_for_reader.store(true, Ordering::SeqCst);
                            break;
                        }
                    }
                    Ok(WsReadEvent::Closed) => {
                        let _ = writer_tx_for_reader.send(WsOutbound::Close);
                        let _ = tx.send(Err(anyhow!("daemon closed the connection")));
                        wake_for_reader.store(true, Ordering::SeqCst);
                        break;
                    }
                    Err(err) => {
                        let _ = tx.send(Err(err));
                        wake_for_reader.store(true, Ordering::SeqCst);
                        break;
                    }
                }
            }
            closed_for_reader.store(true, Ordering::SeqCst);
        });

        Ok(Self {
            writer_tx,
            write_ack_rx,
            rx,
            prefetched_frame: None,
            has_pending_frames,
            closed,
            next_id: 1,
            notifications: VecDeque::new(),
            pending_error: None,
            responses: HashMap::new(),
            discarded_response_ids: HashSet::new(),
        })
    }

    /// Removes any buffered response for `id` and ensures a late arrival is dropped.
    pub(crate) fn discard_response(&mut self, id: u64) {
        if self.responses.remove(&id).is_none() {
            self.discarded_response_ids.insert(id);
        }
    }

    /// Sends a JSON-RPC request without waiting for its response, returning the assigned request id.
    pub(crate) fn send_request(
        &mut self,
        method: &str,
        params: Value,
    ) -> std::result::Result<u64, RpcFailure> {
        let id = self.next_id;
        self.next_id += 1;
        let payload = serde_json::to_string(&JsonRpcRequest {
            jsonrpc: "2.0",
            id,
            method,
            params: &params,
        })
        .map_err(|err| {
            RpcFailure::Transport(anyhow!("serialize daemon JSON-RPC request: {err}"))
        })?;
        self.writer_tx
            .send(WsOutbound::Text(payload))
            .map_err(|_| RpcFailure::Transport(anyhow!("daemon writer thread ended")))?;
        self.write_ack_rx
            .recv()
            .map_err(|_| RpcFailure::Transport(anyhow!("daemon writer thread ended")))?
            .map_err(RpcFailure::Transport)?;
        Ok(id)
    }

    /// Removes a buffered response for a previously issued `send_request` id, if already received.
    pub(crate) fn try_take_response(
        &mut self,
        id: u64,
    ) -> Option<std::result::Result<Value, RpcFailure>> {
        self.responses.remove(&id)
    }

    fn parse_rpc_response(mut message: Value) -> std::result::Result<Value, RpcFailure> {
        if let Some(error) = message.get("error") {
            return Err(RpcFailure::Domain(DaemonRpcError::from_response(error)));
        }
        Ok(message
            .as_object_mut()
            .and_then(|obj| obj.remove("result"))
            .unwrap_or(Value::Null))
    }

    pub(crate) fn call(
        &mut self,
        method: &str,
        params: Value,
    ) -> std::result::Result<Value, RpcFailure> {
        self.call_with_timeout(method, params, rpc_timeout_for_method(method))
    }

    pub(crate) fn call_with_timeout(
        &mut self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> std::result::Result<Value, RpcFailure> {
        if let Some(err) = self.pending_error.take() {
            return Err(RpcFailure::Transport(err));
        }
        let id = self.send_request(method, params)?;
        if let Some(response) = self.responses.remove(&id) {
            return response;
        }

        let deadline = Instant::now() + timeout;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let message = if remaining.is_zero() {
                None
            } else {
                self.receive_frame(remaining)
                    .map_err(RpcFailure::Transport)?
            };
            let Some(message) = message else {
                self.discarded_response_ids.insert(id);
                return Err(RpcFailure::Transport(anyhow!(
                    "daemon RPC '{method}' timed out after {}",
                    format_timeout_duration(timeout)
                )));
            };
            if let Some(response_id) = message.get("id").and_then(Value::as_u64) {
                let parsed = Self::parse_rpc_response(message);
                if response_id == id {
                    self.drain_ready_frames();
                    return parsed;
                }
                if !self.discarded_response_ids.remove(&response_id) {
                    self.responses.insert(response_id, parsed);
                }
                continue;
            }
            self.notifications.push_back(message);
        }
    }

    /// Clears the wake flag and moves any already-queued frames from `rx` into
    /// `notifications`/`responses`/`pending_error` so a completed synchronous `call()`
    /// does not leave `has_pending_frames()` stuck true when no frames remain.
    fn drain_ready_frames(&mut self) {
        loop {
            self.has_pending_frames.store(false, Ordering::SeqCst);
            match self.rx.try_recv() {
                Ok(Ok(message)) => {
                    if let Some(response_id) = message.get("id").and_then(Value::as_u64) {
                        if !self.discarded_response_ids.remove(&response_id) {
                            self.responses
                                .insert(response_id, Self::parse_rpc_response(message));
                        }
                    } else if message.get("method").is_some() {
                        self.notifications.push_back(message);
                    }
                }
                Ok(Err(err)) => {
                    if self.pending_error.is_none() {
                        self.pending_error = Some(err);
                    }
                    break;
                }
                Err(mpsc::TryRecvError::Empty) | Err(mpsc::TryRecvError::Disconnected) => break,
            }
        }
    }

    /// The rewind RPC returns the projection for its own reset, which the daemon
    /// broadcasts before answering. Leave any later resets in the queue.
    pub(crate) fn discard_rewind_reset(&mut self, session_id: &str, revision: u64) {
        if let Some(index) = self.notifications.iter().position(|message| {
            message["method"] == "session.desktopTimelineUpdated"
                && message["params"]["sessionId"] == session_id
                && message["params"]["reset"] == true
                && message["params"]["revision"] == revision
        }) {
            self.notifications.remove(index);
        }
    }

    /// Returns true when the reader thread has delivered frames or notifications are buffered.
    pub(crate) fn has_pending_frames(&self) -> bool {
        !self.notifications.is_empty()
            || self.pending_error.is_some()
            || self.prefetched_frame.is_some()
            || self.has_pending_frames.load(Ordering::SeqCst)
    }

    /// Returns true once `close()` was called or either background I/O thread has exited.
    pub(crate) fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }

    /// Returns true when the connection is still open and has no buffered transport error.
    pub(crate) fn is_healthy(&self) -> bool {
        !self.is_closed() && self.pending_error.is_none()
    }

    /// Even a malformed frame must stay unread until a possible abort RPC is sent.
    pub(super) fn wait_for_notification(&mut self, timeout: Duration) {
        if !self.has_pending_frames() {
            self.prefetched_frame = self.receive_frame(timeout).transpose();
        }
    }

    fn receive_frame(&mut self, timeout: Duration) -> Result<Option<Value>> {
        if let Some(frame) = self.prefetched_frame.take() {
            return frame.map(Some);
        }
        let received = if timeout.is_zero() {
            self.has_pending_frames.store(false, Ordering::SeqCst);
            self.rx.try_recv().map_err(|err| match err {
                mpsc::TryRecvError::Empty => mpsc::RecvTimeoutError::Timeout,
                mpsc::TryRecvError::Disconnected => mpsc::RecvTimeoutError::Disconnected,
            })
        } else {
            self.rx.recv_timeout(timeout)
        };
        match received {
            Ok(frame) => frame.map(Some),
            Err(mpsc::RecvTimeoutError::Timeout) => Ok(None),
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                self.has_pending_frames.store(false, Ordering::SeqCst);
                Err(anyhow!("daemon reader thread ended"))
            }
        }
    }

    /// Blocks for the next server notification, with a timeout so callers can
    /// re-check deadlines. Also buffers any in-flight RPC responses encountered
    /// while reading. Returns None on timeout.
    pub(crate) fn next_notification(
        &mut self,
        timeout: Duration,
    ) -> std::result::Result<Option<Value>, RpcFailure> {
        if let Some(value) = self.notifications.pop_front() {
            return Ok(Some(value));
        }
        if let Some(err) = self.pending_error.take() {
            return Err(RpcFailure::Transport(err));
        }
        let mut wait = timeout;
        while let Some(message) = self.receive_frame(wait).map_err(RpcFailure::Transport)? {
            if let Some(response_id) = message.get("id").and_then(Value::as_u64) {
                if !self.discarded_response_ids.remove(&response_id) {
                    self.responses
                        .insert(response_id, Self::parse_rpc_response(message));
                }
            } else if message.get("method").is_some() {
                return Ok(Some(message));
            }
            wait = Duration::ZERO;
        }
        Ok(None)
    }

    pub(crate) fn close(&mut self) {
        self.closed.store(true, Ordering::SeqCst);
        let _ = self.writer_tx.send(WsOutbound::Close);
    }
}

impl Drop for DaemonClient {
    fn drop(&mut self) {
        self.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn product_handshake_accepts_only_the_baked_build() {
        assert!(
            validate_product_build(&json!({
                "productBuildId": crate::product::PRODUCT_BUILD_ID
            }))
            .is_ok()
        );
        for health in [
            json!({"productBuildId": "different-product-build"}),
            json!({"productBuildId": null}),
            json!({}),
            Value::Null,
        ] {
            let error = validate_product_build(&health).unwrap_err().to_string();
            assert!(error.contains("Use matching client and daemon builds"));
        }
    }

    #[test]
    fn rpc_errors_keep_the_domain_error_code_and_classify_transport_separately() {
        let domain_failure = RpcFailure::Domain(DaemonRpcError::from_response(&json!({
            "code": -32000,
            "message": "Stored session not found: missing",
            "data": { "domainError": { "code": "session_not_found", "message": "Stored session not found: missing" } },
        })));
        assert!(domain_failure.is_domain());
        assert!(!domain_failure.is_transport());
        let domain: anyhow::Error = domain_failure.into();
        assert_eq!(domain_error_code(&domain), Some("session_not_found"));
        assert!(!is_transport_failure(&domain));
        assert_eq!(domain.to_string(), "Stored session not found: missing");

        let system: anyhow::Error = RpcFailure::Domain(DaemonRpcError::from_response(
            &json!({ "code": -32000, "message": "boom" }),
        ))
        .into();
        assert_eq!(domain_error_code(&system), None);
        assert!(!is_transport_failure(&system));

        let transport: anyhow::Error =
            RpcFailure::Transport(anyhow!("connection reset by peer")).into();
        assert_eq!(domain_error_code(&transport), None);
        assert!(is_transport_failure(&transport));

        let local = anyhow!("not an RPC error");
        assert_eq!(domain_error_code(&local), None);
        assert!(!is_transport_failure(&local));
    }

    #[test]
    fn concurrent_large_requests_and_server_pings_do_not_corrupt_frames() {
        use super::super::ws::test_support::{
            SERVER_OPCODE_CLOSE, SERVER_OPCODE_PING, SERVER_OPCODE_PONG, SERVER_OPCODE_TEXT,
            accept_ws_handshake, read_client_frame, write_server_frame,
        };
        use std::net::TcpListener;
        use std::sync::{
            Arc, Mutex,
            atomic::{AtomicBool, Ordering},
        };

        const REQUEST_COUNT: usize = 24;
        const PAYLOAD_BYTES: usize = 96 * 1024;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let stop_pings = Arc::new(AtomicBool::new(false));
        let stop_pings_server = Arc::clone(&stop_pings);

        let server_handle = thread::spawn(move || -> (usize, usize) {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();

            let writer_socket = Arc::new(Mutex::new(socket.try_clone().unwrap()));
            let pinger_socket = Arc::clone(&writer_socket);
            let stop_pings_pinger = Arc::clone(&stop_pings_server);
            let pinger = thread::spawn(move || {
                let mut seq = 0u32;
                while !stop_pings_pinger.load(Ordering::Relaxed) {
                    let payload = format!("ping-{seq:06}");
                    let mut locked = pinger_socket.lock().unwrap();
                    if write_server_frame(&mut locked, SERVER_OPCODE_PING, payload.as_bytes(), true)
                        .is_err()
                    {
                        break;
                    }
                    drop(locked);
                    seq = seq.wrapping_add(1);
                    thread::sleep(Duration::from_millis(1));
                }
            });

            let mut text_frames = 0usize;
            let mut pong_frames = 0usize;
            loop {
                let frame = read_client_frame(&mut socket).unwrap();
                match frame.opcode {
                    SERVER_OPCODE_TEXT => {
                        let req: Value = serde_json::from_slice(&frame.payload)
                            .expect("client text frame must remain valid JSON");
                        let id = req["id"].as_u64().expect("request id");
                        let body = req["params"]["blob"].as_str().expect("blob");
                        assert_eq!(body.len(), PAYLOAD_BYTES);
                        text_frames += 1;

                        let resp = json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": { "received": body.len() }
                        })
                        .to_string();
                        let mut locked = writer_socket.lock().unwrap();
                        write_server_frame(&mut locked, SERVER_OPCODE_TEXT, resp.as_bytes(), true)
                            .unwrap();
                    }
                    SERVER_OPCODE_PONG => {
                        let payload = String::from_utf8(frame.payload)
                            .expect("pong payload must remain intact utf8");
                        assert!(payload.starts_with("ping-"), "unexpected pong: {payload}");
                        pong_frames += 1;
                    }
                    SERVER_OPCODE_CLOSE => break,
                    other => panic!("unexpected opcode {other}"),
                }
            }

            stop_pings_server.store(true, Ordering::Relaxed);
            pinger.join().unwrap();
            (text_frames, pong_frames)
        });

        let mut client = DaemonClient::connect("127.0.0.1", port, "test-token").unwrap();
        let blob = "x".repeat(PAYLOAD_BYTES);
        for _ in 0..REQUEST_COUNT {
            let result = client.call("echo", json!({ "blob": blob })).unwrap();
            assert_eq!(result["received"].as_u64(), Some(PAYLOAD_BYTES as u64));
        }
        stop_pings.store(true, Ordering::Relaxed);
        client.close();

        let (text_frames, pong_frames) = server_handle.join().unwrap();
        assert_eq!(text_frames, REQUEST_COUNT);
        assert!(pong_frames > 0, "expected at least one synchronized PONG");
    }

    #[test]
    fn is_closed_tracks_local_close_and_peer_disconnect() {
        use super::super::ws::test_support::{accept_ws_handshake, read_client_frame};
        use std::net::TcpListener;

        let listener1 = TcpListener::bind("127.0.0.1:0").unwrap();
        let port1 = listener1.local_addr().unwrap().port();
        let server1 = thread::spawn(move || {
            let (mut socket, _) = listener1.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let _ = read_client_frame(&mut socket);
        });
        let mut client1 = DaemonClient::connect("127.0.0.1", port1, "token").unwrap();
        assert!(!client1.is_closed());
        client1.close();
        assert!(client1.is_closed());
        server1.join().unwrap();

        let listener2 = TcpListener::bind("127.0.0.1:0").unwrap();
        let port2 = listener2.local_addr().unwrap().port();
        let server2 = thread::spawn(move || {
            let (mut socket, _) = listener2.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            drop(socket);
        });
        let client2 = DaemonClient::connect("127.0.0.1", port2, "token").unwrap();
        server2.join().unwrap();
        for _ in 0..40 {
            if client2.is_closed() {
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        assert!(
            client2.is_closed(),
            "expected is_closed() to become true after peer disconnect"
        );
    }

    #[test]
    fn waiting_for_a_notification_preserves_frame_order_and_rpc_responses() {
        let (tx, rx) = mpsc::channel();
        let mut client = DaemonClient {
            writer_tx: mpsc::channel().0,
            write_ack_rx: mpsc::channel().1,
            rx,
            prefetched_frame: None,
            has_pending_frames: Arc::default(),
            closed: Arc::default(),
            next_id: 1,
            notifications: VecDeque::new(),
            pending_error: None,
            responses: HashMap::new(),
            discarded_response_ids: HashSet::new(),
        };
        let first = json!({ "method": "runtime.event", "params": { "seq": 1 } });
        let second = json!({ "method": "runtime.event", "params": { "seq": 2 } });
        tx.send(Ok(json!({ "id": 7, "result": { "ok": true } })))
            .unwrap();
        tx.send(Ok(first.clone())).unwrap();
        tx.send(Ok(second.clone())).unwrap();
        tx.send(Err(anyhow!("reader failed"))).unwrap();

        client.wait_for_notification(Duration::from_secs(1));
        client.wait_for_notification(Duration::from_secs(1));
        assert_eq!(
            client.next_notification(Duration::ZERO).unwrap(),
            Some(first)
        );
        assert_eq!(
            client.try_take_response(7).unwrap().unwrap(),
            json!({ "ok": true })
        );
        client.wait_for_notification(Duration::from_secs(1));
        assert_eq!(
            client.next_notification(Duration::ZERO).unwrap(),
            Some(second)
        );

        client.wait_for_notification(Duration::from_secs(1));
        let err = client.next_notification(Duration::ZERO).unwrap_err();
        assert!(err.is_transport());
        assert_eq!(err.to_string(), "reader failed");
    }

    #[test]
    fn call_clears_pending_frames_when_idle_and_preserves_trailing_notifications() {
        use super::super::ws::test_support::{
            SERVER_OPCODE_CLOSE, SERVER_OPCODE_TEXT, accept_ws_handshake, read_client_frame,
            write_server_frame,
        };
        use std::net::TcpListener;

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
                let resp =
                    json!({ "jsonrpc": "2.0", "id": id, "result": { "ok": true } }).to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
                if req["method"] == "with_note" {
                    let note = json!({
                        "jsonrpc": "2.0",
                        "method": "runtime.event",
                        "params": { "seq": 1 }
                    })
                    .to_string();
                    write_server_frame(&mut socket, SERVER_OPCODE_TEXT, note.as_bytes(), true)
                        .unwrap();
                }
            }
        });

        let mut client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let _ = client.call("plain", json!({})).unwrap();
        assert!(
            !client.has_pending_frames(),
            "a plain RPC response must not leave has_pending_frames() stuck true"
        );

        let _ = client.call("with_note", json!({})).unwrap();
        let mut received_note = None;
        for _ in 0..40 {
            if client.has_pending_frames() {
                received_note = client.next_notification(Duration::ZERO).unwrap();
                if received_note.is_some() {
                    break;
                }
            }
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(
            received_note.and_then(|v| v["method"].as_str().map(str::to_string)),
            Some("runtime.event".to_string())
        );
        client.close();
        server.join().unwrap();
    }

    #[test]
    fn call_with_timeout_fails_fast_and_discards_late_response() {
        use super::super::ws::test_support::{
            SERVER_OPCODE_CLOSE, SERVER_OPCODE_TEXT, accept_ws_handshake, read_client_frame,
            write_server_frame,
        };
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let frame1 = read_client_frame(&mut socket).unwrap();
            let req1: Value = serde_json::from_slice(&frame1.payload).unwrap();
            let id1 = req1["id"].as_u64().unwrap();
            // Intentionally delay past the client timeout before replying.
            thread::sleep(Duration::from_millis(120));
            let late_resp =
                json!({ "jsonrpc": "2.0", "id": id1, "result": { "stale": true } }).to_string();
            let _ = write_server_frame(&mut socket, SERVER_OPCODE_TEXT, late_resp.as_bytes(), true);

            let frame2 = read_client_frame(&mut socket).unwrap();
            if frame2.opcode != SERVER_OPCODE_CLOSE {
                let req2: Value = serde_json::from_slice(&frame2.payload).unwrap();
                let id2 = req2["id"].as_u64().unwrap();
                let ok_resp =
                    json!({ "jsonrpc": "2.0", "id": id2, "result": { "fresh": true } }).to_string();
                let _ =
                    write_server_frame(&mut socket, SERVER_OPCODE_TEXT, ok_resp.as_bytes(), true);
                let _ = read_client_frame(&mut socket);
            }
        });

        let mut client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        let started = Instant::now();
        let err = client
            .call_with_timeout("wedged.method", json!({}), Duration::from_millis(40))
            .expect_err("wedged RPC must time out");
        assert!(started.elapsed() < Duration::from_secs(1));
        assert!(err.is_transport());
        assert!(
            err.to_string().contains("timed out"),
            "unexpected timeout error: {err}"
        );

        let fresh = client
            .call_with_timeout("healthy.method", json!({}), Duration::from_secs(2))
            .expect("second RPC should succeed");
        assert_eq!(fresh["fresh"], json!(true));
        assert!(client.responses.is_empty());

        client.close();
        server.join().unwrap();
    }
}
