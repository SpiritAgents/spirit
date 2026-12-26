import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";

import { readCurrentToken } from "../src/auth-token.js";
import { ServerRpcClient, ServerRpcError } from "../src/client.js";
import { startDaemon } from "../src/daemon.js";
import {
  SERVER_INITIALIZE,
  SESSION_ABORT,
  SESSION_ATTACH,
  SESSION_CREATE,
  SESSION_DETACH,
  SESSION_LIST,
  SESSION_MCP,
  SESSION_SUBMIT_USER_TURN,
  SESSION_TURN_FINISHED,
  type SessionAbortResponse,
  type SessionAttachResult,
  type SessionInfo,
  type SessionTurnFinishedParams,
} from "../src/protocol/index.js";
import { response } from "./model-responses.js";
import { sessionFixture } from "./session-fixture.js";

async function setupDaemonFixture(providerConfig?: Record<string, unknown>) {
  const { root, dataDir, workspaceRoot } = await sessionFixture(providerConfig);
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

  const connectClient = async (clientId: string): Promise<ServerRpcClient> => {
    const client = new ServerRpcClient({ url: daemon.url, token });
    onTestFinished(() => client.close());
    await client.connect();
    await client.call(SERVER_INITIALIZE, {
      clientKind: "acp",
      clientId,
      workspaceRoot,
    });
    return client;
  };

  return { root, workspaceRoot, connectClient };
}

describe("server ACP client support", () => {
  it("supports acp clientKind, enforces requireExisting & workspace match, and honors closeIfUnattached", async () => {
    const { root, workspaceRoot, connectClient } = await setupDaemonFixture();
    const otherWorkspace = path.join(root, "other-workspace");
    await mkdir(otherWorkspace);
    const clientA = await connectClient("acp-a");
    const clientB = await connectClient("acp-b");

    const created = await clientA.call<SessionInfo>(SESSION_CREATE, {
      workspaceRoot,
      requireConfiguredModel: true,
    });
    assert.equal(created.hostKind, "acp");

    const attachA = await clientA.call<SessionAttachResult>(SESSION_ATTACH, {
      sessionId: created.sessionId,
    });

    assert.equal(attachA.session.sessionId, created.sessionId);

    await clientB.call(SESSION_ATTACH, { sessionId: created.sessionId });
    const detachA = await clientA.call<{ closed: boolean }>(SESSION_DETACH, {
      sessionId: created.sessionId,
      closeIfUnattached: true,
    });
    assert.equal(detachA.closed, false);
    const unattached = await clientA.call<{ closed: boolean }>(SESSION_DETACH, {
      sessionId: created.sessionId,
      closeIfUnattached: true,
    });
    assert.equal(unattached.closed, false);

    await assert.rejects(
      () =>
        clientA.call(SESSION_CREATE, {
          sessionId: created.sessionId,
          workspaceRoot: otherWorkspace,
          requireExisting: true,
        }),
      /different workspace/i,
    );

    const detachB = await clientB.call<{ closed: boolean }>(SESSION_DETACH, {
      sessionId: created.sessionId,
      closeIfUnattached: true,
    });
    assert.equal(detachB.closed, true);

    const reloaded = await clientA.call<SessionInfo>(SESSION_CREATE, {
      sessionId: created.sessionId,
      workspaceRoot,
      requireExisting: true,
      requireConfiguredModel: true,
    });
    assert.equal(reloaded.sessionId, created.sessionId);
    const orphan = await clientA.call<{ closed: boolean }>(SESSION_DETACH, {
      sessionId: reloaded.sessionId,
      closeIfUnattached: true,
    });
    assert.equal(orphan.closed, true);
    const listed = await clientB.call<{ sessions: SessionInfo[] }>(SESSION_LIST, {});
    assert.equal(
      listed.sessions.some((s) => s.sessionId === reloaded.sessionId),
      false,
    );

    await assert.rejects(
      () =>
        clientA.call(SESSION_CREATE, {
          sessionId: "00000000-0000-4000-8000-000000000000",
          workspaceRoot,
          requireExisting: true,
        }),
      /not found/i,
    );
  });

  it("rejects requireConfiguredModel when unconfigured and preserves providerError on ServerRpcError", async () => {
    const { workspaceRoot, connectClient } = await setupDaemonFixture({
      schemaVersion: 1,
      providers: [
        {
          id: "missing-ext-inst",
          extensionId: "built-in/nonexistent",
          provider: "custom",
          config: {},
          manualModels: [{ name: "m1" }],
        },
      ],
      activeModel: { providerId: "missing-ext-inst", name: "m1" },
    });
    const client = await connectClient("acp-err");

    await assert.rejects(
      () =>
        client.call(SESSION_CREATE, {
          workspaceRoot,
          requireConfiguredModel: true,
        }),
      (err: unknown) => {
        assert.ok(err instanceof ServerRpcError);
        assert.equal(err.providerError?.name, "ProviderInstanceUnavailableError");
        assert.equal(err.providerError?.instanceId, "missing-ext-inst");
        assert.equal(err.providerError?.reason, "extension-missing");
        return true;
      },
    );
  });

  it("refuses to destroy an unattached live session with an active turn on closeIfUnattached", async () => {
    let releaseLlm!: () => void;
    const llmStarted = new Promise<void>((resolve) => {
      releaseLlm = resolve;
    });
    let resolveLlm!: () => void;
    setLlmFetchTransportOverrideForTests(async () => {
      releaseLlm();
      await new Promise<void>((resolve) => {
        resolveLlm = resolve;
      });
      return response("Still alive");
    });

    const { workspaceRoot, connectClient } = await setupDaemonFixture();
    const clientA = await connectClient("acp-busy-a");
    const clientB = await connectClient("acp-busy-b");
    const created = await clientA.call<SessionInfo>(SESSION_CREATE, {
      workspaceRoot,
      title: "Busy Session",
      requireConfiguredModel: true,
    });
    await clientA.call(SESSION_ATTACH, { sessionId: created.sessionId });
    await clientA.call(SESSION_SUBMIT_USER_TURN, {
      sessionId: created.sessionId,
      text: "Long running turn",
    });
    await llmStarted;

    await clientA.call(SESSION_DETACH, { sessionId: created.sessionId });

    const result = await clientB.call<{ closed: boolean }>(SESSION_DETACH, {
      sessionId: created.sessionId,
      closeIfUnattached: true,
    });
    assert.equal(result.closed, false);

    const listed = await clientB.call<{ sessions: SessionInfo[] }>(SESSION_LIST, {});
    const live = listed.sessions.find((s) => s.sessionId === created.sessionId);
    assert.ok(live);
    assert.equal(live.attachmentCount, 0);
    assert.equal(live.isBusy, true);

    resolveLlm();
  });

  it("supports turn-scoped session.abort over daemon RPC without interrupting another client's active turn", async () => {
    const seenPrompts: string[] = [];
    let releaseTurnAStarted!: () => void;
    const turnAStarted = new Promise<void>((resolve) => {
      releaseTurnAStarted = resolve;
    });
    let releaseTurnA!: () => void;
    const turnAGate = new Promise<void>((resolve) => {
      releaseTurnA = resolve;
    });

    setLlmFetchTransportOverrideForTests(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role?: string; content?: unknown }>;
      };
      const lastUser = [...(body.messages ?? [])].reverse().find((m) => m.role === "user");
      const prompt =
        typeof lastUser?.content === "string"
          ? lastUser.content
          : Array.isArray(lastUser?.content)
            ? lastUser.content
                .filter(
                  (part): part is { text?: string } => typeof part === "object" && part !== null,
                )
                .map((part) => (typeof part.text === "string" ? part.text : ""))
                .join("\n")
            : "";
      seenPrompts.push(prompt);
      if (prompt.includes("RPC_TURN_A")) {
        releaseTurnAStarted();
        await new Promise<void>((resolve, reject) => {
          const signal = init?.signal;
          const onAbort = () => reject(signal?.reason ?? new Error("aborted"));
          signal?.addEventListener("abort", onAbort, { once: true });
          void turnAGate.then(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
          });
        });
      }
      return response(`ok:${prompt}`);
    });

    const { workspaceRoot, connectClient } = await setupDaemonFixture();
    const clientA = await connectClient("rpc-client-a");
    const clientB = await connectClient("rpc-client-b");
    const created = await clientA.call<SessionInfo>(SESSION_CREATE, {
      workspaceRoot,
      title: "Turn Cancellation",
      requireConfiguredModel: true,
    });
    await clientA.call(SESSION_ATTACH, { sessionId: created.sessionId });
    await clientB.call(SESSION_ATTACH, { sessionId: created.sessionId });

    const finishedEvents: SessionTurnFinishedParams[] = [];
    let finishA!: () => void;
    const turnAFinished = new Promise<void>((resolve) => {
      finishA = resolve;
    });
    clientA.onNotification((notification) => {
      if (notification.method === SESSION_TURN_FINISHED) {
        const event = notification.params as unknown as SessionTurnFinishedParams;
        finishedEvents.push(event);
        if (event.clientTurnId === "rpc-turn-a") finishA();
      }
    });

    await clientA.call(SESSION_SUBMIT_USER_TURN, {
      sessionId: created.sessionId,
      text: "RPC_TURN_A",
      clientTurnId: "rpc-turn-a",
    });
    await turnAStarted;

    const queuedB = await clientB.call<{ queued?: boolean; position?: number }>(
      SESSION_SUBMIT_USER_TURN,
      {
        sessionId: created.sessionId,
        text: "RPC_TURN_B",
        clientTurnId: "rpc-turn-b",
      },
    );
    assert.deepEqual(queuedB, { queued: true, position: 1 });

    await assert.rejects(
      () =>
        clientB.call(SESSION_ABORT, {
          sessionId: created.sessionId,
          clientTurnId: "   ",
        }),
      /invalid clientTurnId/,
    );

    const cancelB = await clientB.call<SessionAbortResponse>(SESSION_ABORT, {
      sessionId: created.sessionId,
      clientTurnId: "rpc-turn-b",
    });
    assert.deepEqual(cancelB, {
      ok: true,
      outcome: "cancelled-queued",
      clientTurnId: "rpc-turn-b",
    });

    const dupCancelB = await clientB.call<SessionAbortResponse>(SESSION_ABORT, {
      sessionId: created.sessionId,
      clientTurnId: "rpc-turn-b",
    });
    assert.deepEqual(dupCancelB, { ok: true, outcome: "no-op" });

    releaseTurnA();
    await turnAFinished;

    const lateCancelA = await clientA.call<SessionAbortResponse>(SESSION_ABORT, {
      sessionId: created.sessionId,
      clientTurnId: "rpc-turn-a",
    });
    assert.deepEqual(lateCancelA, { ok: true, outcome: "no-op" });

    assert.equal(seenPrompts.filter((prompt) => prompt.includes("RPC_TURN_A")).length, 1);
    assert.equal(seenPrompts.filter((prompt) => prompt.includes("RPC_TURN_B")).length, 0);
    assert.ok(finishedEvents.every((event) => event.sessionId === created.sessionId));
    assert.deepEqual(
      finishedEvents.map((e) => ({
        clientTurnId: e.clientTurnId,
        stopReason: e.stopReason,
        queued: e.queued,
      })),
      [
        { clientTurnId: "rpc-turn-b", stopReason: "cancelled", queued: true },
        { clientTurnId: "rpc-turn-a", stopReason: "completed", queued: undefined },
      ],
    );
  });
});

it("revokes a disconnected ACP client's servers while another client observes its turn", async () => {
  const { workspaceRoot, connectClient } = await setupDaemonFixture();
  const owner = await connectClient("owner");
  const observer = await connectClient("observer");
  const { sessionId } = await owner.call<SessionInfo>(SESSION_CREATE, {
    workspaceRoot,
    title: "Check tools",
  });
  const marker = path.join(workspaceRoot, "pid");
  const fixture = new URL(
    "../../agent-core/src/mcp/test-fixtures/pool-test-server.mjs",
    import.meta.url,
  ).href;
  const turn = {
    sessionId,
    text: "Wait.",
    acpMcp: {
      workspaceRoot,
      servers: [
        {
          name: "editor",
          command: process.execPath,
          args: [
            "-e",
            `require("node:fs").writeFileSync(${JSON.stringify(marker)},String(process.pid)); void import(${JSON.stringify(fixture)});`,
          ],
          env: [],
        },
      ],
    },
  };
  await expect(owner.call(SESSION_SUBMIT_USER_TURN, turn)).rejects.toThrow(/attached/);
  await owner.call(SESSION_ATTACH, { sessionId });
  await observer.call(SESSION_ATTACH, { sessionId });
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  setLlmFetchTransportOverrideForTests(async () => {
    await gate;
    return response("Done.");
  });
  try {
    await owner.call(SESSION_SUBMIT_USER_TURN, turn);
    const pid = Number(await readFile(marker, "utf8"));
    process.kill(pid, 0);
    await expect(
      observer.call(SESSION_MCP, {
        sessionId,
        action: "callMcpTool",
        params: { server: "acp_editor", tool: "ping_info" },
      }),
    ).rejects.toThrow(/editor MCP/);
    owner.close();
    await expect
      .poll(
        () => {
          try {
            process.kill(pid, 0);
            return false;
          } catch {
            return true;
          }
        },
        { timeout: 3000 },
      )
      .toBe(true);
    const { sessions } = await observer.call<{ sessions: SessionInfo[] }>(SESSION_LIST, {});
    expect(sessions.find((session) => session.sessionId === sessionId)).toMatchObject({
      attachmentCount: 1,
      isBusy: true,
    });
  } finally {
    resume();
  }
});
