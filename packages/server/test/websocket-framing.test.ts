import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Socket } from "node:net";
import { describe, it } from "vitest";

import {
  MAX_FRAME_PAYLOAD_BYTES,
  OPCODE_BINARY,
  OPCODE_PING,
  OPCODE_TEXT,
  WebSocketConnection,
  WebSocketFrameParser,
  WebSocketProtocolError,
  computeAcceptKey,
  encodeFrame,
  encodeTextFrame,
} from "../src/ws/websocket-server.js";

function maskFrame(frame: Buffer, maskingKey: Buffer): Buffer {
  // Re-encode a client-style masked frame for any payload length (7/16/64-bit).
  const second = frame[1]! & 0x7f;
  let headerEnd = 2;
  if (second === 126) {
    headerEnd = 4;
  } else if (second === 127) {
    headerEnd = 10;
  }
  const header = Buffer.from(frame.subarray(0, headerEnd));
  header[1] = header[1]! | 0x80;
  const payload = frame.subarray(headerEnd);
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i += 1) {
    masked[i] = payload[i]! ^ maskingKey[i % 4]!;
  }
  return Buffer.concat([header, maskingKey, masked]);
}

class MockSocket extends EventEmitter {
  writableLength = 0;
  destroyed = false;
  ended = false;
  readonly writes: Buffer[] = [];

  write(chunk: Buffer): boolean {
    this.writes.push(chunk);
    return true;
  }

  end(): this {
    this.ended = true;
    return this;
  }

  destroy(): this {
    this.destroyed = true;
    return this;
  }
}

describe("computeAcceptKey", () => {
  it("matches the RFC 6455 example", () => {
    assert.equal(computeAcceptKey("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
  });
});

describe("encodeFrame", () => {
  it("encodes 16-bit extended lengths", () => {
    const payload = Buffer.alloc(300, 0x61);
    const frame = encodeFrame(OPCODE_TEXT, payload);
    assert.equal(frame[1], 126);
    assert.equal(frame.readUInt16BE(2), 300);
    assert.equal(frame.length, 4 + 300);
  });

  it("encodes 64-bit extended lengths", () => {
    const payload = Buffer.alloc(70_000, 0x62);
    const frame = encodeFrame(OPCODE_BINARY, payload);
    assert.equal(frame[1], 127);
    assert.equal(frame.readBigUInt64BE(2), 70_000n);
    assert.equal(frame.length, 10 + 70_000);
  });

  it("marks non-final fragments", () => {
    const frame = encodeFrame(OPCODE_TEXT, Buffer.from("x"), false);
    assert.equal(frame[0]! & 0x80, 0);
  });
});

describe("WebSocketFrameParser", () => {
  it("parses a masked client text frame", () => {
    const parser = new WebSocketFrameParser();
    const wire = maskFrame(
      encodeFrame(OPCODE_TEXT, Buffer.from("hello")),
      Buffer.from([1, 2, 3, 4]),
    );
    const frames = parser.feed(wire);
    assert.equal(frames.length, 1);
    assert.equal(frames[0]!.opcode, OPCODE_TEXT);
    assert.equal(frames[0]!.fin, true);
    assert.equal(frames[0]!.payload.toString(), "hello");
  });

  it("waits for more bytes on partial frames", () => {
    const parser = new WebSocketFrameParser();
    const wire = maskFrame(
      encodeFrame(OPCODE_TEXT, Buffer.from("hello")),
      Buffer.from([9, 9, 9, 9]),
    );
    assert.deepEqual(parser.feed(wire.subarray(0, 3)), []);
    const frames = parser.feed(wire.subarray(3));
    assert.equal(frames.length, 1);
    assert.equal(frames[0]!.payload.toString(), "hello");
  });

  it("parses multiple frames from one chunk", () => {
    const parser = new WebSocketFrameParser();
    const a = maskFrame(encodeFrame(OPCODE_TEXT, Buffer.from("a")), Buffer.from([1, 1, 1, 1]));
    const b = maskFrame(encodeFrame(OPCODE_PING, Buffer.from("b")), Buffer.from([2, 2, 2, 2]));
    const frames = parser.feed(Buffer.concat([a, b]));
    assert.equal(frames.length, 2);
    assert.equal(frames[0]!.opcode, OPCODE_TEXT);
    assert.equal(frames[1]!.opcode, OPCODE_PING);
  });

  it("rejects frames beyond the size cap", () => {
    const parser = new WebSocketFrameParser();
    const header = Buffer.alloc(10);
    header[0] = 0x80 | OPCODE_BINARY;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(MAX_FRAME_PAYLOAD_BYTES + 1), 2);
    assert.throws(() => parser.feed(header), WebSocketProtocolError);
  });

  it("parses partial headers split 1 byte at a time across chunk boundaries", () => {
    const parser = new WebSocketFrameParser();
    const payload = Buffer.from("x".repeat(300), "utf8");
    const wire = maskFrame(
      encodeFrame(OPCODE_TEXT, payload),
      Buffer.from([0x12, 0x34, 0x56, 0x78]),
    );
    const collected = [];
    for (let i = 0; i < wire.length; i += 1) {
      // Interleave empty chunks to ensure zero-length buffers are ignored cleanly.
      if (i % 7 === 0) {
        assert.deepEqual(parser.feed(Buffer.alloc(0)), []);
      }
      collected.push(...parser.feed(wire.subarray(i, i + 1)));
    }
    assert.equal(collected.length, 1);
    assert.equal(collected[0]!.opcode, OPCODE_TEXT);
    assert.equal(collected[0]!.fin, true);
    assert.ok(collected[0]!.payload.equals(payload));
  });

  it("parses 64-bit extended header and masking key split across chunk boundaries", () => {
    const parser = new WebSocketFrameParser();
    const payload = Buffer.alloc(70_005);
    for (let i = 0; i < payload.length; i += 1) {
      payload[i] = i & 0xff;
    }
    const wire = maskFrame(
      encodeFrame(OPCODE_BINARY, payload),
      Buffer.from([0xaa, 0xbb, 0xcc, 0xdd]),
    );
    // Header is 2 + 8 + 4 = 14 bytes; split inside base header, 64-bit length, and masking key.
    assert.deepEqual(parser.feed(wire.subarray(0, 1)), []);
    assert.deepEqual(parser.feed(wire.subarray(1, 5)), []);
    assert.deepEqual(parser.feed(wire.subarray(5, 12)), []);
    assert.deepEqual(parser.feed(wire.subarray(12, 1000)), []);
    const frames = parser.feed(wire.subarray(1000));
    assert.equal(frames.length, 1);
    assert.equal(frames[0]!.opcode, OPCODE_BINARY);
    assert.ok(frames[0]!.payload.equals(payload));
  });

  it("parses multiple frames spanning arbitrary chunk boundaries with unmasked and masked payloads", () => {
    const parser = new WebSocketFrameParser();
    const unmasked = encodeFrame(OPCODE_TEXT, Buffer.from("first-unmasked"));
    const masked = maskFrame(
      encodeFrame(OPCODE_TEXT, Buffer.from("second-masked")),
      Buffer.from([7, 8, 9, 10]),
    );
    const empty = maskFrame(encodeFrame(OPCODE_PING, Buffer.alloc(0)), Buffer.from([1, 2, 3, 4]));
    const combined = Buffer.concat([unmasked, masked, empty]);

    // Split mid-second-frame
    const cut = unmasked.length + 5;
    const firstBatch = parser.feed(combined.subarray(0, cut));
    assert.equal(firstBatch.length, 1);
    assert.equal(firstBatch[0]!.payload.toString("utf8"), "first-unmasked");

    const secondBatch = parser.feed(combined.subarray(cut));
    assert.equal(secondBatch.length, 2);
    assert.equal(secondBatch[0]!.payload.toString("utf8"), "second-masked");
    assert.equal(secondBatch[1]!.opcode, OPCODE_PING);
    assert.equal(secondBatch[1]!.payload.length, 0);
  });

  it("parses a 2MB frame arriving in 4KB chunks linearly in O(N)", () => {
    const parser = new WebSocketFrameParser();
    const payload = Buffer.alloc(2 * 1024 * 1024);
    for (let i = 0; i < payload.length; i += 4096) {
      payload[i] = (i / 4096) & 0xff;
    }
    const wire = maskFrame(
      encodeFrame(OPCODE_BINARY, payload),
      Buffer.from([0xde, 0xad, 0xbe, 0xef]),
    );
    const chunks: Buffer[] = [];
    for (let offset = 0; offset < wire.length; offset += 4096) {
      chunks.push(wire.subarray(offset, Math.min(wire.length, offset + 4096)));
    }

    const collected = [];
    for (const chunk of chunks) {
      collected.push(...parser.feed(chunk));
    }
    assert.equal(collected.length, 1);
    assert.equal(collected[0]!.opcode, OPCODE_BINARY);
    assert.ok(collected[0]!.payload.equals(payload));
  });

  it("compacts consumed chunks after completing a frame followed by a split header or mid-chunk payload", () => {
    const parser = new WebSocketFrameParser();
    const internal = parser as unknown as { chunks: Buffer[]; headIndex: number };

    // Feed 80 sequential frames where each chunk carries a complete frame + 1 byte of the next
    // header, forcing the consume() loop to exit on the incomplete trailing header.
    const nextByteMask = Buffer.from([1, 2, 3, 4]);
    let leftover: Buffer = Buffer.alloc(0);
    for (let i = 0; i < 80; i += 1) {
      const frame = maskFrame(encodeFrame(OPCODE_TEXT, Buffer.from(`msg-${i}`)), nextByteMask);
      const nextFrame = maskFrame(encodeFrame(OPCODE_TEXT, Buffer.from(`pad-${i}`)), nextByteMask);
      const chunk = Buffer.concat([leftover, frame, nextFrame.subarray(0, 1)]);
      leftover = nextFrame.subarray(1);
      const parsed = parser.feed(chunk);
      assert.equal(parsed.length, i === 0 ? 1 : 2);
    }
    // Consume the final leftover bytes and verify internal chunk array was compacted.
    const tail = parser.feed(leftover);
    assert.equal(tail.length, 1);
    assert.ok(
      internal.chunks.length <= 16,
      `Expected consumed chunks to compact, got chunks.length=${internal.chunks.length}`,
    );
  });
});

describe("encodeTextFrame", () => {
  it("matches encodeFrame(OPCODE_TEXT, utf8) across 7-bit, 16-bit, and 64-bit lengths", () => {
    for (const sample of ["hello 🌍", "a".repeat(300), "é".repeat(40_000)]) {
      assert.ok(
        encodeTextFrame(sample).equals(encodeFrame(OPCODE_TEXT, Buffer.from(sample, "utf8"))),
      );
    }
  });
});

describe("WebSocketConnection", () => {
  it("broadcasts a pre-encoded frame buffer directly to multiple connections", () => {
    const sockA = new MockSocket();
    const sockB = new MockSocket();
    const connA = new WebSocketConnection(sockA as unknown as Socket);
    const connB = new WebSocketConnection(sockB as unknown as Socket);

    const encoded = encodeTextFrame(JSON.stringify({ jsonrpc: "2.0", method: "test.event" }));
    assert.equal(connA.sendEncodedFrame(encoded), true);
    assert.equal(connB.sendEncodedFrame(encoded), true);

    assert.equal(sockA.writes.length, 1);
    assert.equal(sockB.writes.length, 1);
    // Exact shared Buffer instance is written without copying/re-encoding.
    assert.equal(sockA.writes[0], encoded);
    assert.equal(sockB.writes[0], encoded);
  });

  it("allows an oversized single RPC response on an idle socket without silently dropping it", () => {
    const sock = new MockSocket();
    const conn = new WebSocketConnection(sock as unknown as Socket, { maxBufferedBytes: 64 });

    const largeRpcResponse = JSON.stringify({ id: 1, result: "r".repeat(512) });
    assert.equal(conn.send(largeRpcResponse), true);
    assert.equal(sock.writes.length, 1);
    assert.equal(sock.destroyed, false);
  });

  it("terminates stalled slow consumers cleanly when writableLength exceeds maxBufferedBytes", () => {
    const sock = new MockSocket();
    const conn = new WebSocketConnection(sock as unknown as Socket, { maxBufferedBytes: 1024 });
    const closes: Array<{ code: number; reason: string }> = [];
    conn.on("close", (code: number, reason: string) => {
      closes.push({ code, reason });
    });

    // At the cap: still allowed.
    sock.writableLength = 1024;
    const frame = encodeTextFrame("ok");
    assert.equal(conn.sendEncodedFrame(frame), true);
    assert.equal(sock.writes.length, 1);
    assert.equal(sock.destroyed, false);

    // Beyond the cap: rejected, socket destroyed, close emitted once with code 1008.
    sock.writableLength = 1025;
    assert.equal(conn.sendEncodedFrame(frame), false);
    assert.equal(sock.writes.length, 1);
    assert.equal(sock.destroyed, true);
    assert.equal(closes.length, 1);
    assert.equal(closes[0]!.code, 1008);

    // Subsequent writes and underlying socket close must be no-ops.
    assert.equal(conn.send("after-close"), false);
    sock.emit("close");
    assert.equal(closes.length, 1);
  });
});
