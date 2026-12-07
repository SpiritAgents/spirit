import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import { closeSessionStore } from "@spiritagent/sessions/store/session-store";

import { readCurrentToken } from "../src/auth-token.js";
import { ServerRpcClient, ServerRpcError } from "../src/client.js";
import { startDaemon, type RunningDaemon } from "../src/daemon.js";
import {
  PROVIDER_MODELS_DESCRIBE,
  SERVER_INITIALIZE,
  SESSION_ATTACH,
  SESSION_CREATE,
  SESSION_DETACH,
  SESSION_LIST,
  SESSION_SET_MODE,
  SESSION_SUBMIT_USER_TURN,
  SESSION_TURN_FINISHED,
  type SessionAttachResult,
  type SessionInfo,
  type SessionTurnFinishedParams,
} from "../src/protocol/index.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  setLlmFetchTransportOverrideForTests(undefined);
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

async function setupDaemonFixture(options?: { configJson?: Record<string, unknown> }): Promise<{
  daemon: RunningDaemon;
  dataDir: string;
  workspaceRoot: string;
  otherWorkspace: string;
  connectClient: (clientId: string) => Promise<ServerRpcClient>;
}> {
  const root = await mkdtemp(path.join(tmpdir(), "sa-"));
  const dataDir = path.join(root, "d");
  const workspaceRoot = path.join(root, "w1");
  const otherWorkspace = path.join(root, "w2");
  await Promise.all([mkdir(dataDir), mkdir(workspaceRoot), mkdir(otherWorkspace)]);

  if (options?.configJson !== undefined) {
    await writeFile(
      path.join(dataDir, "config.json"),
      JSON.stringify(options.configJson, null, 2),
      "utf8",
    );
  }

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

  const connectClient = async (clientId: string): Promise<ServerRpcClient> => {
    const client = new ServerRpcClient({
      url: `ws://127.0.0.1:${daemon.port}`,
      token,
    });
    await client.connect();
    openClients.push(client);
    await client.call(SERVER_INITIALIZE, {
      clientKind: "acp",
      clientId,
      workspaceRoot,
    });
    return client;
  };

  return { daemon, dataDir, workspaceRoot, otherWorkspace, connectClient };
}

const VALID_CONFIG = {
  schemaVersion: 1,
  providers: [
    {
      id: "fixture",
      extensionId: "built-in/custom",
      provider: "custom",
      config: { protocol: "chat-completions", baseUrl: "https://fixture.invalid/v1" },
      credentials: { apiKey: { value: "fixture-key" } },
      models: [{ name: "fixture-model" }],
    },
  ],
  activeModel: { providerId: "fixture", name: "fixture-model" },
};

describe("server ACP client support", () => {
  it("supports acp clientKind, exposes agentMode, enforces requireExisting & workspace match, and honors closeIfUnattached", async () => {
    const { workspaceRoot, otherWorkspace, connectClient } = await setupDaemonFixture({
      configJson: VALID_CONFIG,
    });
    const clientA = await connectClient("acp-a");
    const clientB = await connectClient("acp-b");

    const created = await clientA.call<SessionInfo>(SESSION_CREATE, {
      workspaceRoot,
      agentMode: "plan",
      requireConfiguredModel: true,
    });
    assert.equal(created.hostKind, "acp");
    assert.equal(created.agentMode, "plan");

    const attachA = await clientA.call<SessionAttachResult>(SESSION_ATTACH, {
      sessionId: created.sessionId,
    });
    assert.equal(attachA.session.agentMode, "plan");

    // Second client attaches to same live session; detaching clientA must keep it alive.
    await clientB.call(SESSION_ATTACH, { sessionId: created.sessionId });
    const detachA = await clientA.call<{ closed: boolean }>(SESSION_DETACH, {
      sessionId: created.sessionId,
      closeIfUnattached: true,
    });
    assert.equal(detachA.closed, false);

    // requireExisting rejects workspace mismatch on live sessions.
    await assert.rejects(
      () =>
        clientA.call(SESSION_CREATE, {
          sessionId: created.sessionId,
          workspaceRoot: otherWorkspace,
          requireExisting: true,
        }),
      /different workspace/i,
    );

    // Switch mode and detach last client with closeIfUnattached -> closes session.
    await clientB.call(SESSION_SET_MODE, { sessionId: created.sessionId, mode: "debug" });
    const detachB = await clientB.call<{ closed: boolean }>(SESSION_DETACH, {
      sessionId: created.sessionId,
      closeIfUnattached: true,
    });
    assert.equal(detachB.closed, true);

    // Reloading with requireExisting restores persisted mode and rejects missing IDs.
    const reloaded = await clientA.call<SessionInfo>(SESSION_CREATE, {
      sessionId: created.sessionId,
      workspaceRoot,
      requireExisting: true,
      requireConfiguredModel: true,
    });
    assert.equal(reloaded.agentMode, "debug");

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
      configJson: {
        schemaVersion: 1,
        providers: [
          {
            id: "missing-ext-inst",
            extensionId: "built-in/nonexistent",
            provider: "custom",
            config: {},
            models: [{ name: "m1" }],
          },
        ],
        activeModel: { providerId: "missing-ext-inst", name: "m1" },
      },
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

  it("handles provider.models.describe over RPC", async () => {
    const { connectClient } = await setupDaemonFixture({
      configJson: VALID_CONFIG,
    });
    const client = await connectClient("acp-desc");

    const described = await client.call<{ profile?: unknown }>(PROVIDER_MODELS_DESCRIBE, {
      instanceId: "fixture",
      modelName: "fixture-model",
    });
    assert.equal(typeof described, "object");
  });

  it("closes an unattached session on session.detach with closeIfUnattached while leaving sessions attached by another client open", async () => {
    const { workspaceRoot, connectClient } = await setupDaemonFixture({
      configJson: VALID_CONFIG,
    });
    const clientA = await connectClient("acp-orphan-a");
    const clientB = await connectClient("acp-orphan-b");

    // Case 1: created but never attached -> closeIfUnattached destroys it.
    const orphan = await clientA.call<{ sessionId: string }>(SESSION_CREATE, {
      workspaceRoot,
      requireConfiguredModel: true,
    });
    const orphanClose = await clientA.call<{ closed: boolean }>(SESSION_DETACH, {
      sessionId: orphan.sessionId,
      closeIfUnattached: true,
    });
    assert.equal(orphanClose.closed, true);

    // Case 2: attached by clientB -> unattached clientA cannot close it.
    const shared = await clientB.call<{ sessionId: string }>(SESSION_CREATE, {
      workspaceRoot,
      requireConfiguredModel: true,
    });
    await clientB.call(SESSION_ATTACH, { sessionId: shared.sessionId });
    const unattachedAttempt = await clientA.call<{ closed: boolean }>(SESSION_DETACH, {
      sessionId: shared.sessionId,
      closeIfUnattached: true,
    });
    assert.equal(unattachedAttempt.closed, false);

    const listed = await clientB.call<{ sessions: Array<{ sessionId: string }> }>(SESSION_LIST, {});
    assert.equal(
      listed.sessions.some((s) => s.sessionId === orphan.sessionId),
      false,
    );
    assert.equal(
      listed.sessions.some((s) => s.sessionId === shared.sessionId),
      true,
    );
  });

  it("echoes clientTurnId on session.turnFinished notifications", async () => {
    setLlmFetchTransportOverrideForTests(async () => {
      return new Response(
        `data: ${JSON.stringify({
          id: "turn-id-test",
          object: "chat.completion.chunk",
          created: 0,
          model: "fixture-model",
          choices: [{ index: 0, delta: { content: "Hi" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
        })}\n\ndata: [DONE]\n\n`,
        { headers: { "Content-Type": "text/event-stream" } },
      );
    });

    const { workspaceRoot, connectClient } = await setupDaemonFixture({
      configJson: VALID_CONFIG,
    });
    const client = await connectClient("acp-turn-id");
    const created = await client.call<SessionInfo>(SESSION_CREATE, {
      workspaceRoot,
      requireConfiguredModel: true,
    });
    await client.call(SESSION_ATTACH, { sessionId: created.sessionId });

    const finishedPromise = new Promise<SessionTurnFinishedParams>((resolve) => {
      client.onNotification((notification) => {
        if (notification.method === SESSION_TURN_FINISHED) {
          resolve(notification.params as unknown as SessionTurnFinishedParams);
        }
      });
    });

    await client.call(SESSION_SUBMIT_USER_TURN, {
      sessionId: created.sessionId,
      text: "Hello",
      clientTurnId: "acp-turn-42",
    });

    const finished = await finishedPromise;
    assert.equal(finished.sessionId, created.sessionId);
    assert.equal(finished.stopReason, "completed");
    assert.equal(finished.clientTurnId, "acp-turn-42");
  });

  it("refuses to destroy an unattached live session with an active turn on closeIfUnattached", async () => {
    let releaseLlm!: () => void;
    const llmStarted = new Promise<void>((resolve) => {
      releaseLlm = resolve;
    });
    let resolveLlm!: () => void;
    setLlmFetchTransportOverrideForTests(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { response_format?: unknown };
      if (body.response_format) {
        return new Response(
          `data: ${JSON.stringify({
            id: "title",
            object: "chat.completion.chunk",
            created: 0,
            model: "fixture-model",
            choices: [
              {
                index: 0,
                delta: { content: JSON.stringify({ title: "Busy" }) },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          })}\n\ndata: [DONE]\n\n`,
          { headers: { "Content-Type": "text/event-stream" } },
        );
      }
      releaseLlm();
      await new Promise<void>((resolve) => {
        resolveLlm = resolve;
      });
      return new Response(
        `data: ${JSON.stringify({
          id: "busy-turn",
          object: "chat.completion.chunk",
          created: 0,
          model: "fixture-model",
          choices: [{ index: 0, delta: { content: "Still alive" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
        })}\n\ndata: [DONE]\n\n`,
        { headers: { "Content-Type": "text/event-stream" } },
      );
    });

    const { workspaceRoot, connectClient } = await setupDaemonFixture({
      configJson: VALID_CONFIG,
    });
    const clientA = await connectClient("acp-busy-a");
    const clientB = await connectClient("acp-busy-b");
    const created = await clientA.call<SessionInfo>(SESSION_CREATE, {
      workspaceRoot,
      requireConfiguredModel: true,
    });
    await clientA.call(SESSION_ATTACH, { sessionId: created.sessionId });
    await clientA.call(SESSION_SUBMIT_USER_TURN, {
      sessionId: created.sessionId,
      text: "Long running turn",
    });
    await llmStarted;

    // Client A drops (leaving 0 attachments while the turn is still running on the daemon).
    clientA.close();
    await new Promise((resolve) => setTimeout(resolve, 30));

    // Unattached client B attempting closeIfUnattached must NOT destroy the busy live session.
    const result = await clientB.call<{ closed: boolean }>(SESSION_DETACH, {
      sessionId: created.sessionId,
      closeIfUnattached: true,
    });
    assert.equal(result.closed, false);

    const listed = await clientB.call<{ sessions: SessionInfo[] }>(SESSION_LIST, {});
    const live = listed.sessions.find((s) => s.sessionId === created.sessionId);
    assert.ok(live);
    assert.equal(live.isBusy, true);

    resolveLlm();
  });
});
