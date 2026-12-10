import assert from "node:assert/strict";
import http from "node:http";
import { brotliDecompressSync, createGunzip, gunzipSync } from "node:zlib";
import { afterEach, describe, test } from "vitest";

import { createDesktopHttpHost, type DesktopHttpHost } from "./http-host.js";

function makeSnapshot(revision: number, tailContent: string) {
  return {
    sessionListRevision: 1,
    workspaceRoot: "/tmp/ws",
    userHomeDirectory: "/tmp",
    workspaceBinding: "workspace",
    availableWorkspaces: ["/tmp/ws"],
    git: {
      isRepository: true,
      hasChanges: false,
      branch: "main",
      branches: ["main"],
      aheadCount: 0,
      behindCount: 0,
      needsPush: false,
      revision: 1,
    },
    dreams: {
      settings: { enabled: false, debugMode: false },
      collector: { status: "idle", updatedAt: 0 },
    },
    runtimeReady: true,
    config: {
      providers: [],
      models: [],
      activeModel: undefined,
      activeApiKeyConfigured: true,
      translucency: "off",
      systemNotifications: true,
      trayIcon: true,
      onboardingCompleted: true,
      agentMode: "agent",
    },
    remoteControl: {
      config: { enabled: true, host: "127.0.0.1", port: 7788 },
      devices: [],
      running: true,
    },
    rules: { discovered: 0, enabled: 0 },
    skills: { discovered: 0, enabled: 0 },
    rulesList: [],
    skillsList: [],
    extensionSkills: [],
    extensionsList: [],
    marketplaceSources: [],
    marketplaceCatalogs: {},
    marketplaceCatalogAll: [],
    extensionCss: [],
    plan: { active: false },
    mcpStatus: { connectedCount: 0, totalCount: 0, servers: [] },
    mcpServers: [],
    hooksList: [],
    lsp: { servers: [] },
    codeCompletion: { userEnabled: false },
    attribution: { commitEnabled: false, prEnabled: false },
    webToolExposure: { providerToolsEnabled: false, webFetchEnabled: false },
    conversation: {
      revision,
      isBusy: true,
      messages: [
        { id: "m-1", role: "user", content: "Prompt " + "x".repeat(2048) },
        { id: "m-2", role: "assistant", content: tailContent, streaming: true },
      ],
      queuedUserTurns: [],
      todos: [],
    },
    activeSession: {
      sessionId: "sess-1",
      workspaceRoot: "/tmp/ws",
      title: "Streaming session",
    },
    automationsList: [],
  };
}

describe("createDesktopHttpHost delta streaming and response compression", () => {
  let host: DesktopHttpHost | undefined;

  afterEach(async () => {
    if (host) {
      await host.stop();
      host = undefined;
    }
  });

  test("compresses JSON responses with brotli and gzip when Accept-Encoding allows it", async () => {
    const bigSnapshot = makeSnapshot(1, "hello world ".repeat(500));
    host = createDesktopHttpHost({
      host: "127.0.0.1",
      port: 0,
      invokeHostCommand: async () => bigSnapshot,
      auth: {
        requestAccess: async () => ({
          code: "OK",
          device: { id: "dev-1", name: "Test", createdAt: new Date().toISOString() },
        }),
      },
      logger: { log() {}, error() {} },
    });
    const started = await host.start();

    const fetchRaw = (acceptEncoding?: string) =>
      new Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: Buffer }>(
        (resolve, reject) => {
          const req = http.request(
            {
              hostname: "127.0.0.1",
              port: started.port,
              path: "/api/poll",
              method: "POST",
              headers: {
                Authorization: "Bearer test-token",
                "Content-Type": "application/json",
                ...(acceptEncoding ? { "Accept-Encoding": acceptEncoding } : {}),
              },
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on("data", (c: Buffer) => chunks.push(c));
              res.on("end", () =>
                resolve({
                  statusCode: res.statusCode ?? 0,
                  headers: res.headers,
                  body: Buffer.concat(chunks),
                }),
              );
            },
          );
          req.on("error", reject);
          req.end("{}");
        },
      );

    const plain = await fetchRaw();
    assert.equal(plain.statusCode, 200);
    assert.equal(plain.headers["content-encoding"], undefined);

    const br = await fetchRaw("gzip, br");
    assert.equal(br.statusCode, 200);
    assert.equal(br.headers["content-encoding"], "br");
    assert.match(String(br.headers.vary ?? ""), /Accept-Encoding/i);
    assert.ok(br.body.length < plain.body.length / 4);
    assert.deepEqual(
      JSON.parse(brotliDecompressSync(br.body).toString("utf8")),
      JSON.parse(plain.body.toString("utf8")),
    );

    const gz = await fetchRaw("gzip, br;q=0");
    assert.equal(gz.statusCode, 200);
    assert.equal(gz.headers["content-encoding"], "gzip");
    assert.ok(gz.body.length < plain.body.length / 4);
    assert.deepEqual(
      JSON.parse(gunzipSync(gz.body).toString("utf8")),
      JSON.parse(plain.body.toString("utf8")),
    );
  });

  test("emits conversation-delta updates over /api/events and supports gzip streaming", async () => {
    const listeners = new Set<(snapshot: unknown) => void>();
    host = createDesktopHttpHost({
      host: "127.0.0.1",
      port: 0,
      invokeHostCommand: async () => ({ ok: true }),
      subscribeHostUpdates: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      auth: {
        requestAccess: async () => ({
          code: "OK",
          device: { id: "dev-1", name: "Test", createdAt: new Date().toISOString() },
        }),
      },
      logger: { log() {}, error() {} },
    });
    const started = await host.start();

    const received: Array<Record<string, unknown>> = [];
    let req: http.ClientRequest | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        req = http.request(
          {
            hostname: "127.0.0.1",
            port: started.port,
            path: "/api/events",
            method: "GET",
            headers: {
              Authorization: "Bearer test-token",
              "Accept-Encoding": "gzip",
            },
          },
          (res) => {
            assert.equal(res.statusCode, 200);
            assert.equal(res.headers["content-encoding"], "gzip");
            const gunzip = createGunzip();
            let buf = "";
            res.pipe(gunzip);
            gunzip.on("data", (chunk: Buffer) => {
              buf += chunk.toString("utf8");
              const lines = buf.split("\n");
              buf = lines.pop() ?? "";
              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                received.push(JSON.parse(trimmed) as Record<string, unknown>);
              }
              if (received.length >= 2) {
                resolve();
              }
            });
            gunzip.on("error", reject);
            // Wait a tick for subscription to register, then push two snapshots
            setTimeout(() => {
              const s1 = makeSnapshot(1, "initial");
              const s2 = makeSnapshot(2, "initial + token");
              for (const l of listeners) l(s1);
              for (const l of listeners) l(s2);
            }, 20);
          },
        );
        req.on("error", reject);
        req.end();
      });

      assert.equal(received.length, 2);
      assert.equal(received[0]?.kind, "full");
      assert.equal(received[0]?.seq, 1);
      assert.equal(received[1]?.kind, "conversation-delta");
      assert.equal(received[1]?.seq, 2);
      assert.equal(received[1]?.baseRevision, 1);
      assert.equal(received[1]?.revision, 2);
      assert.equal(received[1]?.fromIndex, 1);
      const tailMessages = received[1]?.tailMessages;
      assert.equal(Array.isArray(tailMessages), true);
      assert.equal((tailMessages as unknown[]).length, 0);
      assert.deepEqual(received[1]?.tailAppend, {
        index: 1,
        messageId: "m-2",
        contentDelta: " + token",
      });
    } finally {
      req?.destroy();
    }
  });
});
