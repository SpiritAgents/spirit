/**
 * Minimal RFC 6455 WebSocket server over node:http — no third-party deps.
 *
 * Supports: text/binary messages with fragmentation, ping/pong, close
 * handshake, masked client frames (required), 16/64-bit extended lengths.
 * Server frames are never masked, per spec.
 */

import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import type { Socket } from "node:net";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export const OPCODE_CONTINUATION = 0x0;
export const OPCODE_TEXT = 0x1;
export const OPCODE_BINARY = 0x2;
export const OPCODE_CLOSE = 0x8;
export const OPCODE_PING = 0x9;
export const OPCODE_PONG = 0xa;

/** Reject frames advertising a payload larger than this (before inflation). */
export const MAX_FRAME_PAYLOAD_BYTES = 64 * 1024 * 1024;

/**
 * Default outbound write-buffer cap per connection. If a consumer falls more
 * than this far behind on reading, the connection is terminated cleanly so a
 * stalled client cannot grow daemon memory unboundedly.
 */
export const DEFAULT_MAX_BUFFERED_BYTES = 16 * 1024 * 1024;

const MAX_FRAME_HEADER_BYTES = 14;
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const UNMASK_WORD_THRESHOLD = 64;

function packMask32(m0: number, m1: number, m2: number, m3: number): number {
  return IS_LITTLE_ENDIAN
    ? (m0 | (m1 << 8) | (m2 << 16) | (m3 << 24)) >>> 0
    : ((m0 << 24) | (m1 << 16) | (m2 << 8) | m3) >>> 0;
}

export function computeAcceptKey(secWebSocketKey: string): string {
  return createHash("sha1")
    .update(secWebSocketKey + WS_GUID)
    .digest("base64");
}

function frameHeaderLength(payloadLength: number): number {
  if (payloadLength < 126) {
    return 2;
  }
  if (payloadLength <= 0xffff) {
    return 4;
  }
  return 10;
}

function writeFrameHeader(target: Buffer, opcode: number, length: number, fin: boolean): void {
  const firstByte = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
  target[0] = firstByte;
  if (length < 126) {
    target[1] = length;
  } else if (length <= 0xffff) {
    target[1] = 126;
    target.writeUInt16BE(length, 2);
  } else {
    target[1] = 127;
    target.writeBigUInt64BE(BigInt(length), 2);
  }
}

export function encodeFrame(opcode: number, payload: Buffer, fin = true): Buffer {
  const length = payload.length;
  const headerLength = frameHeaderLength(length);
  const frame = Buffer.allocUnsafe(headerLength + length);
  writeFrameHeader(frame, opcode, length, fin);
  payload.copy(frame, headerLength);
  return frame;
}

export function encodeTextFrame(text: string, fin = true): Buffer {
  const length = Buffer.byteLength(text, "utf8");
  const headerLength = frameHeaderLength(length);
  const frame = Buffer.allocUnsafe(headerLength + length);
  writeFrameHeader(frame, OPCODE_TEXT, length, fin);
  frame.write(text, headerLength, length, "utf8");
  return frame;
}

function unmaskBytesInto(
  src: Buffer,
  srcOffset: number,
  dst: Buffer,
  dstOffset: number,
  length: number,
  m0: number,
  m1: number,
  m2: number,
  m3: number,
): void {
  let i = 0;
  const limit = length - 3;
  for (; i < limit; i += 4) {
    dst[dstOffset + i] = src[srcOffset + i]! ^ m0;
    dst[dstOffset + i + 1] = src[srcOffset + i + 1]! ^ m1;
    dst[dstOffset + i + 2] = src[srcOffset + i + 2]! ^ m2;
    dst[dstOffset + i + 3] = src[srcOffset + i + 3]! ^ m3;
  }
  if (i < length) {
    dst[dstOffset + i] = src[srcOffset + i]! ^ m0;
    if (i + 1 < length) {
      dst[dstOffset + i + 1] = src[srcOffset + i + 1]! ^ m1;
      if (i + 2 < length) {
        dst[dstOffset + i + 2] = src[srcOffset + i + 2]! ^ m2;
      }
    }
  }
}

function unmaskInPlace(
  buf: Buffer,
  offset: number,
  length: number,
  m0: number,
  m1: number,
  m2: number,
  m3: number,
): void {
  if (length < UNMASK_WORD_THRESHOLD) {
    unmaskBytesInto(buf, offset, buf, offset, length, m0, m1, m2, m3);
    return;
  }
  const absStart = buf.byteOffset + offset;
  const lead = (4 - (absStart & 3)) & 3;
  let r0 = m0;
  let r1 = m1;
  let r2 = m2;
  let r3 = m3;
  if (lead > 0) {
    buf[offset] = buf[offset]! ^ m0;
    if (lead > 1) {
      buf[offset + 1] = buf[offset + 1]! ^ m1;
      if (lead > 2) {
        buf[offset + 2] = buf[offset + 2]! ^ m2;
        r0 = m3;
        r1 = m0;
        r2 = m1;
        r3 = m2;
      } else {
        r0 = m2;
        r1 = m3;
        r2 = m0;
        r3 = m1;
      }
    } else {
      r0 = m1;
      r1 = m2;
      r2 = m3;
      r3 = m0;
    }
  }
  const remaining = length - lead;
  const wordCount = remaining >>> 2;
  const mask32 = packMask32(r0, r1, r2, r3);
  const words = new Uint32Array(buf.buffer, absStart + lead, wordCount);
  for (let w = 0; w < wordCount; w += 1) {
    words[w] = words[w]! ^ mask32;
  }
  const tailOffset = offset + lead + (wordCount << 2);
  const tailLen = remaining & 3;
  if (tailLen > 0) {
    buf[tailOffset] = buf[tailOffset]! ^ r0;
    if (tailLen > 1) {
      buf[tailOffset + 1] = buf[tailOffset + 1]! ^ r1;
      if (tailLen > 2) {
        buf[tailOffset + 2] = buf[tailOffset + 2]! ^ r2;
      }
    }
  }
}

function unmaskInto(
  src: Buffer,
  srcOffset: number,
  dst: Buffer,
  dstOffset: number,
  length: number,
  m0: number,
  m1: number,
  m2: number,
  m3: number,
): void {
  if (length < UNMASK_WORD_THRESHOLD) {
    unmaskBytesInto(src, srcOffset, dst, dstOffset, length, m0, m1, m2, m3);
    return;
  }
  const srcAbs = src.byteOffset + srcOffset;
  const dstAbs = dst.byteOffset + dstOffset;
  if ((srcAbs & 3) !== (dstAbs & 3)) {
    // Different mod-4 alignments: native memcpy into dst, then aligned 32-bit in-place XOR.
    src.copy(dst, dstOffset, srcOffset, srcOffset + length);
    unmaskInPlace(dst, dstOffset, length, m0, m1, m2, m3);
    return;
  }
  const lead = (4 - (dstAbs & 3)) & 3;
  let r0 = m0;
  let r1 = m1;
  let r2 = m2;
  let r3 = m3;
  if (lead > 0) {
    dst[dstOffset] = src[srcOffset]! ^ m0;
    if (lead > 1) {
      dst[dstOffset + 1] = src[srcOffset + 1]! ^ m1;
      if (lead > 2) {
        dst[dstOffset + 2] = src[srcOffset + 2]! ^ m2;
        r0 = m3;
        r1 = m0;
        r2 = m1;
        r3 = m2;
      } else {
        r0 = m2;
        r1 = m3;
        r2 = m0;
        r3 = m1;
      }
    } else {
      r0 = m1;
      r1 = m2;
      r2 = m3;
      r3 = m0;
    }
  }
  const remaining = length - lead;
  const wordCount = remaining >>> 2;
  const mask32 = packMask32(r0, r1, r2, r3);
  const srcWords = new Uint32Array(src.buffer, srcAbs + lead, wordCount);
  const dstWords = new Uint32Array(dst.buffer, dstAbs + lead, wordCount);
  for (let w = 0; w < wordCount; w += 1) {
    dstWords[w] = srcWords[w]! ^ mask32;
  }
  const done = lead + (wordCount << 2);
  const tailLen = remaining & 3;
  if (tailLen > 0) {
    dst[dstOffset + done] = src[srcOffset + done]! ^ r0;
    if (tailLen > 1) {
      dst[dstOffset + done + 1] = src[srcOffset + done + 1]! ^ r1;
      if (tailLen > 2) {
        dst[dstOffset + done + 2] = src[srcOffset + done + 2]! ^ r2;
      }
    }
  }
}

export interface DecodedFrame {
  fin: boolean;
  opcode: number;
  payload: Buffer;
}

/**
 * Incremental frame parser backed by an O(N) chunk queue. Feed arbitrary socket
 * chunks; complete frames come out of `feed`. Protocol violations throw
 * `WebSocketProtocolError`.
 */
export class WebSocketFrameParser {
  private chunks: Buffer[] = [];
  private headIndex = 0;
  private headOffset = 0;
  private bufferedBytes = 0;
  private readonly headerScratch = Buffer.allocUnsafe(MAX_FRAME_HEADER_BYTES);

  feed(chunk: Buffer): DecodedFrame[] {
    if (chunk.length > 0) {
      this.chunks.push(chunk);
      this.bufferedBytes += chunk.length;
    }
    const frames: DecodedFrame[] = [];
    for (;;) {
      const frame = this.tryParseFrame();
      if (!frame) {
        return frames;
      }
      frames.push(frame);
    }
  }

  private peekHeader(bytesNeeded: number): { buf: Buffer; offset: number } {
    const headChunk = this.chunks[this.headIndex]!;
    if (headChunk.length - this.headOffset >= bytesNeeded) {
      return { buf: headChunk, offset: this.headOffset };
    }
    let remaining = bytesNeeded;
    let dest = 0;
    let idx = this.headIndex;
    let pos = this.headOffset;
    while (remaining > 0) {
      const chunk = this.chunks[idx]!;
      const avail = chunk.length - pos;
      const toCopy = avail < remaining ? avail : remaining;
      chunk.copy(this.headerScratch, dest, pos, pos + toCopy);
      dest += toCopy;
      remaining -= toCopy;
      idx += 1;
      pos = 0;
    }
    return { buf: this.headerScratch, offset: 0 };
  }

  private consume(count: number): void {
    let remaining = count;
    while (remaining > 0) {
      const chunk = this.chunks[this.headIndex]!;
      const avail = chunk.length - this.headOffset;
      if (remaining < avail) {
        this.headOffset += remaining;
        this.bufferedBytes -= remaining;
        break;
      }
      remaining -= avail;
      this.bufferedBytes -= avail;
      this.headIndex += 1;
      this.headOffset = 0;
    }
    this.compactChunks();
  }

  private readPayload(
    length: number,
    masked: boolean,
    m0: number,
    m1: number,
    m2: number,
    m3: number,
  ): Buffer {
    if (length === 0) {
      return Buffer.alloc(0);
    }
    const headChunk = this.chunks[this.headIndex]!;
    const headAvail = headChunk.length - this.headOffset;
    if (headAvail >= length) {
      const start = this.headOffset;
      const end = start + length;
      this.bufferedBytes -= length;
      if (headAvail === length) {
        this.headIndex += 1;
        this.headOffset = 0;
        this.compactChunks();
      } else {
        this.headOffset = end;
      }
      if (!masked) {
        return headChunk.subarray(start, end);
      }
      const payload = Buffer.allocUnsafe(length);
      unmaskInto(headChunk, start, payload, 0, length, m0, m1, m2, m3);
      return payload;
    }

    const payload = Buffer.allocUnsafe(length);
    let remaining = length;
    let dest = 0;
    while (remaining > 0) {
      const chunk = this.chunks[this.headIndex]!;
      const avail = chunk.length - this.headOffset;
      const toCopy = avail < remaining ? avail : remaining;
      if (masked) {
        const phase = dest & 3;
        if (phase === 0) {
          unmaskInto(chunk, this.headOffset, payload, dest, toCopy, m0, m1, m2, m3);
        } else if (phase === 1) {
          unmaskInto(chunk, this.headOffset, payload, dest, toCopy, m1, m2, m3, m0);
        } else if (phase === 2) {
          unmaskInto(chunk, this.headOffset, payload, dest, toCopy, m2, m3, m0, m1);
        } else {
          unmaskInto(chunk, this.headOffset, payload, dest, toCopy, m3, m0, m1, m2);
        }
      } else {
        chunk.copy(payload, dest, this.headOffset, this.headOffset + toCopy);
      }
      dest += toCopy;
      remaining -= toCopy;
      this.bufferedBytes -= toCopy;
      if (toCopy === avail) {
        this.headIndex += 1;
        this.headOffset = 0;
      } else {
        this.headOffset += toCopy;
      }
    }
    this.compactChunks();
    return payload;
  }

  private compactChunks(): void {
    if (this.bufferedBytes === 0) {
      this.chunks.length = 0;
      this.headIndex = 0;
      this.headOffset = 0;
      return;
    }
    if (this.headIndex > 0 && (this.headIndex >= 64 || this.headIndex * 2 >= this.chunks.length)) {
      this.chunks = this.chunks.slice(this.headIndex);
      this.headIndex = 0;
    }
  }

  private tryParseFrame(): DecodedFrame | null {
    const available = this.bufferedBytes;
    if (available < 2) {
      return null;
    }
    const headerBytes = available < MAX_FRAME_HEADER_BYTES ? available : MAX_FRAME_HEADER_BYTES;
    const { buf, offset: base } = this.peekHeader(headerBytes);
    const first = buf[base]!;
    const second = buf[base + 1]!;
    const fin = (first & 0x80) !== 0;
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let offset = 2;

    if (length === 126) {
      if (available < offset + 2) {
        return null;
      }
      length = buf.readUInt16BE(base + offset);
      offset += 2;
    } else if (length === 127) {
      if (available < offset + 8) {
        return null;
      }
      const bigLength = buf.readBigUInt64BE(base + offset);
      if (bigLength > BigInt(MAX_FRAME_PAYLOAD_BYTES)) {
        throw new WebSocketProtocolError(1009, "frame too large");
      }
      length = Number(bigLength);
      offset += 8;
    }
    if (length > MAX_FRAME_PAYLOAD_BYTES) {
      throw new WebSocketProtocolError(1009, "frame too large");
    }

    let m0 = 0;
    let m1 = 0;
    let m2 = 0;
    let m3 = 0;
    if (masked) {
      if (available < offset + 4) {
        return null;
      }
      m0 = buf[base + offset]!;
      m1 = buf[base + offset + 1]!;
      m2 = buf[base + offset + 2]!;
      m3 = buf[base + offset + 3]!;
      offset += 4;
    }

    if (available < offset + length) {
      return null;
    }
    this.consume(offset);
    const payload = this.readPayload(length, masked, m0, m1, m2, m3);
    return { fin, opcode, payload };
  }
}

export class WebSocketProtocolError extends Error {
  constructor(
    public readonly closeCode: number,
    message: string,
  ) {
    super(message);
    this.name = "WebSocketProtocolError";
  }
}

export interface WebSocketConnectionOptions {
  /**
   * Maximum outbound backlog, excluding one outstanding frame larger than
   * the budget. Defaults to {@link DEFAULT_MAX_BUFFERED_BYTES}.
   */
  maxBufferedBytes?: number;
}

/**
 * One upgraded WebSocket connection. Text messages arrive as strings;
 * binary as Buffers. Fragmented messages are reassembled.
 */
export class WebSocketConnection extends EventEmitter {
  private readonly parser = new WebSocketFrameParser();
  private readonly maxBufferedBytes: number;
  private oversizedWriteBytes = 0;
  private fragmentOpcode: number | null = null;
  private fragments: Buffer[] = [];
  private closeSent = false;
  private closed = false;

  constructor(
    private readonly socket: Socket,
    options?: WebSocketConnectionOptions,
  ) {
    super();
    this.maxBufferedBytes = options?.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES;
    if (typeof socket.setNoDelay === "function") {
      socket.setNoDelay(true);
    }
    socket.on("data", (chunk: Buffer) => this.handleData(chunk));
    socket.on("error", (err: Error) => this.emit("error", err));
    // Host SIGINT / process.exit often FIN without a WS close frame; the socket
    // stays in CLOSE_WAIT until we destroy it so 'close' can propagate.
    socket.on("end", () => {
      if (!this.closed) {
        socket.destroy();
      }
    });
    socket.on("close", () => {
      if (!this.closed) {
        this.closed = true;
        this.emit("close", 1006, "abnormal closure");
      }
    });
  }

  get bufferedBytes(): number {
    return this.socket.writableLength;
  }

  send(text: string): boolean {
    return this.writeMessage(text);
  }

  /**
   * Writes a pre-encoded RFC 6455 frame buffer directly to the socket without
   * re-encoding UTF-8 or framing headers. Returns false if the connection is
   * closed or was terminated for exceeding outbound backpressure limits.
   */
  sendEncodedFrame(frame: Buffer): boolean {
    return this.writeMessage(frame);
  }

  private writeMessage(message: string | Buffer): boolean {
    if (this.closed) {
      return false;
    }
    // Node counts the entire active write until it completes. A single archive
    // can exceed the budget even when the client is reading at full speed.
    const backlog = Math.max(0, this.socket.writableLength - this.oversizedWriteBytes);
    if (backlog > this.maxBufferedBytes) {
      this.terminateSlowConsumer();
      return false;
    }
    const frame = typeof message === "string" ? encodeTextFrame(message) : message;
    if (this.oversizedWriteBytes > 0 && backlog + frame.length > this.maxBufferedBytes) {
      this.terminateSlowConsumer();
      return false;
    }
    if (frame.length > this.maxBufferedBytes) {
      this.oversizedWriteBytes = frame.length;
      this.socket.write(frame, () => {
        this.oversizedWriteBytes = 0;
      });
    } else {
      this.socket.write(frame);
    }
    return true;
  }

  private terminateSlowConsumer(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.closeSent = true;
    this.socket.destroy();
    this.emit("close", 1008, "slow consumer backpressure limit exceeded");
  }

  ping(payload: Buffer = Buffer.alloc(0)): void {
    if (this.closed) {
      return;
    }
    this.socket.write(encodeFrame(OPCODE_PING, payload));
  }

  close(code = 1000, reason = ""): void {
    if (this.closed) {
      return;
    }
    if (!this.closeSent) {
      this.closeSent = true;
      const reasonBuffer = Buffer.from(reason, "utf8");
      const payload = Buffer.alloc(2 + reasonBuffer.length);
      payload.writeUInt16BE(code, 0);
      reasonBuffer.copy(payload, 2);
      this.socket.write(encodeFrame(OPCODE_CLOSE, payload));
    }
    this.socket.end();
  }

  private handleData(chunk: Buffer): void {
    let frames: DecodedFrame[];
    try {
      frames = this.parser.feed(chunk);
    } catch (err) {
      if (err instanceof WebSocketProtocolError) {
        this.close(err.closeCode, err.message);
        return;
      }
      throw err;
    }
    for (const frame of frames) {
      this.handleFrame(frame);
      if (this.closed) {
        return;
      }
    }
  }

  private handleFrame(frame: DecodedFrame): void {
    switch (frame.opcode) {
      case OPCODE_TEXT:
      case OPCODE_BINARY:
        if (this.fragmentOpcode !== null) {
          this.close(1002, "new message before finishing continuation");
          return;
        }
        if (frame.fin) {
          this.emitMessage(frame.opcode, frame.payload);
        } else {
          this.fragmentOpcode = frame.opcode;
          this.fragments = [frame.payload];
        }
        return;
      case OPCODE_CONTINUATION: {
        if (this.fragmentOpcode === null) {
          this.close(1002, "unexpected continuation frame");
          return;
        }
        this.fragments.push(frame.payload);
        if (frame.fin) {
          const opcode = this.fragmentOpcode;
          const payload = Buffer.concat(this.fragments);
          this.fragmentOpcode = null;
          this.fragments = [];
          this.emitMessage(opcode, payload);
        }
        return;
      }
      case OPCODE_PING:
        if (!this.closed) {
          this.socket.write(encodeFrame(OPCODE_PONG, frame.payload));
        }
        return;
      case OPCODE_PONG:
        return;
      case OPCODE_CLOSE: {
        const code = frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1000;
        const reason = frame.payload.length > 2 ? frame.payload.subarray(2).toString("utf8") : "";
        if (!this.closeSent) {
          this.closeSent = true;
          this.socket.write(encodeFrame(OPCODE_CLOSE, frame.payload));
        }
        this.closed = true;
        this.socket.end();
        this.emit("close", code, reason);
        return;
      }
      default:
        this.close(1002, `unsupported opcode ${frame.opcode}`);
    }
  }

  private emitMessage(opcode: number, payload: Buffer): void {
    if (opcode === OPCODE_TEXT) {
      this.emit("message", payload.toString("utf8"));
    } else {
      this.emit("message", payload);
    }
  }
}

export function isWebSocketUpgrade(req: IncomingMessage): boolean {
  const upgrade = req.headers["upgrade"];
  return typeof upgrade === "string" && upgrade.toLowerCase() === "websocket";
}

/**
 * Completes the RFC 6455 opening handshake on an `upgrade` request.
 * Returns null (after writing a 400 response) when headers are invalid.
 */
export function acceptUpgrade(
  req: IncomingMessage,
  socket: Socket,
  options?: WebSocketConnectionOptions,
): WebSocketConnection | null {
  const key = req.headers["sec-websocket-key"];
  if (typeof key !== "string" || key.length === 0) {
    socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
    socket.destroy();
    return null;
  }
  const accept = computeAcceptKey(key);
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n` +
      "\r\n",
  );
  return new WebSocketConnection(socket, options);
}

export function rejectUpgrade(socket: Socket, status: number, statusText: string): void {
  socket.write(`HTTP/1.1 ${status} ${statusText}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}
