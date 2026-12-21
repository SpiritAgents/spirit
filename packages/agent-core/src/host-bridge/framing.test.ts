import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { PassThrough } from "node:stream";
import { test } from "vitest";

import { JsonRpcPeer } from "./framing.js";

function encodeFrame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "utf8");
  return Buffer.concat([header, body]);
}

test("JsonRpcPeer handles 1-byte chunks, split CRLF headers, and multi-byte UTF-8 boundaries", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const peer = new JsonRpcPeer(input, output);
  const received: unknown[] = [];

  let done!: () => void;
  const allReceived = new Promise<void>((resolve) => {
    done = resolve;
  });

  peer.on("echo", (params) => {
    received.push(params);
    if (received.length === 2) {
      done();
    }
  });
  peer.start();

  const frame1 = encodeFrame({ jsonrpc: "2.0", method: "echo", params: { text: "hello 🚀 汉字" } });
  const frame2 = encodeFrame({
    jsonrpc: "2.0",
    method: "echo",
    params: { text: "second\r\n\r\nbody" },
  });
  const stream = Buffer.concat([frame1, frame2]);

  for (let i = 0; i < stream.length; i += 1) {
    input.write(stream.subarray(i, i + 1));
  }
  await allReceived;
  assert.deepEqual(received, [{ text: "hello 🚀 汉字" }, { text: "second\r\n\r\nbody" }]);
  input.end();
  output.end();
});

test("JsonRpcPeer decodes multiple messages in a single chunk and large multi-chunk frames", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const peer = new JsonRpcPeer(input, output);
  const received: string[] = [];

  let done!: () => void;
  const allReceived = new Promise<void>((resolve) => {
    done = resolve;
  });

  peer.on("item", (params) => {
    received.push((params as { value: string }).value);
    if (received.length === 3) {
      done();
    }
  });
  peer.start();

  // Two small messages delivered together in one chunk.
  input.write(
    Buffer.concat([
      encodeFrame({ jsonrpc: "2.0", method: "item", params: { value: "a" } }),
      encodeFrame({ jsonrpc: "2.0", method: "item", params: { value: "b" } }),
    ]),
  );

  // One large message split across many 4 KiB chunks.
  const largeValue = "z".repeat(256 * 1024);
  const largeFrame = encodeFrame({ jsonrpc: "2.0", method: "item", params: { value: largeValue } });
  for (let off = 0; off < largeFrame.length; off += 4096) {
    input.write(largeFrame.subarray(off, Math.min(off + 4096, largeFrame.length)));
  }

  await allReceived;
  assert.deepEqual(received, ["a", "b", largeValue]);
  input.end();
  output.end();
});

test("JsonRpcPeer handles request/response round-trips over linked streams", async () => {
  const clientToServer = new PassThrough();
  const serverToClient = new PassThrough();
  const client = new JsonRpcPeer(serverToClient, clientToServer);
  const server = new JsonRpcPeer(clientToServer, serverToClient);

  server.on("add", (params) => {
    const { a, b } = params as { a: number; b: number };
    return a + b;
  });
  client.start();
  server.start();

  const sum = await client.call<number>("add", { a: 19, b: 23 });
  assert.equal(sum, 42);

  clientToServer.end();
  serverToClient.end();
});
