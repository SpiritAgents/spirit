//! Blocking RFC 6455 client for the daemon. Client frames are masked and server frames
//! are unmasked. Control frames can arrive between fragments of a message.

use anyhow::{Context, Result, anyhow, bail};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_FRAME_PAYLOAD: usize = 64 * 1024 * 1024;
const MAX_HANDSHAKE_BYTES: usize = 16 * 1024;
const WS_READ_BUFFER_CAPACITY: usize = 16 * 1024;
const MAX_RETAINED_FRAME_SCRATCH: usize = 1024 * 1024;

/// Buffered OS-entropy masking key generator for RFC 6455 §5.3 client frames.
/// Refills 16 random bytes from `Uuid::new_v4()` every 4 frames (4 bytes per frame).
struct WsMaskRng {
    buf: [u8; 16],
    offset: usize,
}

impl WsMaskRng {
    fn from_os_entropy() -> Self {
        Self {
            buf: [0u8; 16],
            offset: 16,
        }
    }

    #[inline]
    fn next_mask(&mut self) -> [u8; 4] {
        if self.offset >= self.buf.len() {
            self.buf = *uuid::Uuid::new_v4().as_bytes();
            self.offset = 0;
        }
        let mask = [
            self.buf[self.offset],
            self.buf[self.offset + 1],
            self.buf[self.offset + 2],
            self.buf[self.offset + 3],
        ];
        self.offset += 4;
        mask
    }
}

#[inline]
fn xor_mask_in_place(data: &mut [u8], mask: [u8; 4]) {
    let mask_word = u32::from_ne_bytes(mask);
    let (chunks, rem) = data.as_chunks_mut::<4>();
    for chunk in chunks {
        *chunk = (u32::from_ne_bytes(*chunk) ^ mask_word).to_ne_bytes();
    }
    for (i, byte) in rem.iter_mut().enumerate() {
        *byte ^= mask[i];
    }
}

/// SHA-1 is used only for the RFC 6455 `Sec-WebSocket-Accept` handshake.
fn sha1_digest(data: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut message = data.to_vec();
    message.push(0x80);
    while message.len() % 64 != 56 {
        message.push(0);
    }
    message.extend_from_slice(&bit_len.to_be_bytes());

    for block in message.as_chunks::<64>().0 {
        let mut w = [0u32; 80];
        for (i, word) in block.as_chunks::<4>().0.iter().enumerate() {
            w[i] = u32::from_be_bytes(*word);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }

        let (mut a, mut b, mut c, mut d, mut e) = (h[0], h[1], h[2], h[3], h[4]);
        for (i, &word) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A827999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                _ => (b ^ c ^ d, 0xCA62C1D6),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(word);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
    }

    let mut out = [0u8; 20];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

const OPCODE_CONTINUATION: u8 = 0x0;
const OPCODE_TEXT: u8 = 0x1;
const OPCODE_BINARY: u8 = 0x2;
const OPCODE_CLOSE: u8 = 0x8;
const OPCODE_PING: u8 = 0x9;
const OPCODE_PONG: u8 = 0xa;

#[derive(Debug)]
pub(crate) struct WsFrame {
    pub(crate) fin: bool,
    pub(crate) opcode: u8,
    pub(crate) payload: Vec<u8>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum WsReadEvent {
    Text(String),
    /// Binary frames carry no protocol meaning for us; payload is discarded.
    Binary,
    /// Server ping payload; callers must send the pong through their synchronized writer.
    Ping(Vec<u8>),
    Closed,
}

/// Reads an HTTP header block terminated by `\r\n\r\n` from a buffered stream without
/// consuming any bytes beyond the header terminator.
fn read_http_handshake_buffered<R: BufRead>(reader: &mut R) -> Result<Vec<u8>> {
    let mut raw = Vec::with_capacity(512);
    loop {
        let line_start = raw.len();
        let read = reader.read_until(b'\n', &mut raw)?;
        if read == 0 {
            bail!("unexpected EOF during ws handshake");
        }
        if raw.len() > MAX_HANDSHAKE_BYTES {
            bail!("ws handshake response too large");
        }
        if raw.ends_with(b"\r\n\r\n") || &raw[line_start..] == b"\r\n" {
            break;
        }
    }
    Ok(raw)
}

fn write_masked_frame_with_scratch(
    stream: &mut TcpStream,
    scratch: &mut Vec<u8>,
    mask: [u8; 4],
    opcode: u8,
    payload: &[u8],
    fin: bool,
) -> Result<()> {
    scratch.clear();
    let needed = payload.len() + 14;
    scratch.reserve(needed);
    scratch.push(if fin { 0x80 } else { 0x00 } | opcode);
    let len = payload.len();
    if len < 126 {
        scratch.push(0x80 | len as u8);
    } else if len <= 0xffff {
        scratch.push(0x80 | 126);
        scratch.extend_from_slice(&(len as u16).to_be_bytes());
    } else {
        scratch.push(0x80 | 127);
        scratch.extend_from_slice(&(len as u64).to_be_bytes());
    }
    scratch.extend_from_slice(&mask);
    let payload_start = scratch.len();
    scratch.extend_from_slice(payload);
    xor_mask_in_place(&mut scratch[payload_start..], mask);
    let write_res = stream.write_all(scratch);
    if scratch.capacity() > MAX_RETAINED_FRAME_SCRATCH {
        scratch.clear();
        scratch.shrink_to(MAX_RETAINED_FRAME_SCRATCH);
    }
    write_res?;
    Ok(())
}

pub(crate) struct WsWriter {
    stream: TcpStream,
    mask_rng: WsMaskRng,
    scratch: Vec<u8>,
}

impl WsWriter {
    fn new(stream: TcpStream) -> Self {
        Self {
            stream,
            mask_rng: WsMaskRng::from_os_entropy(),
            scratch: Vec::with_capacity(4096),
        }
    }

    pub(crate) fn send_text(&mut self, text: &str) -> Result<()> {
        let mask = self.mask_rng.next_mask();
        write_masked_frame_with_scratch(
            &mut self.stream,
            &mut self.scratch,
            mask,
            OPCODE_TEXT,
            text.as_bytes(),
            true,
        )
    }

    pub(crate) fn send_pong(&mut self, payload: &[u8]) -> Result<()> {
        let mask = self.mask_rng.next_mask();
        write_masked_frame_with_scratch(
            &mut self.stream,
            &mut self.scratch,
            mask,
            OPCODE_PONG,
            payload,
            true,
        )
    }

    pub(crate) fn send_close(&mut self) -> Result<()> {
        let mask = self.mask_rng.next_mask();
        let payload = 1000u16.to_be_bytes();
        write_masked_frame_with_scratch(
            &mut self.stream,
            &mut self.scratch,
            mask,
            OPCODE_CLOSE,
            &payload,
            true,
        )
    }
}

pub(crate) struct WsReader {
    reader: BufReader<TcpStream>,
    fragment_opcode: Option<u8>,
    fragments: Vec<u8>,
}

impl WsReader {
    fn read_frame_from<R: Read>(reader: &mut R) -> Result<WsFrame> {
        let mut header = [0u8; 2];
        reader.read_exact(&mut header)?;
        let fin = header[0] & 0x80 != 0;
        let opcode = header[0] & 0x0f;
        let masked = header[1] & 0x80 != 0;
        let mut length = (header[1] & 0x7f) as u64;
        if length == 126 {
            let mut ext = [0u8; 2];
            reader.read_exact(&mut ext)?;
            length = u16::from_be_bytes(ext) as u64;
        } else if length == 127 {
            let mut ext = [0u8; 8];
            reader.read_exact(&mut ext)?;
            length = u64::from_be_bytes(ext);
        }
        if length > MAX_FRAME_PAYLOAD as u64 {
            bail!("ws frame too large: {length}");
        }
        let mask = if masked {
            let mut m = [0u8; 4];
            reader.read_exact(&mut m)?;
            Some(m)
        } else {
            None
        };
        let mut payload = vec![0u8; length as usize];
        reader.read_exact(&mut payload)?;
        if let Some(mask) = mask {
            xor_mask_in_place(&mut payload, mask);
        }
        Ok(WsFrame {
            fin,
            opcode,
            payload,
        })
    }

    fn read_frame(&mut self) -> Result<WsFrame> {
        Self::read_frame_from(&mut self.reader)
    }

    /// Reads one complete message or control event, reassembling fragments
    /// without writing to the socket. Control frames (such as `PING`) may
    /// interleave between fragments and preserve in-progress fragment state.
    pub(crate) fn read_event(&mut self) -> Result<WsReadEvent> {
        loop {
            let frame = self.read_frame()?;
            match frame.opcode {
                OPCODE_TEXT | OPCODE_BINARY => {
                    if self.fragment_opcode.is_some() {
                        bail!("unexpected data frame while fragment is in progress");
                    }
                    if frame.fin {
                        return self.message_event(frame.opcode, frame.payload);
                    }
                    self.fragment_opcode = Some(frame.opcode);
                    self.fragments = frame.payload;
                }
                OPCODE_CONTINUATION => {
                    let Some(opcode) = self.fragment_opcode else {
                        bail!("unexpected continuation frame");
                    };
                    self.fragments.extend_from_slice(&frame.payload);
                    if frame.fin {
                        self.fragment_opcode = None;
                        let payload = std::mem::take(&mut self.fragments);
                        return self.message_event(opcode, payload);
                    }
                }
                OPCODE_PING => {
                    return Ok(WsReadEvent::Ping(frame.payload));
                }
                OPCODE_PONG => {}
                OPCODE_CLOSE => {
                    return Ok(WsReadEvent::Closed);
                }
                other => bail!("unsupported ws opcode {other}"),
            }
        }
    }

    fn message_event(&self, opcode: u8, payload: Vec<u8>) -> Result<WsReadEvent> {
        if opcode == OPCODE_TEXT {
            Ok(WsReadEvent::Text(
                String::from_utf8(payload).context("ws text frame utf8")?,
            ))
        } else {
            Ok(WsReadEvent::Binary)
        }
    }
}

pub(crate) struct WsStream {
    reader: WsReader,
}

impl WsStream {
    /// Splits this connection into an independent writer and buffered reader,
    /// preserving any bytes already buffered immediately after the HTTP upgrade.
    pub(crate) fn into_split(self) -> Result<(WsWriter, WsReader)> {
        let stream = self
            .reader
            .reader
            .get_ref()
            .try_clone()
            .context("clone ws socket")?;
        Ok((WsWriter::new(stream), self.reader))
    }

    /// Performs the HTTP upgrade handshake using buffered reads. `auth_token`, when
    /// set, is sent as `Authorization: Bearer` instead of a query parameter.
    #[cfg(test)]
    pub(crate) fn connect(
        host: &str,
        port: u16,
        path: &str,
        auth_token: Option<&str>,
    ) -> Result<Self> {
        Self::connect_inner(host, port, path, auth_token, None)
    }

    /// Connects with an explicit TCP connect timeout and bounded HTTP upgrade handshake timeout,
    /// clearing socket timeouts once upgraded so the live session never experiences spurious timeouts.
    pub(crate) fn connect_with_timeout(
        host: &str,
        port: u16,
        path: &str,
        auth_token: Option<&str>,
        connect_timeout: Duration,
    ) -> Result<Self> {
        Self::connect_inner(host, port, path, auth_token, Some(connect_timeout))
    }

    fn connect_inner(
        host: &str,
        port: u16,
        path: &str,
        auth_token: Option<&str>,
        connect_timeout: Option<Duration>,
    ) -> Result<Self> {
        let mut stream = if let Some(timeout) = connect_timeout {
            let mut last_err = None;
            let mut connected = None;
            for addr in (host, port)
                .to_socket_addrs()
                .with_context(|| format!("resolve {host}:{port}"))?
            {
                match TcpStream::connect_timeout(&addr, timeout) {
                    Ok(s) => {
                        connected = Some(s);
                        break;
                    }
                    Err(err) => last_err = Some(err),
                }
            }
            connected
                .ok_or_else(|| {
                    last_err
                        .map(anyhow::Error::from)
                        .unwrap_or_else(|| anyhow!("no addresses resolved for {host}:{port}"))
                })
                .with_context(|| format!("connect {host}:{port}"))?
        } else {
            TcpStream::connect((host, port)).with_context(|| format!("connect {host}:{port}"))?
        };
        stream.set_nodelay(true).ok();
        if let Some(timeout) = connect_timeout {
            let handshake_timeout = timeout.max(Duration::from_secs(2));
            stream.set_read_timeout(Some(handshake_timeout)).ok();
            stream.set_write_timeout(Some(handshake_timeout)).ok();
        }

        let sec_key = BASE64.encode(uuid::Uuid::new_v4().as_bytes());
        let auth_header = auth_token
            .map(|token| format!("Authorization: Bearer {token}\r\n"))
            .unwrap_or_default();
        let request = format!(
            "GET {path} HTTP/1.1\r\n\
             Host: {host}:{port}\r\n\
             {auth_header}\
             Upgrade: websocket\r\n\
             Connection: Upgrade\r\n\
             Sec-WebSocket-Key: {sec_key}\r\n\
             Sec-WebSocket-Version: 13\r\n\
             \r\n"
        );
        stream.write_all(request.as_bytes())?;

        let mut buffered = BufReader::with_capacity(WS_READ_BUFFER_CAPACITY, stream);
        let raw = read_http_handshake_buffered(&mut buffered)?;
        let response = String::from_utf8_lossy(&raw);
        let status_line = response.lines().next().unwrap_or_default();
        if !status_line.contains(" 101") {
            bail!("ws handshake rejected: {status_line}");
        }
        let expected_accept = BASE64.encode(sha1_digest(format!("{sec_key}{WS_GUID}").as_bytes()));
        let accept = response.lines().find_map(|line| {
            let (name, value) = line.split_once(':')?;
            if name.trim().eq_ignore_ascii_case("sec-websocket-accept") {
                Some(value.trim().to_string())
            } else {
                None
            }
        });
        if accept.as_deref() != Some(expected_accept.as_str()) {
            bail!("ws handshake accept-key mismatch");
        }
        if connect_timeout.is_some() {
            let sock = buffered.get_mut();
            sock.set_read_timeout(None).ok();
            sock.set_write_timeout(None).ok();
        }
        Ok(Self {
            reader: WsReader {
                reader: buffered,
                fragment_opcode: None,
                fragments: Vec::new(),
            },
        })
    }

    #[cfg(test)]
    pub(crate) fn send_text(&mut self, text: &str) -> Result<()> {
        let mut scratch = Vec::new();
        let mask = WsMaskRng::from_os_entropy().next_mask();
        write_masked_frame_with_scratch(
            self.reader.reader.get_mut(),
            &mut scratch,
            mask,
            OPCODE_TEXT,
            text.as_bytes(),
            true,
        )
    }

    #[cfg(test)]
    pub(crate) fn read_event(&mut self) -> Result<WsReadEvent> {
        self.reader.read_event()
    }
}

#[cfg(test)]
pub(crate) mod test_support {
    use super::*;

    pub(crate) fn accept_ws_handshake(stream: &mut TcpStream) -> Result<()> {
        let mut raw = Vec::new();
        let mut byte = [0u8; 1];
        while !raw.ends_with(b"\r\n\r\n") {
            stream.read_exact(&mut byte)?;
            raw.push(byte[0]);
            if raw.len() > MAX_HANDSHAKE_BYTES {
                bail!("ws request handshake too large");
            }
        }
        let req = String::from_utf8_lossy(&raw);
        let key = req
            .lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                if name.trim().eq_ignore_ascii_case("sec-websocket-key") {
                    Some(value.trim().to_string())
                } else {
                    None
                }
            })
            .ok_or_else(|| anyhow!("missing Sec-WebSocket-Key"))?;
        let accept = BASE64.encode(sha1_digest(format!("{key}{WS_GUID}").as_bytes()));
        let response = format!(
            "HTTP/1.1 101 Switching Protocols\r\n\
             Upgrade: websocket\r\n\
             Connection: Upgrade\r\n\
             Sec-WebSocket-Accept: {accept}\r\n\
             \r\n"
        );
        stream.write_all(response.as_bytes())?;
        Ok(())
    }

    pub(crate) fn write_server_frame(
        stream: &mut TcpStream,
        opcode: u8,
        payload: &[u8],
        fin: bool,
    ) -> Result<()> {
        let mut frame = Vec::with_capacity(payload.len() + 10);
        frame.push(if fin { 0x80 } else { 0x00 } | opcode);
        let len = payload.len();
        if len < 126 {
            frame.push(len as u8);
        } else if len <= 0xffff {
            frame.push(126);
            frame.extend_from_slice(&(len as u16).to_be_bytes());
        } else {
            frame.push(127);
            frame.extend_from_slice(&(len as u64).to_be_bytes());
        }
        frame.extend_from_slice(payload);
        stream.write_all(&frame)?;
        Ok(())
    }

    pub(crate) fn read_client_frame(stream: &mut TcpStream) -> Result<WsFrame> {
        WsReader::read_frame_from(stream)
    }

    pub(crate) const SERVER_OPCODE_TEXT: u8 = OPCODE_TEXT;
    pub(crate) const SERVER_OPCODE_PING: u8 = OPCODE_PING;
    pub(crate) const SERVER_OPCODE_PONG: u8 = OPCODE_PONG;
    pub(crate) const SERVER_OPCODE_CLOSE: u8 = OPCODE_CLOSE;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha1_matches_rfc3174_vectors() {
        assert_eq!(
            BASE64.encode(sha1_digest(b"abc")),
            "qZk+NkcGgWq6PiVxeFDCbJzQ2J0="
        );
        // RFC 6455 §1.3 handshake example.
        assert_eq!(
            BASE64.encode(sha1_digest(
                format!("dGhlIHNhbXBsZSBub25jZQ=={WS_GUID}").as_bytes()
            )),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
    }

    #[test]
    fn masked_text_frame_round_trips_through_parser() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let client_socket = TcpStream::connect(addr).unwrap();
        let (server_socket, _) = listener.accept().unwrap();

        let mut client = WsStream {
            reader: WsReader {
                reader: BufReader::new(client_socket),
                fragment_opcode: None,
                fragments: Vec::new(),
            },
        };
        client.send_text("hello").unwrap();

        let mut server = WsReader {
            reader: BufReader::new(server_socket),
            fragment_opcode: None,
            fragments: Vec::new(),
        };
        let frame = server.read_frame().unwrap();
        assert_eq!(frame.opcode, OPCODE_TEXT);
        assert_eq!(frame.payload, b"hello");
    }

    #[test]
    fn buffered_upgrade_preserves_pipelined_first_frame_across_split() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();

        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut raw = Vec::new();
            let mut byte = [0u8; 1];
            while !raw.ends_with(b"\r\n\r\n") {
                socket.read_exact(&mut byte).unwrap();
                raw.push(byte[0]);
            }
            let req = String::from_utf8_lossy(&raw);
            let key = req
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    if name.trim().eq_ignore_ascii_case("sec-websocket-key") {
                        Some(value.trim().to_string())
                    } else {
                        None
                    }
                })
                .unwrap();
            let accept = BASE64.encode(sha1_digest(format!("{key}{WS_GUID}").as_bytes()));
            // Coalesce the upgrade response and first frame to exercise buffered reads.
            let mut combined = format!(
                "HTTP/1.1 101 Switching Protocols\r\n\
                 Upgrade: websocket\r\n\
                 Connection: Upgrade\r\n\
                 Sec-WebSocket-Accept: {accept}\r\n\
                 \r\n"
            )
            .into_bytes();
            let payload = b"{\"method\":\"server.connected\"}";
            combined.push(0x80 | OPCODE_TEXT);
            combined.push(payload.len() as u8);
            combined.extend_from_slice(payload);
            socket.write_all(&combined).unwrap();
        });

        let ws = WsStream::connect("127.0.0.1", port, "/", Some("tok")).unwrap();
        let (mut writer, mut reader) = ws.into_split().unwrap();
        assert_eq!(
            reader.read_event().unwrap(),
            WsReadEvent::Text("{\"method\":\"server.connected\"}".to_string())
        );
        let _ = writer.send_close();
        server.join().unwrap();
    }

    #[test]
    fn ping_interleaved_within_fragmented_text_returns_ping_and_preserves_fragments() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let client_socket = TcpStream::connect(addr).unwrap();
        let (mut server_socket, _) = listener.accept().unwrap();
        server_socket
            .set_read_timeout(Some(std::time::Duration::from_millis(50)))
            .unwrap();

        test_support::write_server_frame(&mut server_socket, OPCODE_TEXT, b"hel", false).unwrap();
        test_support::write_server_frame(&mut server_socket, OPCODE_PING, b"beat", true).unwrap();
        test_support::write_server_frame(&mut server_socket, OPCODE_CONTINUATION, b"lo", true)
            .unwrap();

        let mut client = WsStream {
            reader: WsReader {
                reader: BufReader::new(client_socket),
                fragment_opcode: None,
                fragments: Vec::new(),
            },
        };

        assert_eq!(
            client.read_event().unwrap(),
            WsReadEvent::Ping(b"beat".to_vec())
        );
        // `read_event` must not write a PONG directly to the socket.
        let mut probe = [0u8; 1];
        assert!(server_socket.read(&mut probe).is_err());

        assert_eq!(
            client.read_event().unwrap(),
            WsReadEvent::Text("hello".to_string())
        );
    }

    #[test]
    fn ws_mask_rng_and_chunked_xor_round_trip_unaligned_lengths() {
        let mut rng = WsMaskRng::from_os_entropy();
        let mut masks = std::collections::HashSet::new();
        for _ in 0..64 {
            masks.insert(rng.next_mask());
        }
        assert!(
            masks.len() >= 60,
            "expected unpredictable masking keys across multiple buffered OS-entropy refills"
        );

        for len in [0usize, 1, 2, 3, 4, 5, 7, 15, 16, 17, 127, 1025] {
            let mask = rng.next_mask();
            let original: Vec<u8> = (0..len)
                .map(|i| (i.wrapping_mul(31) & 0xff) as u8)
                .collect();
            let mut buf = original.clone();
            xor_mask_in_place(&mut buf, mask);
            let reference: Vec<u8> = original
                .iter()
                .enumerate()
                .map(|(i, b)| b ^ mask[i % 4])
                .collect();
            assert_eq!(buf, reference, "mismatch at len={len}");
            xor_mask_in_place(&mut buf, mask);
            assert_eq!(buf, original, "round-trip mismatch at len={len}");
        }
    }
}
