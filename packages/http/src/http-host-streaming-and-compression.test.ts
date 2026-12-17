import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { createInterface } from "node:readline";
import { buffer } from "node:stream/consumers";
import { brotliDecompressSync, createGunzip, gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, test } from "vitest";

import { createDesktopHttpHost } from "./http-host.js";

function makeSnapshot(revision: number, tailContent: string) {
  return {
    sessionListRevision: 1,
    activeSession: { sessionId: "sess-1" },
    conversation: {
      revision,
      messages: [
        { id: "m-1", role: "user", content: "Prompt" },
        { id: "m-2", role: "assistant", content: tailContent, streaming: true },
      ],
    },
  };
}

describe("HTTP streaming and response compression", () => {
  const host = createDesktopHttpHost({
    host: "127.0.0.1",
    port: 0,
    invokeHostCommand: async () => makeSnapshot(1, "hello world ".repeat(500)),
    subscribeHostUpdates(listener) {
      listener(makeSnapshot(1, "initial"));
      listener(makeSnapshot(2, "initial + token"));
      return () => {};
    },
    auth: {
      requestAccess: async () => ({
        code: "OK",
        device: { id: "dev-1", name: "Test", createdAt: new Date().toISOString() },
      }),
    },
    logger: { log() {}, error() {} },
  });
  beforeAll(async () => {
    await host.start();
  });
  afterAll(async () => {
    await host.stop();
  });

  async function request(path: string, method: string, encoding?: string) {
    const req = http.request({
      hostname: "127.0.0.1",
      port: host.getState().port,
      path,
      method,
      headers: {
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
        ...(encoding ? { "Accept-Encoding": encoding } : {}),
      },
    });
    req.end(method === "POST" ? "{}" : undefined);
    const [response] = (await once(req, "response")) as [http.IncomingMessage];
    assert.equal(response.statusCode, 200);
    return response;
  }

  test("negotiates brotli and gzip while preserving the JSON response", async () => {
    const plain = await request("/api/poll", "POST");
    assert.equal(plain.headers["content-encoding"], undefined);
    const body = await buffer(plain);
    for (const [accept, encoding, decompress] of [
      ["gzip, br", "br", brotliDecompressSync],
      ["gzip, br;q=0", "gzip", gunzipSync],
    ] as const) {
      const response = await request("/api/poll", "POST", accept);
      assert.equal(response.headers["content-encoding"], encoding);
      assert.match(String(response.headers.vary), /Accept-Encoding/i);
      const compressed = await buffer(response);
      assert.ok(compressed.length < body.length / 4);
      assert.deepEqual(decompress(compressed), body);
    }
  });

  test("streams a full snapshot and a conversation delta over gzip", async () => {
    const response = await request("/api/events", "GET", "gzip");
    try {
      assert.equal(response.headers["content-encoding"], "gzip");
      const lines = createInterface({ input: response.pipe(createGunzip()) });
      const received = [];
      for await (const line of lines) {
        if (line.trim()) received.push(JSON.parse(line));
        if (received.length === 2) break;
      }
      const [full, delta] = received;
      assert.equal(full.kind, "full");
      assert.equal(full.seq, 1);
      assert.equal(delta.kind, "conversation-delta");
      assert.equal(delta.seq, 2);
      assert.equal(delta.baseRevision, 1);
      assert.equal(delta.revision, 2);
      assert.equal(delta.fromIndex, 1);
      assert.deepEqual(delta.tailMessages, []);
      assert.deepEqual(delta.tailAppend, { index: 1, messageId: "m-2", contentDelta: " + token" });
    } finally {
      response.destroy();
    }
  });
});
