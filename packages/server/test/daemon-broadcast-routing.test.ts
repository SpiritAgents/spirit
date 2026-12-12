import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import { closeSessionStore } from "@spiritagent/sessions/store/session-store";

import { readCurrentToken } from "../src/auth-token.js";
import { ServerRpcClient } from "../src/client.js";
import { startDaemon } from "../src/daemon.js";
import {
  RUNTIME_EVENT,
  SERVER_INITIALIZE,
  SESSION_ATTACH,
  SESSION_CREATE,
  SESSION_DESKTOP_TIMELINE_UPDATED,
  SESSION_DETACH,
  SESSION_PUSH_DESKTOP_TIMELINE,
  SESSION_SNAPSHOT,
  SESSION_SUBMIT_USER_TURN,
  SESSION_TURN_FINISHED,
  SESSION_USER_TURN_SUBMITTED,
  type JsonRpcNotification,
  type SessionInfo,
} from "../src/protocol/index.js";

const VALID_CONFIG = {
  schemaVersion: 1,
  providers: [
    {
      id: "fixture",
      extensionId: "built-in/custom",
      provider: "custom",
      config: { protocol: "chat-completions", baseUrl: "https://fixture.invalid/v1" },
      credentials: { apiKey: { value: "fixture-key" } },
      manualModels: [{ name: "fixture-model" }],
    },
  ],
  activeModel: { providerId: "fixture", name: "fixture-model" },
};

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  setLlmFetchTransportOverrideForTests(undefined);
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

async function setupDaemonFixture(): Promise<{
  workspaceRoot: string;
  connectClient: (clientId: string) => Promise<{
    client: ServerRpcClient;
    notifications: JsonRpcNotification[];
    waitForNotification: (
      predicate: (note: JsonRpcNotification) => boolean,
      timeoutMs?: number,
    ) => Promise<JsonRpcNotification>;
  }>;
}> {
  const root = await mkdtemp(path.join(tmpdir(), "sb-"));
  const dataDir = path.join(root, "d");
  const workspaceRoot = path.join(root, "w");
  await Promise.all([mkdir(dataDir), mkdir(workspaceRoot)]);
  await writeFile(path.join(dataDir, "config.json"), JSON.stringify(VALID_CONFIG, null, 2), "utf8");

  const daemon = await startDaemon({
    dataDir,
    version: "0.0.0-test",
    port: 0,
    log: () => {},
    idleExitGraceMs: null,
  });

  const openClients: ServerRpcClient[] = [];
  cleanups.push(async () => {
    for (const client of openClients) {
      client.close();
    }
    await daemon.close();
    closeSessionStore(dataDir);
    await rm(root, { recursive: true, force: true });
  });

  const token = await readCurrentToken(dataDir);
  assert.ok(token);

  const connectClient = async (clientId: string) => {
    const client = new ServerRpcClient({
      url: `ws://127.0.0.1:${daemon.port}`,
      token,
    });
    const notifications: JsonRpcNotification[] = [];
    const waiters: Array<{
      predicate: (note: JsonRpcNotification) => boolean;
      resolve: (note: JsonRpcNotification) => void;
    }> = [];
    client.onNotification((note) => {
      notifications.push(note);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        if (waiters[i]!.predicate(note)) {
          const [matched] = waiters.splice(i, 1);
          matched!.resolve(note);
        }
      }
    });
    await client.connect();
    openClients.push(client);
    await client.call(SERVER_INITIALIZE, {
      clientKind: "desktop",
      clientId,
      workspaceRoot,
    });

    const waitForNotification = (
      predicate: (note: JsonRpcNotification) => boolean,
      timeoutMs = 5_000,
    ): Promise<JsonRpcNotification> => {
      const existing = notifications.find(predicate);
      if (existing) {
        return Promise.resolve(existing);
      }
      return new Promise<JsonRpcNotification>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`timed out waiting for notification after ${timeoutMs}ms`));
        }, timeoutMs);
        waiters.push({
          predicate,
          resolve: (note) => {
            clearTimeout(timer);
            resolve(note);
          },
        });
      });
    };

    return { client, notifications, waitForNotification };
  };

  return { workspaceRoot, connectClient };
}

describe("daemon broadcast routing", () => {
  it("routes session-scoped notifications strictly to clients attached to that session", async () => {
    setLlmFetchTransportOverrideForTests(async () => {
      return new Response(
        `data: ${JSON.stringify({
          id: "routing-turn",
          object: "chat.completion.chunk",
          created: 0,
          model: "fixture-model",
          choices: [{ index: 0, delta: { content: "Scoped reply" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
        })}\n\ndata: [DONE]\n\n`,
        { headers: { "Content-Type": "text/event-stream" } },
      );
    });

    const { workspaceRoot, connectClient } = await setupDaemonFixture();
    const clientA = await connectClient("client-a");
    const clientB = await connectClient("client-b");
    const clientIdle = await connectClient("client-idle");

    const session1 = await clientA.client.call<SessionInfo>(SESSION_CREATE, {
      workspaceRoot,
      requireConfiguredModel: true,
    });
    const session2 = await clientB.client.call<SessionInfo>(SESSION_CREATE, {
      workspaceRoot,
      requireConfiguredModel: true,
    });

    await clientA.client.call(SESSION_ATTACH, { sessionId: session1.sessionId });
    await clientB.client.call(SESSION_ATTACH, { sessionId: session2.sessionId });

    // Submit a turn on session1: only clientA should receive runtime/turn/snapshot notifications.
    await clientA.client.call(SESSION_SUBMIT_USER_TURN, {
      sessionId: session1.sessionId,
      text: "Hello session 1",
    });
    await clientA.waitForNotification(
      (n) =>
        n.method === SESSION_TURN_FINISHED &&
        (n.params as { sessionId?: string } | undefined)?.sessionId === session1.sessionId,
    );

    // Push timeline on session1 and wait for clientA to receive it as a barrier.
    await clientA.client.call(SESSION_PUSH_DESKTOP_TIMELINE, {
      sessionId: session1.sessionId,
      turnCount: 1,
      turns: [{ position: 0, turn: { turnId: 1, text: "hello" } }],
      presentationSequence: 1,
    });
    await clientA.waitForNotification(
      (n) =>
        n.method === SESSION_DESKTOP_TIMELINE_UPDATED &&
        (n.params as { sessionId?: string } | undefined)?.sessionId === session1.sessionId,
    );

    // Issue a round-trip RPC on clientB and clientIdle so any frames queued ahead of the response
    // would already have been flushed and delivered before we assert.
    await clientB.client.call("server.health");
    await clientIdle.client.call("server.health");

    const clientAMethods = new Set(clientA.notifications.map((n) => n.method));
    assert.ok(clientAMethods.has(SESSION_USER_TURN_SUBMITTED));
    assert.ok(clientAMethods.has(RUNTIME_EVENT));
    assert.ok(clientAMethods.has(SESSION_TURN_FINISHED));
    assert.ok(clientAMethods.has(SESSION_SNAPSHOT));
    assert.ok(clientAMethods.has(SESSION_DESKTOP_TIMELINE_UPDATED));

    const session1ForB = clientB.notifications.filter(
      (n) => (n.params as { sessionId?: string } | undefined)?.sessionId === session1.sessionId,
    );
    const session1ForIdle = clientIdle.notifications.filter(
      (n) => (n.params as { sessionId?: string } | undefined)?.sessionId === session1.sessionId,
    );
    assert.deepEqual(session1ForB, []);
    assert.deepEqual(session1ForIdle, []);

    // Attach clientB to session1 as well -> both clientA and clientB receive the update.
    await clientB.client.call(SESSION_ATTACH, { sessionId: session1.sessionId });
    clientA.notifications.length = 0;
    clientB.notifications.length = 0;

    await clientA.client.call(SESSION_PUSH_DESKTOP_TIMELINE, {
      sessionId: session1.sessionId,
      turnCount: 2,
      turns: [{ position: 1, turn: { turnId: 2, text: "shared" } }],
      presentationSequence: 2,
    });
    await Promise.all([
      clientA.waitForNotification((n) => n.method === SESSION_DESKTOP_TIMELINE_UPDATED),
      clientB.waitForNotification((n) => n.method === SESSION_DESKTOP_TIMELINE_UPDATED),
    ]);

    // Detach clientA from session1 -> only clientB receives the subsequent update.
    await clientA.client.call(SESSION_DETACH, { sessionId: session1.sessionId });
    clientA.notifications.length = 0;
    clientB.notifications.length = 0;

    await clientB.client.call(SESSION_PUSH_DESKTOP_TIMELINE, {
      sessionId: session1.sessionId,
      turnCount: 3,
      turns: [{ position: 2, turn: { turnId: 3, text: "only-b" } }],
      presentationSequence: 3,
    });
    await clientB.waitForNotification((n) => n.method === SESSION_DESKTOP_TIMELINE_UPDATED);
    await clientA.client.call("server.health");

    assert.deepEqual(
      clientA.notifications.filter((n) => n.method === SESSION_DESKTOP_TIMELINE_UPDATED),
      [],
    );
  });

  it("still broadcasts global remote-control notifications to all connected clients", async () => {
    const { connectClient } = await setupDaemonFixture();
    const clientA = await connectClient("global-a");
    const clientB = await connectClient("global-b");

    await clientA.client.call("remote.enable");
    await Promise.all([
      clientA.waitForNotification((n) => n.method === "remote.updated"),
      clientB.waitForNotification((n) => n.method === "remote.updated"),
    ]);

    assert.ok(clientA.notifications.some((n) => n.method === "remote.updated"));
    assert.ok(clientB.notifications.some((n) => n.method === "remote.updated"));
  });
});
