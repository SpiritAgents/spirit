import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import {
  SERVER_INITIALIZE,
  SESSION_ATTACH,
  SESSION_SUBMIT_USER_TURN,
  SESSION_TURN_FINISHED,
  type SessionTurnFinishedParams,
} from "@spiritagent/server";
import { ServerRpcClient } from "@spiritagent/server/client";

import { AcpDaemonConnection } from "../src/daemon-client.js";
import { SessionManager } from "../src/session-manager.js";
import { createDaemonTestFixture } from "./fixtures/daemon-fixture.js";

const cleanups: Array<() => Promise<void> | void> = [];
const socketCleanups: Array<() => void> = [];

afterEach(async () => {
  setLlmFetchTransportOverrideForTests(undefined);
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
  for (const closeSocket of socketCleanups.splice(0).reverse()) {
    closeSocket();
  }
});

function chatResponse(text: string): Response {
  return new Response(
    `data: ${JSON.stringify({
      id: "turn-cancel-resp",
      object: "chat.completion.chunk",
      created: 0,
      model: "fixture-model",
      choices: [{ index: 0, delta: { content: text }, finish_reason: "stop" }],
      usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
    })}\n\ndata: [DONE]\n\n`,
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

function extractLastUserPrompt(body: Record<string, unknown>): string {
  const messages = Array.isArray(body["messages"])
    ? (body["messages"] as Array<{ role?: string; content?: unknown }>)
    : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role !== "user") continue;
    if (typeof msg.content === "string") return msg.content;
    if (Array.isArray(msg.content)) {
      const textParts = msg.content
        .filter(
          (part): part is { type?: string; text?: string } =>
            typeof part === "object" && part !== null,
        )
        .map((part) => (typeof part.text === "string" ? part.text : ""))
        .filter(Boolean);
      if (textParts.length > 0) return textParts.join("\n");
    }
  }
  return "";
}

async function waitForGate(
  gate: Promise<void>,
  signal: AbortSignal | null | undefined,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("aborted"));
      return;
    }
    const onAbort = () => reject(signal?.reason ?? new Error("aborted"));
    signal?.addEventListener("abort", onAbort, { once: true });
    void gate.then(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    });
  });
}

async function connectRawClient(
  port: number,
  dataDir: string,
  workspaceRoot: string,
  clientId: string,
): Promise<ServerRpcClient> {
  const token = (await readFile(path.join(dataDir, "server.token"), "utf8")).trim();
  const client = new ServerRpcClient({
    url: `ws://127.0.0.1:${port}`,
    token,
  });
  await client.connect();
  socketCleanups.push(() => client.close());
  await client.call(SERVER_INITIALIZE, {
    clientKind: "cli",
    clientId,
    workspaceRoot,
  });
  return client;
}

async function waitUntil(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("ACP + Daemon turn-scoped cancellation (F01)", () => {
  it("cancels only ACP's queued turn B while Client A's active turn A completes normally and B never starts", async () => {
    const fixture = await createDaemonTestFixture();
    cleanups.push(() => fixture.dispose());

    const observedPrompts: string[] = [];
    let releaseTurnAStarted!: () => void;
    const turnAStarted = new Promise<void>((resolve) => {
      releaseTurnAStarted = resolve;
    });
    let releaseTurnA!: () => void;
    const turnAGate = new Promise<void>((resolve) => {
      releaseTurnA = resolve;
    });

    setLlmFetchTransportOverrideForTests(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (body["response_format"]) {
        return chatResponse(JSON.stringify({ title: "Shared Session" }));
      }
      const prompt = extractLastUserPrompt(body);
      observedPrompts.push(prompt);
      if (prompt.includes("CLIENT_A_TURN")) {
        releaseTurnAStarted();
        await waitForGate(turnAGate, init?.signal);
        return chatResponse("Turn A completed.");
      }
      return chatResponse(`Unexpected prompt: ${prompt}`);
    });

    // ACP creates and attaches to an idle session.
    const acpConn = fixture.createConnection("acp-client-b");
    const acpManager = new SessionManager(fixture.config, acpConn);
    cleanups.push(() => acpManager.shutdown());

    const { sessionId } = await acpManager.createSession(fixture.config.workspaceRoot, () => {});
    const clientA = await connectRawClient(
      fixture.daemon.port,
      fixture.config.spiritDataDir,
      fixture.config.workspaceRoot,
      "client-a",
    );
    await clientA.call(SESSION_ATTACH, { sessionId });

    const finishedEvents: SessionTurnFinishedParams[] = [];
    clientA.onNotification((notification) => {
      if (notification.method === SESSION_TURN_FINISHED) {
        finishedEvents.push(notification.params as unknown as SessionTurnFinishedParams);
      }
    });

    // Client A starts active turn A.
    const submitA = await clientA.call<{ accepted?: boolean; queued?: boolean }>(
      SESSION_SUBMIT_USER_TURN,
      {
        sessionId,
        text: "CLIENT_A_TURN",
        clientTurnId: "turn-a",
      },
    );
    assert.equal(submitA.accepted, true);
    await turnAStarted;

    // ACP submits turn B while turn A is running -> daemon queues turn B.
    const acpPromptB = acpManager.runPrompt(sessionId, "ACP_QUEUED_TURN_B", [], []);
    await new Promise((resolve) => setTimeout(resolve, 40));

    // ACP cancels turn B, then sends a duplicate cancel — neither may abort Client A.
    await acpManager.cancel(sessionId);
    await acpManager.cancel(sessionId);
    assert.equal(await acpPromptB, "cancelled");

    // Release turn A and wait for it to finish cleanly.
    releaseTurnA();
    await waitUntil(() => finishedEvents.some((event) => event.clientTurnId === "turn-a"));

    // Give the daemon pump time to drain if turn B had been left queued.
    await new Promise((resolve) => setTimeout(resolve, 80));

    const turnAEvents = finishedEvents.filter((event) => event.clientTurnId === "turn-a");
    assert.equal(turnAEvents.length, 1);
    assert.equal(turnAEvents[0]?.stopReason, "completed");

    // Turn B must never have started an LLM request.
    assert.equal(
      observedPrompts.filter((prompt) => prompt.includes("ACP_QUEUED_TURN_B")).length,
      0,
    );
    assert.equal(observedPrompts.filter((prompt) => prompt.includes("CLIENT_A_TURN")).length, 1);

    // Every turn must receive exactly one completion event.
    assert.equal(finishedEvents.length, 2);
    const turnBEvents = finishedEvents.filter((event) => event.clientTurnId !== "turn-a");
    assert.equal(turnBEvents.length, 1);
    assert.equal(turnBEvents[0]?.stopReason, "cancelled");
    assert.equal(turnBEvents[0]?.queued, true);
  });

  it("cancels turn B as it transitions queued -> running and ignores late cancels after completion", async () => {
    const fixture = await createDaemonTestFixture();
    cleanups.push(() => fixture.dispose());

    let releaseTurnAStarted!: () => void;
    const turnAStarted = new Promise<void>((resolve) => {
      releaseTurnAStarted = resolve;
    });
    let releaseTurnA!: () => void;
    const turnAGate = new Promise<void>((resolve) => {
      releaseTurnA = resolve;
    });
    let releaseTurnBStarted!: () => void;
    const turnBStarted = new Promise<void>((resolve) => {
      releaseTurnBStarted = resolve;
    });
    let releaseTurnB!: () => void;
    const turnBGate = new Promise<void>((resolve) => {
      releaseTurnB = resolve;
    });
    let releaseTurnCStarted!: () => void;
    const turnCStarted = new Promise<void>((resolve) => {
      releaseTurnCStarted = resolve;
    });
    let releaseTurnC!: () => void;
    const turnCGate = new Promise<void>((resolve) => {
      releaseTurnC = resolve;
    });

    setLlmFetchTransportOverrideForTests(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (body["response_format"]) {
        return chatResponse(JSON.stringify({ title: "Transition Session" }));
      }
      const prompt = extractLastUserPrompt(body);
      if (prompt.includes("TRANSITION_A")) {
        releaseTurnAStarted();
        await waitForGate(turnAGate, init?.signal);
        return chatResponse("Done A");
      }
      if (prompt.includes("TRANSITION_B")) {
        releaseTurnBStarted();
        await waitForGate(turnBGate, init?.signal);
        return chatResponse("Done B");
      }
      if (prompt.includes("TRANSITION_C")) {
        releaseTurnCStarted();
        await waitForGate(turnCGate, init?.signal);
        return chatResponse("Done C");
      }
      return chatResponse("Done");
    });

    const acpConn = fixture.createConnection("acp-transition");
    const acpManager = new SessionManager(fixture.config, acpConn);
    cleanups.push(() => acpManager.shutdown());

    const { sessionId } = await acpManager.createSession(fixture.config.workspaceRoot, () => {});
    const clientA = await connectRawClient(
      fixture.daemon.port,
      fixture.config.spiritDataDir,
      fixture.config.workspaceRoot,
      "client-a-transition",
    );
    await clientA.call(SESSION_ATTACH, { sessionId });

    const finishedEvents: SessionTurnFinishedParams[] = [];
    clientA.onNotification((notification) => {
      if (notification.method === SESSION_TURN_FINISHED) {
        finishedEvents.push(notification.params as unknown as SessionTurnFinishedParams);
      }
    });

    await clientA.call(SESSION_SUBMIT_USER_TURN, {
      sessionId,
      text: "TRANSITION_A",
      clientTurnId: "trans-a",
    });
    await turnAStarted;

    // Queue B from ACP behind A.
    const acpPromptB = acpManager.runPrompt(sessionId, "TRANSITION_B", [], []);
    await new Promise((resolve) => setTimeout(resolve, 40));

    // Complete A so B transitions queued -> running.
    releaseTurnA();
    await turnBStarted;

    // Cancel B while running; then send a duplicate cancel.
    await acpManager.cancel(sessionId);
    await acpManager.cancel(sessionId);
    assert.equal(await acpPromptB, "cancelled");
    releaseTurnB();

    // Start Client A's turn C; a late cancel from ACP must not disturb turn C.
    await clientA.call(SESSION_SUBMIT_USER_TURN, {
      sessionId,
      text: "TRANSITION_C",
      clientTurnId: "trans-c",
    });
    await turnCStarted;

    await acpManager.cancel(sessionId);
    releaseTurnC();

    await waitUntil(() => finishedEvents.some((event) => event.clientTurnId === "trans-c"));
    await new Promise((resolve) => setTimeout(resolve, 60));

    const byId = new Map<string, SessionTurnFinishedParams[]>();
    for (const event of finishedEvents) {
      const key = event.clientTurnId ?? "<none>";
      const list = byId.get(key) ?? [];
      list.push(event);
      byId.set(key, list);
    }

    assert.equal(byId.size, 3);
    assert.equal(byId.get("trans-a")?.length, 1);
    assert.equal(byId.get("trans-a")?.[0]?.stopReason, "completed");
    assert.equal(byId.get("trans-c")?.length, 1);
    assert.equal(byId.get("trans-c")?.[0]?.stopReason, "completed");

    const acpEntries = [...byId.entries()].filter(([id]) => id !== "trans-a" && id !== "trans-c");
    assert.equal(acpEntries.length, 1);
    assert.equal(acpEntries[0]?.[1].length, 1);
    assert.equal(acpEntries[0]?.[1][0]?.stopReason, "cancelled");
  });

  it("preserves owned turn identity across ACP disconnect/reconnect so post-reconnect cancel does not abort Client A", async () => {
    const fixture = await createDaemonTestFixture();
    cleanups.push(() => fixture.dispose());

    const observedPrompts: string[] = [];
    let releaseTurnAStarted!: () => void;
    const turnAStarted = new Promise<void>((resolve) => {
      releaseTurnAStarted = resolve;
    });
    let releaseTurnA!: () => void;
    const turnAGate = new Promise<void>((resolve) => {
      releaseTurnA = resolve;
    });

    setLlmFetchTransportOverrideForTests(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (body["response_format"]) {
        return chatResponse(JSON.stringify({ title: "Reconnect Cancel" }));
      }
      const prompt = extractLastUserPrompt(body);
      observedPrompts.push(prompt);
      if (prompt.includes("RECONNECT_A")) {
        releaseTurnAStarted();
        await waitForGate(turnAGate, init?.signal);
        return chatResponse("Turn A survived reconnect cancel.");
      }
      return chatResponse(`Unexpected: ${prompt}`);
    });

    const token = (
      await readFile(path.join(fixture.config.spiritDataDir, "server.token"), "utf8")
    ).trim();
    const openedAcpSockets: ServerRpcClient[] = [];
    const acpConn = new AcpDaemonConnection({
      dataDir: fixture.config.spiritDataDir,
      workspaceRoot: fixture.config.workspaceRoot,
      clientId: "acp-reconnect-cancel",
      connect: async () => {
        const client = new ServerRpcClient({
          url: `ws://127.0.0.1:${fixture.daemon.port}`,
          token,
        });
        await client.connect();
        openedAcpSockets.push(client);
        return client;
      },
    });
    cleanups.push(() => acpConn.close());

    const acpManager = new SessionManager(fixture.config, acpConn);
    cleanups.push(() => acpManager.shutdown());

    const { sessionId } = await acpManager.createSession(fixture.config.workspaceRoot, () => {});
    const clientA = await connectRawClient(
      fixture.daemon.port,
      fixture.config.spiritDataDir,
      fixture.config.workspaceRoot,
      "client-a-reconnect",
    );
    await clientA.call(SESSION_ATTACH, { sessionId });

    const finishedEvents: SessionTurnFinishedParams[] = [];
    clientA.onNotification((notification) => {
      if (notification.method === SESSION_TURN_FINISHED) {
        finishedEvents.push(notification.params as unknown as SessionTurnFinishedParams);
      }
    });

    // Client A starts active turn A.
    await clientA.call(SESSION_SUBMIT_USER_TURN, {
      sessionId,
      text: "RECONNECT_A",
      clientTurnId: "recon-a",
    });
    await turnAStarted;

    // ACP queues turn B, then loses its WebSocket connection.
    const acpPromptB = acpManager.runPrompt(sessionId, "RECONNECT_B", [], []);
    await new Promise((resolve) => setTimeout(resolve, 40));

    assert.equal(openedAcpSockets.length, 1);
    openedAcpSockets[0]!.close();
    await assert.rejects(() => acpPromptB);

    // ACP reconnects and cancels: must target only its own queued turn B by clientTurnId.
    await acpManager.cancel(sessionId);
    assert.equal(openedAcpSockets.length, 2);

    // Release Client A's turn A and verify it completes undisturbed while B never runs.
    releaseTurnA();
    await waitUntil(() => finishedEvents.some((event) => event.clientTurnId === "recon-a"));
    await new Promise((resolve) => setTimeout(resolve, 80));

    assert.equal(observedPrompts.filter((prompt) => prompt.includes("RECONNECT_B")).length, 0);
    assert.equal(observedPrompts.filter((prompt) => prompt.includes("RECONNECT_A")).length, 1);
    const turnAEvents = finishedEvents.filter((event) => event.clientTurnId === "recon-a");
    assert.equal(turnAEvents.length, 1);
    assert.equal(turnAEvents[0]?.stopReason, "completed");

    const turnBEvents = finishedEvents.filter((event) => event.clientTurnId !== "recon-a");
    assert.equal(turnBEvents.length, 1);
    assert.equal(turnBEvents[0]?.stopReason, "cancelled");
  });
});
