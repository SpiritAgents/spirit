import assert from "node:assert/strict";
import { describe, expect, it, onTestFinished } from "vitest";

import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";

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
import { response } from "./model-responses.js";
import { sessionFixture } from "./session-fixture.js";

async function setupDaemonFixture() {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const daemon = await startDaemon({
    dataDir,
    version: "0.0.0-test",
    port: 0,
    log: () => {},
    idleExitGraceMs: null,
  });
  onTestFinished(() => daemon.close());

  const token = await readCurrentToken(dataDir);
  assert.ok(token);

  const connectClient = async (clientId: string) => {
    const client = new ServerRpcClient({ url: daemon.url, token });
    onTestFinished(() => client.close());
    const notifications: JsonRpcNotification[] = [];
    client.onNotification((note) => notifications.push(note));
    await client.connect();
    await client.call(SERVER_INITIALIZE, {
      clientKind: "desktop",
      clientId,
      workspaceRoot,
    });

    const waitForNotification = (predicate: (note: JsonRpcNotification) => boolean) =>
      expect.poll(() => notifications.some(predicate), { timeout: 5_000 }).toBe(true);

    return { client, notifications, waitForNotification };
  };

  return { workspaceRoot, connectClient };
}

describe("daemon broadcast routing", () => {
  it("isolates session notifications while broadcasting global changes to every client", async () => {
    setLlmFetchTransportOverrideForTests(async () => response("Scoped reply"));

    const { workspaceRoot, connectClient } = await setupDaemonFixture();
    const clientA = await connectClient("client-a");
    const clientB = await connectClient("client-b");
    const clientIdle = await connectClient("client-idle");

    const session1 = await clientA.client.call<SessionInfo>(SESSION_CREATE, {
      workspaceRoot,
      title: "First Session",
      requireConfiguredModel: true,
    });
    const session2 = await clientB.client.call<SessionInfo>(SESSION_CREATE, {
      workspaceRoot,
      title: "Second Session",
      requireConfiguredModel: true,
    });

    await clientA.client.call(SESSION_ATTACH, { sessionId: session1.sessionId });
    await clientB.client.call(SESSION_ATTACH, { sessionId: session2.sessionId });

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

    await clientA.client.call("remote.enable");
    await Promise.all([
      clientA.waitForNotification((n) => n.method === "remote.updated"),
      clientB.waitForNotification((n) => n.method === "remote.updated"),
      clientIdle.waitForNotification((n) => n.method === "remote.updated"),
    ]);
  });
});
