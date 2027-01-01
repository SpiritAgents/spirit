import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { buffer } from "node:stream/consumers";
import { brotliDecompressSync, createGunzip, gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, test } from "vitest";

import { handleEventsStreamRequest, type SharedEventDeltaCache } from "./events-stream.js";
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

  test("handles concurrent async brotli and gzip JSON responses cleanly", async () => {
    const plainRes = await request("/api/poll", "POST");
    const expected = await buffer(plainRes);
    const responses = await Promise.all([
      request("/api/poll", "POST", "br"),
      request("/api/poll", "POST", "gzip"),
      request("/api/poll", "POST", "br"),
      request("/api/poll", "POST", "gzip"),
    ]);
    const bodies = await Promise.all(responses.map((res) => buffer(res)));
    assert.deepEqual(brotliDecompressSync(bodies[0]!), expected);
    assert.deepEqual(gunzipSync(bodies[1]!), expected);
    assert.deepEqual(brotliDecompressSync(bodies[2]!), expected);
    assert.deepEqual(gunzipSync(bodies[3]!), expected);
  });
});

describe("Static asset caching, ETag/304, and Cache-Control", () => {
  let staticRoot: string;
  let host: ReturnType<typeof createDesktopHttpHost>;
  let port: number;

  beforeAll(async () => {
    staticRoot = await mkdtemp(path.join(os.tmpdir(), "spirit-http-static-cache-"));
    const assetsDir = path.join(staticRoot, "assets");
    await mkdir(assetsDir, { recursive: true });
    await writeFile(
      path.join(staticRoot, "index.html"),
      "<!doctype html><html><body>index-v1</body></html>",
      "utf8",
    );
    await writeFile(
      path.join(assetsDir, "bundle-Ab12Cd34.js"),
      `export const payload = "${"a".repeat(4096)}";\n`,
      "utf8",
    );
    await writeFile(
      path.join(assetsDir, "logo.svg"),
      `<svg xmlns="http://www.w3.org/2000/svg">${"<g/>".repeat(400)}</svg>`,
      "utf8",
    );
    await writeFile(
      path.join(assetsDir, "dmg-background.svg"),
      `<svg xmlns="http://www.w3.org/2000/svg">${"<g/>".repeat(400)}</svg>`,
      "utf8",
    );
    await writeFile(path.join(assetsDir, "KaTeX_Main-BoldItalic.woff2"), Buffer.alloc(2048, 0x41));
    await writeFile(
      path.join(assetsDir, "pullRequests-Ll2-GSWL.js"),
      `export const hashedWithHyphen = "${"b".repeat(2048)}";\n`,
      "utf8",
    );

    host = createDesktopHttpHost({
      host: "127.0.0.1",
      port: 0,
      static: { root: staticRoot },
      invokeHostCommand: async () => ({ ok: true }),
      auth: {
        requestAccess: async () => ({
          code: "OK",
          device: { id: "dev-1", name: "Test", createdAt: new Date().toISOString() },
        }),
      },
      logger: { log() {}, error() {} },
    });
    const state = await host.start();
    port = state.port;
  });

  afterAll(async () => {
    await host.stop();
    await rm(staticRoot, { recursive: true, force: true });
  });

  async function fetchStatic(
    urlPath: string,
    headers: Record<string, string> = {},
    method = "GET",
  ) {
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      path: urlPath,
      method,
      headers,
    });
    req.end();
    const [response] = (await once(req, "response")) as [http.IncomingMessage];
    const body = await buffer(response);
    return { statusCode: response.statusCode, headers: response.headers, body };
  }

  test("serves immutable Cache-Control, ETag, pre-compressed br/gzip, and 304 on If-None-Match", async () => {
    const first = await fetchStatic("/assets/bundle-Ab12Cd34.js", { "Accept-Encoding": "br" });
    assert.equal(first.statusCode, 200);
    assert.equal(first.headers["content-encoding"], "br");
    assert.equal(first.headers["cache-control"], "public, max-age=31536000, immutable");
    assert.match(String(first.headers.vary), /Accept-Encoding/i);
    const etag = first.headers.etag;
    assert.ok(etag && etag.startsWith('W/"'));
    assert.ok(brotliDecompressSync(first.body).toString("utf8").includes("export const payload"));

    const notModified = await fetchStatic("/assets/bundle-Ab12Cd34.js", {
      "Accept-Encoding": "br",
      "If-None-Match": etag,
    });
    assert.equal(notModified.statusCode, 304);
    assert.equal(notModified.body.length, 0);
    assert.equal(notModified.headers.etag, etag);
    assert.equal(notModified.headers["cache-control"], "public, max-age=31536000, immutable");

    // Weak comparison matches strong form in a comma-separated If-None-Match list.
    const strongForm = etag.slice(2);
    const listMatch = await fetchStatic("/assets/bundle-Ab12Cd34.js", {
      "If-None-Match": `"other-tag", ${strongForm}`,
    });
    assert.equal(listMatch.statusCode, 304);

    // HEAD returns headers with empty body.
    const headRes = await fetchStatic(
      "/assets/bundle-Ab12Cd34.js",
      { "Accept-Encoding": "gzip" },
      "HEAD",
    );
    assert.equal(headRes.statusCode, 200);
    assert.equal(headRes.headers["content-encoding"], "gzip");
    assert.equal(headRes.body.length, 0);
    assert.ok(Number(headRes.headers["content-length"]) > 0);
  });

  test("keeps no-cache for index.html, unhashed assets, and SPA fallbacks under /assets/", async () => {
    const indexRes = await fetchStatic("/");
    assert.equal(indexRes.statusCode, 200);
    assert.equal(indexRes.headers["cache-control"], "no-cache");
    assert.ok(indexRes.headers.etag);

    const index304 = await fetchStatic("/", { "If-None-Match": indexRes.headers.etag! });
    assert.equal(index304.statusCode, 304);

    // Unhashed assets under /assets/ (including kebab/PascalCase names) must not be marked immutable.
    for (const unhashedPath of [
      "/assets/logo.svg",
      "/assets/dmg-background.svg",
      "/assets/KaTeX_Main-BoldItalic.woff2",
    ]) {
      const res = await fetchStatic(unhashedPath, { "Accept-Encoding": "gzip" });
      assert.equal(res.statusCode, 200, unhashedPath);
      assert.equal(res.headers["cache-control"], "no-cache", unhashedPath);
    }

    // Hashed Vite chunks containing a hyphen inside the 8-char base64url hash still get immutable.
    const hyphenHashRes = await fetchStatic("/assets/pullRequests-Ll2-GSWL.js", {
      "Accept-Encoding": "br",
    });
    assert.equal(hyphenHashRes.statusCode, 200);
    assert.equal(hyphenHashRes.headers["cache-control"], "public, max-age=31536000, immutable");

    // Missing /assets/* route falling back to index.html must NEVER receive immutable caching.
    const spaFallback = await fetchStatic("/assets/missing-Ab12Cd34.js");
    assert.equal(spaFallback.statusCode, 200);
    assert.equal(spaFallback.headers["cache-control"], "no-cache");
    assert.ok(spaFallback.body.toString("utf8").includes("index-v1"));
  });

  test("invalidates cached static response when file changes on disk", async () => {
    const before = await fetchStatic("/index.html");
    assert.equal(before.statusCode, 200);
    assert.ok(before.body.toString("utf8").includes("index-v1"));

    await writeFile(
      path.join(staticRoot, "index.html"),
      "<!doctype html><html><body>index-v2-updated-content</body></html>",
      "utf8",
    );

    const after = await fetchStatic("/index.html", { "If-None-Match": before.headers.etag! });
    assert.equal(after.statusCode, 200);
    assert.notEqual(after.headers.etag, before.headers.etag);
    assert.ok(after.body.toString("utf8").includes("index-v2-updated-content"));
  });
});

describe("NDJSON events stream shared delta serialization and slow-consumer eviction", () => {
  test("keeps page cursors and sandbox URLs independent across a shared full update", async () => {
    const send: Array<(snapshot: unknown) => void> = [];
    const sharedDeltaCache: SharedEventDeltaCache = new WeakMap();
    const sandboxUrl = "http://127.0.0.1:9000";
    const view = { sessionId: "sess-1", paneSessionIds: [] };
    const server = http.createServer((request, response) => {
      const id = request.url!.slice(1);
      const index = Number(id);
      const page = { pageId: id, windowId: id, revision: index + 1, view: { ...view } };
      void handleEventsStreamRequest({
        request,
        response,
        deviceId: `device-${id}`,
        auth: {},
        page,
        openPage: async (_, listener) => {
          send[index] = (snapshot) =>
            listener.send({ snapshot, view: page.view, revision: page.revision });
          return () => {};
        },
        sandboxUrl: index === 2 ? undefined : sandboxUrl,
        sharedDeltaCache,
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const readers = await Promise.all(
        [0, 1, 2].map(async (index) => {
          const req = http.get({ hostname: "127.0.0.1", port, path: `/${index}` });
          const [input] = (await once(req, "response")) as [http.IncomingMessage];
          const reader = createInterface({ input })[Symbol.asyncIterator]();
          assert.equal((await reader.next()).value, "");
          return async () => {
            const line = await reader.next();
            assert.ok(!line.done);
            return JSON.parse(line.value);
          };
        }),
      );
      send[0](makeSnapshot(0, ""));
      await readers[0]();
      const initial = makeSnapshot(1, "initial");
      const renamed = {
        ...makeSnapshot(2, 'a\n"message"'),
        activeSession: { sessionId: "sess-1", displayName: "Renamed" },
      };
      const next = { ...makeSnapshot(3, "reply"), activeSession: renamed.activeSession };
      for (const snapshot of [initial, renamed, next]) {
        for (const push of send) push(snapshot);
      }
      for (const [index, read] of readers.entries()) {
        const seq = index === 0 ? 3 : 2;
        await read();
        assert.deepEqual(await read(), {
          kind: "full",
          seq,
          page: { revision: index + 1, view },
          snapshot: index === 2 ? renamed : { ...renamed, mcpAppSandboxUrl: sandboxUrl },
        });
        const delta = await read();
        assert.equal(delta.kind, "conversation-delta");
        assert.equal(delta.seq, seq + 1);
        assert.equal(delta.baseRevision, 2);
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test("shares pre-serialized delta JSON across clients with independent seq numbers and evicts stalled consumers", async () => {
    const listeners = new Set<(snapshot: unknown) => void>();
    const connectionEvents: Array<{ deviceId: string; connected: boolean }> = [];
    const sharedDeltaCache: SharedEventDeltaCache = new WeakMap();
    let slowStreamResolved = false;
    let slowServerResponse: http.ServerResponse | undefined;

    const server = http.createServer((request, response) => {
      const isSlow = request.headers["x-device-id"] === "slow";
      if (isSlow) {
        slowServerResponse = response;
      }
      const done = handleEventsStreamRequest({
        request,
        response,
        deviceId: isSlow ? "dev-slow" : "dev-fast",
        auth: {
          onConnectionChanged: async (event) => {
            connectionEvents.push({ deviceId: event.deviceId, connected: event.connected });
            return { active: true };
          },
        },
        subscribeHostUpdates: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        sharedDeltaCache,
        maxBufferedBytes: 128 * 1024,
      });
      if (isSlow) {
        void done.then(() => {
          slowStreamResolved = true;
        });
      }
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    const fastReq = http.request({
      hostname: "127.0.0.1",
      port,
      path: "/api/events",
      headers: { "Accept-Encoding": "gzip", "x-device-id": "fast" },
    });
    fastReq.end();
    const [fastRes] = (await once(fastReq, "response")) as [http.IncomingMessage];
    const fastLines: Array<Record<string, unknown>> = [];
    const fastGunzip = fastRes.pipe(createGunzip());
    const fastReader = createInterface({ input: fastGunzip });
    fastReader.on("line", (line) => {
      if (line.trim()) fastLines.push(JSON.parse(line) as Record<string, unknown>);
    });

    const slowReq = http.request({
      hostname: "127.0.0.1",
      port,
      path: "/api/events",
      headers: { "x-device-id": "slow" },
    });
    slowReq.on("error", () => {});
    slowReq.end();
    const [slowRes] = (await once(slowReq, "response")) as [http.IncomingMessage];
    // Pause the slow consumer so writes back up in its response/socket buffer.
    slowRes.pause();
    let slowClosed = false;
    slowReq.on("close", () => {
      slowClosed = true;
    });
    slowRes.on("aborted", () => {
      slowClosed = true;
    });
    slowRes.on("close", () => {
      slowClosed = true;
    });

    try {
      while (listeners.size < 2) {
        await new Promise((r) => setTimeout(r, 5));
      }

      // Send initial full snapshot + shared delta to both clients.
      const snap1 = makeSnapshot(1, "hello");
      const snap2 = makeSnapshot(2, "hello world");
      for (const listener of listeners) listener(snap1);
      for (const listener of listeners) listener(snap2);
      assert.ok(
        sharedDeltaCache.get(snap1 as never)?.deltaJsonPrefix?.includes('"conversation-delta"'),
      );

      const waitUntil = async (predicate: () => boolean, timeoutMs = 2_000): Promise<void> => {
        const deadline = Date.now() + timeoutMs;
        while (!predicate() && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 5));
        }
      };

      // Push chunks in batches below maxBufferedBytes, waiting for the healthy fast consumer to
      // drain each batch so CPU contention on CI never backs up dev-fast while paused dev-slow
      // fills its buffers and gets evicted.
      const bigChunk = "z".repeat(16 * 1024);
      for (let i = 0; i < 400; i += 1) {
        if (slowStreamResolved) {
          break;
        }
        for (const listener of Array.from(listeners)) {
          listener({ kind: "pressure", index: i, data: bigChunk });
        }
        if (i % 4 === 3) {
          const expectedFastLines = 2 + i + 1;
          await waitUntil(() => slowStreamResolved || fastLines.length >= expectedFastLines);
        }
      }

      // Wait for close propagation and fast client drain.
      await waitUntil(() => slowStreamResolved && listeners.size === 1 && fastLines.length >= 2);

      assert.equal(listeners.size, 1, "stalled client should have been unsubscribed");
      assert.equal(slowStreamResolved, true, "stalled handler promise should resolve on eviction");
      assert.equal(
        slowServerResponse?.destroyed,
        true,
        "stalled server response should be destroyed",
      );
      // Resuming the paused client drains any already-queued loopback bytes and observes socket close.
      slowRes.resume();
      await waitUntil(() => slowClosed);
      assert.equal(slowClosed, true, "stalled client response should close once drained");
      assert.ok(
        connectionEvents.some((e) => e.deviceId === "dev-slow" && e.connected === false),
        "disconnect lifecycle hook should fire for evicted slow consumer",
      );
      assert.equal(
        connectionEvents.some((e) => e.deviceId === "dev-fast" && e.connected === false),
        false,
        "healthy fast consumer must not be evicted",
      );

      // Fast client remains healthy and received valid full + delta frames.
      assert.equal(fastLines[0]?.kind, "full");
      assert.equal(fastLines[0]?.seq, 1);
      assert.equal(fastLines[1]?.kind, "conversation-delta");
      assert.equal(fastLines[1]?.seq, 2);
      assert.deepEqual(fastLines[1]?.tailAppend, {
        index: 1,
        messageId: "m-2",
        contentDelta: " world",
      });
    } finally {
      fastReader.close();
      fastRes.destroy();
      fastReq.destroy();
      slowRes.destroy();
      slowReq.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test("unsubscribes cleanly when synchronous initial delivery triggers slow-consumer eviction", async () => {
    let hostUnsubscribed = false;
    let toolTabsSubscribed = false;
    let pageEventsSubscribed = false;
    const sharedDeltaCache: SharedEventDeltaCache = new WeakMap();

    const server = http.createServer((request, response) => {
      void handleEventsStreamRequest({
        request,
        response,
        deviceId: "dev-sync-evict",
        auth: {},
        subscribeHostUpdates: (listener) => {
          listener({ kind: "oversized", data: "x".repeat(4096) });
          return () => {
            hostUnsubscribed = true;
          };
        },
        subscribeWorkspaceToolTabsUpdates: () => {
          toolTabsSubscribed = true;
          return () => {};
        },
        subscribeExtensionPageEvents: () => {
          pageEventsSubscribed = true;
          return () => {};
        },
        sharedDeltaCache,
        maxBufferedBytes: 64,
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const req = http.request({ hostname: "127.0.0.1", port, path: "/api/events" });
    req.on("error", () => {});
    req.end();

    try {
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(hostUnsubscribed, true);
      assert.equal(toolTabsSubscribed, false);
      assert.equal(pageEventsSubscribed, false);
    } finally {
      req.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
