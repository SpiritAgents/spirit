import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterEach, describe, it } from "vitest";

import type { AgentSideConnection, SessionNotification } from "@agentclientprotocol/sdk";
import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import {
  PROVIDER_LIST_INSTANCES,
  SERVER_INITIALIZE,
  SESSION_ABORT,
  SESSION_ATTACH,
  SESSION_CREATE,
  SESSION_DETACH,
  SESSION_LIST,
  SESSION_SUBMIT_USER_TURN,
  SESSION_TITLE_UPDATED,
  SESSION_TURN_FINISHED,
  SESSION_WORKSPACE_CHANGED,
  type JsonRpcNotification,
  type SessionInfo,
} from "@spiritagent/server";
import { ServerRpcClient } from "@spiritagent/server/client";

import { jsonSchemaResponse, response } from "../../server/test/model-responses.js";
import { SpiritAcpAgent } from "../src/acp-agent.js";
import { AuthState } from "../src/auth/auth-state.js";
import { AcpDaemonConnection } from "../src/daemon-client.js";
import { SessionManager } from "../src/session-manager.js";
import { createDaemonTestFixture } from "./fixtures/daemon-fixture.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  setLlmFetchTransportOverrideForTests(undefined);
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

function sessionInfo(sessionId: string, overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    sessionId,
    workspaceRoot: "/tmp/ws",
    hostKind: "acp",
    createdAt: new Date().toISOString(),
    isBusy: false,
    approvalLevel: "default",
    model: "fixture-model",
    sessionKind: "default",
    attachmentCount: 0,
    ...overrides,
  };
}

function workspaceSkillMetadata(params?: Record<string, unknown>) {
  const root = String(params?.["workspaceRoot"] ?? "");
  const name = `skill-${path.basename(root)}`;
  return {
    skillEntries: [
      {
        enabled: true,
        source: {
          id: name,
          scope: "workspace",
          name,
          description: `Skill for ${root}`,
          path: path.join(root, ".agents", "skills", name, "SKILL.md"),
        },
      },
    ],
    extensionSkillEntries: [],
  };
}

function createSessionHarness(
  rpcCall: (method: string, params?: Record<string, unknown>) => Promise<unknown>,
  options: { workspaceRoot?: string; ensure?: () => void } = {},
) {
  const notifications = new Set<(notification: JsonRpcNotification) => void>();
  const disconnectListeners = new Set<(error: Error) => void>();
  const connectedListeners = new Set<(client: ServerRpcClient) => Promise<void> | void>();
  let connected = true;
  const client = { isConnected: () => connected, call: rpcCall } as unknown as ServerRpcClient;
  const ensureConnected = async () => {
    options.ensure?.();
    if (!connected) {
      connected = true;
      for (const listener of connectedListeners) await listener(client);
    }
    return client;
  };
  const daemon = {
    onNotification(listener: (n: JsonRpcNotification) => void) {
      notifications.add(listener);
      return () => notifications.delete(listener);
    },
    onDisconnect(listener: (error: Error) => void) {
      disconnectListeners.add(listener);
      return () => disconnectListeners.delete(listener);
    },
    onConnected(listener: (client: ServerRpcClient) => Promise<void> | void) {
      connectedListeners.add(listener);
      return () => connectedListeners.delete(listener);
    },
    close() {},
    ensureConnected,
    async call(method: string, params?: Record<string, unknown>) {
      if (!connected) await ensureConnected();
      return rpcCall(method, params);
    },
  } as unknown as AcpDaemonConnection;
  return {
    daemon,
    manager: new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: options.workspaceRoot ?? "/tmp/ws" },
      daemon,
    ),
    emit(method: string, params: Record<string, unknown>) {
      for (const listener of notifications) listener({ jsonrpc: "2.0", method, params });
    },
    disconnect(error: Error) {
      connected = false;
      for (const listener of disconnectListeners) listener(error);
    },
    reconnect: ensureConnected,
  };
}

it("replays only the visible body of dispatched user messages on load", async () => {
  const session = sessionInfo("replay");
  const tagged =
    "<dispatched_from_thread_id>thread</dispatched_from_thread_id>\n<user_message_at>timestamp</user_message_at>\nFollow up";
  const { daemon } = createSessionHarness(async (method) => {
    switch (method) {
      case PROVIDER_LIST_INSTANCES:
        return {
          instances: [
            { enabled: true, status: "ready", credentialsConfigured: true, models: [{}] },
          ],
        };
      case SESSION_CREATE:
        return session;
      case SESSION_ATTACH:
        return { session, snapshot: {} };
      case "session.exportArchive":
        return {
          llmHistory: ["user", "assistant"].map((role) => ({
            role,
            content: [{ type: "text", text: tagged }],
          })),
        };
      case "host.loadCliMetadata":
        return { skillEntries: [], extensionSkillEntries: [] };
      default:
        return {};
    }
  });
  const chunks: string[] = [];
  const agent = new SpiritAcpAgent(
    {
      async sessionUpdate({ update }: SessionNotification) {
        if (
          (update.sessionUpdate === "user_message_chunk" ||
            update.sessionUpdate === "agent_message_chunk") &&
          update.content.type === "text"
        ) {
          chunks.push(update.content.text);
        }
      },
    } as AgentSideConnection,
    { workspaceRoot: session.workspaceRoot, spiritDataDir: "/tmp/data" },
    new AuthState(true),
    daemon,
  );
  try {
    await agent.loadSession({
      sessionId: session.sessionId,
      cwd: session.workspaceRoot,
      mcpServers: [],
    });
    assert.deepEqual(chunks, ["Follow up", tagged]);
  } finally {
    await agent.shutdown();
  }
});

describe("ACP SessionManager concurrency and reconnect edge cases", () => {
  it("waits for an in-flight cancel abort before submitting a new prompt so stale cancelled notifications cannot settle it", async () => {
    let releaseAbort!: () => void;
    const abortStarted = new Promise<void>((resolve) => {
      releaseAbort = resolve;
    });
    let resolveAbortRpc!: () => void;
    const submittedTurns: string[] = [];
    let activeClientTurnId: string | undefined;

    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case "session.create":
          return sessionInfo("sess-1");
        case "session.attach":
          return {
            session: sessionInfo("sess-1", { attachmentCount: 1 }),
            snapshot: {},
          };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case "session.runSessionStart":
          return { ok: true };
        case SESSION_ABORT:
          releaseAbort();
          await new Promise<void>((resolve) => {
            resolveAbortRpc = resolve;
          });
          // Daemon broadcasts cancelled before replying to session.abort
          emit(SESSION_TURN_FINISHED, {
            sessionId: "sess-1",
            stopReason: "cancelled",
            ...(activeClientTurnId ? { clientTurnId: activeClientTurnId } : {}),
          });
          activeClientTurnId = undefined;
          return { ok: true };
        case SESSION_SUBMIT_USER_TURN: {
          submittedTurns.push(String(params?.["text"] ?? ""));
          const turnId =
            typeof params?.["clientTurnId"] === "string" ? params["clientTurnId"] : undefined;
          activeClientTurnId = turnId;
          if (submittedTurns.length === 2) {
            queueMicrotask(() => {
              emit(SESSION_TURN_FINISHED, {
                sessionId: "sess-1",
                stopReason: "completed",
                ...(turnId ? { clientTurnId: turnId } : {}),
              });
            });
          }
          return { accepted: true };
        }
        case SESSION_DETACH:
          return { closed: true };
        default:
          return {};
      }
    };

    const { manager, emit } = createSessionHarness(rpcCall);
    const created = await manager.createSession("/tmp/ws", () => {});

    const prompt1 = manager.runPrompt(created.sessionId, "First", [], []);
    await Promise.resolve();
    const cancelPromise = manager.cancel(created.sessionId);
    await abortStarted;

    const prompt2 = manager.runPrompt(created.sessionId, "Second", [], []);
    assert.deepEqual(submittedTurns, ["First"]);

    resolveAbortRpc();
    await cancelPromise;

    assert.equal(await prompt1, "cancelled");
    assert.equal(await prompt2, "end_turn");
    assert.deepEqual(submittedTurns, ["First", "Second"]);
    await manager.shutdown();
  });

  it("reattaches tracked sessions after a dropped daemon socket so subsequent prompts and closeIfUnattached succeed", async () => {
    const f = await createDaemonTestFixture();
    cleanups.push(() => f.dispose());

    setLlmFetchTransportOverrideForTests(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { response_format?: unknown };
      if (body.response_format) {
        return jsonSchemaResponse({ title: "Reconnect Test" });
      }
      return response("Reconnected reply.");
    });

    const token = (
      await readFile(path.join(f.config.spiritDataDir, "server.token"), "utf8")
    ).trim();
    const openedClients: ServerRpcClient[] = [];
    const daemonConn = new AcpDaemonConnection({
      dataDir: f.config.spiritDataDir,
      workspaceRoot: f.config.workspaceRoot,
      clientId: "acp-reconnect-test",
      connect: async () => {
        const client = new ServerRpcClient({
          url: `ws://127.0.0.1:${f.daemon.port}`,
          token,
        });
        await client.connect();
        openedClients.push(client);
        return client;
      },
    });
    cleanups.push(async () => daemonConn.close());

    const manager = new SessionManager(f.config, daemonConn);
    cleanups.push(() => manager.shutdown());

    const { sessionId } = await manager.createSession(f.config.workspaceRoot, () => {});
    assert.equal(openedClients.length, 1);

    const dropped = new Promise<Error>((resolve) => {
      daemonConn.onDisconnect(resolve);
    });
    openedClients[0]!.close();
    await dropped;

    const stopReason = await manager.runPrompt(sessionId, "After drop", [], []);
    assert.equal(stopReason, "end_turn");
    assert.equal(openedClients.length, 2);

    await manager.closeSession(sessionId);
    const probe = f.createConnection("probe");
    const listed = await probe.call<{ sessions: SessionInfo[] }>(SESSION_LIST, {});
    assert.equal(
      listed.sessions.some((s) => s.sessionId === sessionId),
      false,
    );
  });

  it("keeps the session tracked when session.detach fails so a subsequent close or shutdown retries", async () => {
    let detachAttempts = 0;
    const rpcCall = async (method: string) => {
      switch (method) {
        case "session.create":
          return sessionInfo("sess-retry");
        case "session.attach":
          return {
            session: sessionInfo("sess-retry", { attachmentCount: 1 }),
            snapshot: {},
          };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case "session.runSessionStart":
          return { ok: true };
        case SESSION_DETACH:
          detachAttempts += 1;
          if (detachAttempts === 1) {
            throw new Error("transient detach error");
          }
          return { closed: true };
        default:
          return {};
      }
    };

    const { manager } = createSessionHarness(rpcCall);
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    await assert.rejects(() => manager.closeSession(sessionId), /transient detach error/);
    assert.ok(manager.getSession(sessionId));

    await manager.shutdown();
    assert.equal(detachAttempts, 2);
    assert.equal(manager.getSession(sessionId), undefined);
  });

  it("blocks concurrent AcpDaemonConnection calls until server.initialize and onConnected complete", async () => {
    const callOrder: string[] = [];
    let releaseInit!: () => void;
    const initStarted = new Promise<void>((resolve) => {
      releaseInit = resolve;
    });
    let resolveInit!: () => void;

    const fakeClient = {
      isConnected: () => true,
      onNotification: () => () => {},
      onDisconnect: () => () => {},
      close: () => {},
      call: async (method: string) => {
        callOrder.push(method);
        if (method === SERVER_INITIALIZE) {
          releaseInit();
          await new Promise<void>((resolve) => {
            resolveInit = resolve;
          });
          return {
            protocolVersion: 1,
            instanceId: "inst",
            version: "0.0.0",
            startedAt: "",
            dataDir: "",
          };
        }
        return { ok: true };
      },
    } as unknown as ServerRpcClient;

    const conn = new AcpDaemonConnection({
      dataDir: "/tmp/data",
      workspaceRoot: "/tmp/ws",
      connect: async () => fakeClient,
    });
    conn.onConnected(async () => {
      callOrder.push("onConnected");
    });

    const first = conn.call("first.rpc");
    await initStarted;

    // Calls must wait for both server.initialize and onConnected.
    const second = conn.call("second.rpc");
    await Promise.resolve();
    assert.deepEqual(callOrder, [SERVER_INITIALIZE]);

    resolveInit();
    await Promise.all([first, second]);
    assert.deepEqual(callOrder.slice(0, 2), [SERVER_INITIALIZE, "onConnected"]);
    assert.deepEqual(callOrder.slice(2).sort(), ["first.rpc", "second.rpc"]);
    conn.close();
  });

  it("aborts a still-busy daemon turn after reconnect or failed cancel instead of letting the previous turn settle the new prompt", async () => {
    let remoteBusy = false;
    let failNextAbort = false;
    let abortCalls = 0;
    const submittedTurns: string[] = [];
    let lastClientTurnId: string | undefined;

    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return sessionInfo("sess-busy", { isBusy: remoteBusy });
        case SESSION_ATTACH:
          return {
            session: sessionInfo("sess-busy", { isBusy: remoteBusy, attachmentCount: 1 }),
            snapshot: {},
          };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case "session.runSessionStart":
          return { ok: true };
        case SESSION_ABORT:
          abortCalls += 1;
          if (failNextAbort) {
            failNextAbort = false;
            throw new Error("abort failed transiently");
          }
          remoteBusy = false;
          emit(SESSION_TURN_FINISHED, { sessionId: "sess-busy", stopReason: "cancelled" });
          return { ok: true };
        case SESSION_SUBMIT_USER_TURN:
          submittedTurns.push(String(params?.["text"] ?? ""));
          lastClientTurnId =
            typeof params?.["clientTurnId"] === "string" ? params["clientTurnId"] : undefined;
          if (remoteBusy) {
            return { queued: true, position: 1 };
          }
          remoteBusy = true;
          return { accepted: true };
        case SESSION_DETACH:
          return { closed: true };
        default:
          return {};
      }
    };

    const { manager, emit, disconnect } = createSessionHarness(rpcCall);
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    const prompt1 = manager.runPrompt(sessionId, "Turn 1", [], []);
    await Promise.resolve();
    assert.equal(remoteBusy, true);
    disconnect(new Error("socket dropped"));
    await assert.rejects(() => prompt1, /socket dropped/);

    const prompt2 = manager.runPrompt(sessionId, "Turn 2", [], []);
    await setImmediate();
    assert.equal(abortCalls, 1);
    assert.deepEqual(submittedTurns, ["Turn 1", "Turn 2"]);

    failNextAbort = true;
    await manager.cancel(sessionId);
    assert.equal(await prompt2, "cancelled");
    assert.equal(abortCalls, 2);
    assert.equal(remoteBusy, true);

    const prompt3 = manager.runPrompt(sessionId, "Turn 3", [], []);
    await setImmediate();
    assert.equal(abortCalls, 3);
    emit(SESSION_TURN_FINISHED, {
      sessionId,
      stopReason: "completed",
      clientTurnId: lastClientTurnId,
    });
    assert.equal(await prompt3, "end_turn");

    await manager.shutdown();
  });

  it("does not leak an unhandled rejection when the daemon disconnects mid-submitUserTurn", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    cleanups.push(async () => {
      process.off("unhandledRejection", onUnhandled);
    });

    const rpcCall = async (method: string) => {
      switch (method) {
        case SESSION_CREATE:
          return sessionInfo("sess-drop");
        case SESSION_ATTACH:
          return {
            session: sessionInfo("sess-drop", { attachmentCount: 1 }),
            snapshot: {},
          };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case "session.runSessionStart":
          return { ok: true };
        case SESSION_SUBMIT_USER_TURN: {
          const dropError = new Error("connection lost during submit");
          disconnect(dropError);
          throw dropError;
        }
        case SESSION_DETACH:
          return { closed: true };
        default:
          return {};
      }
    };

    const { manager, disconnect } = createSessionHarness(rpcCall);
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    await assert.rejects(
      () => manager.runPrompt(sessionId, "Hello", [], []),
      /connection lost during submit/,
    );
    await setImmediate();
    assert.deepEqual(unhandled, []);
    await manager.shutdown();
  });

  it("rejects runPrompt immediately when reattach fails after disconnect instead of hanging", async () => {
    let failReattach = false;
    let submitCalls = 0;

    const rpcCall = async (method: string) => {
      switch (method) {
        case SESSION_CREATE:
          if (failReattach) {
            throw new Error("stored session missing");
          }
          return sessionInfo("sess-gone");
        case SESSION_ATTACH:
          if (failReattach) {
            throw new Error("session not found: sess-gone");
          }
          return {
            session: sessionInfo("sess-gone", { attachmentCount: 1 }),
            snapshot: {},
          };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case "session.runSessionStart":
          return { ok: true };
        case SESSION_SUBMIT_USER_TURN:
          submitCalls += 1;
          return { accepted: true };
        default:
          return {};
      }
    };

    const { manager, disconnect } = createSessionHarness(rpcCall);
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    failReattach = true;
    disconnect(new Error("socket dropped"));

    await assert.rejects(
      () => manager.runPrompt(sessionId, "Should fail", [], []),
      /Session sess-gone not found/,
    );
    assert.equal(submitCalls, 0);
    await manager.shutdown();
  });

  it("waits for an in-flight createSession during shutdown and detaches the created session", async () => {
    let releaseCreate!: () => void;
    const createStarted = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    let resolveCreate!: () => void;
    const detached: Array<{ sessionId: string; closeIfUnattached: boolean }> = [];

    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          releaseCreate();
          await new Promise<void>((resolve) => {
            resolveCreate = resolve;
          });
          return sessionInfo("sess-inflight-create");
        case SESSION_ATTACH:
          return {
            session: sessionInfo("sess-inflight-create", { attachmentCount: 1 }),
            snapshot: {},
          };
        case SESSION_DETACH:
          detached.push({
            sessionId: String(params?.["sessionId"] ?? ""),
            closeIfUnattached: Boolean(params?.["closeIfUnattached"]),
          });
          return { closed: true };
        default:
          return {};
      }
    };

    const { manager } = createSessionHarness(rpcCall);

    const createPromise = manager.createSession("/tmp/ws", () => {});
    await createStarted;

    const shutdownPromise = manager.shutdown();
    await Promise.resolve();
    assert.deepEqual(detached, []);

    resolveCreate();
    await assert.rejects(() => createPromise, /shutting down/i);
    await shutdownPromise;

    assert.deepEqual(detached, [{ sessionId: "sess-inflight-create", closeIfUnattached: true }]);
  });

  it("preserves turnActive when closeSession fails so a subsequent prompt still aborts the live daemon turn", async () => {
    let abortCalls = 0;
    let detachCalls = 0;
    let lastClientTurnId: string | undefined;
    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return sessionInfo("sess-close-fail");
        case SESSION_ATTACH:
          return {
            session: sessionInfo("sess-close-fail", { attachmentCount: 1 }),
            snapshot: {},
          };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case "session.runSessionStart":
          return { ok: true };
        case SESSION_SUBMIT_USER_TURN:
          lastClientTurnId =
            typeof params?.["clientTurnId"] === "string" ? params["clientTurnId"] : undefined;
          return { accepted: true };
        case SESSION_ABORT:
          abortCalls += 1;
          emit(SESSION_TURN_FINISHED, { sessionId: "sess-close-fail", stopReason: "cancelled" });
          return { ok: true };
        case SESSION_DETACH:
          detachCalls += 1;
          if (detachCalls === 1) {
            throw new Error("detach rejected");
          }
          return { closed: true };
        default:
          return {};
      }
    };

    const { manager, emit } = createSessionHarness(rpcCall);
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    const prompt1 = manager.runPrompt(sessionId, "First", [], []);
    await Promise.resolve();
    await assert.rejects(() => manager.closeSession(sessionId), /detach rejected/);
    assert.equal(await prompt1, "cancelled");

    const prompt2 = manager.runPrompt(sessionId, "Second", [], []);
    await setImmediate();
    assert.equal(abortCalls, 1);
    emit(SESSION_TURN_FINISHED, {
      sessionId,
      stopReason: "completed",
      clientTurnId: lastClientTurnId,
    });
    assert.equal(await prompt2, "end_turn");

    await manager.shutdown();
  });

  it("does not cancel an in-flight prompt waiter when a superseding runPrompt fails ensureConnected", async () => {
    let failEnsureConnected = false;
    let lastClientTurnId: string | undefined;
    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return sessionInfo("sess-no-premature-cancel");
        case SESSION_ATTACH:
          return {
            session: sessionInfo("sess-no-premature-cancel", { attachmentCount: 1 }),
            snapshot: {},
          };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case "session.runSessionStart":
          return { ok: true };
        case SESSION_SUBMIT_USER_TURN:
          lastClientTurnId =
            typeof params?.["clientTurnId"] === "string" ? params["clientTurnId"] : undefined;
          return { accepted: true };
        case SESSION_DETACH:
          return { closed: true };
        default:
          return {};
      }
    };

    const { manager, emit } = createSessionHarness(rpcCall, {
      ensure: () => {
        if (failEnsureConnected) throw new Error("daemon temporarily unreachable");
      },
    });
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    const prompt1 = manager.runPrompt(sessionId, "First", [], []);
    await Promise.resolve();

    failEnsureConnected = true;
    await assert.rejects(
      () => manager.runPrompt(sessionId, "Second", [], []),
      /daemon temporarily unreachable/,
    );

    emit(SESSION_TURN_FINISHED, {
      sessionId,
      stopReason: "completed",
      clientTurnId: lastClientTurnId,
    });
    assert.equal(await prompt1, "end_turn");
    await manager.shutdown();
  });

  it("cleans up the created daemon session via closeIfUnattached when session.attach fails", async () => {
    const detached: Array<{ sessionId: string; closeIfUnattached: boolean }> = [];
    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return sessionInfo("sess-attach-fail");
        case SESSION_ATTACH:
          throw new Error("attach failed");
        case SESSION_DETACH:
          detached.push({
            sessionId: String(params?.["sessionId"] ?? ""),
            closeIfUnattached: Boolean(params?.["closeIfUnattached"]),
          });
          return { closed: true };
        default:
          return {};
      }
    };

    const { manager } = createSessionHarness(rpcCall);

    await assert.rejects(() => manager.createSession("/tmp/ws", () => {}), /attach failed/);
    assert.deepEqual(detached, [{ sessionId: "sess-attach-fail", closeIfUnattached: true }]);
    await manager.shutdown();
  });

  it("correlates queued turns by clientTurnId so post-abort queued prompts settle without hanging", async () => {
    let lastClientTurnId: string | undefined;
    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return sessionInfo("sess-queued");
        case SESSION_ATTACH:
          return {
            session: sessionInfo("sess-queued", { attachmentCount: 1 }),
            snapshot: {},
          };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case "session.runSessionStart":
          return { ok: true };
        case SESSION_SUBMIT_USER_TURN:
          lastClientTurnId =
            typeof params?.["clientTurnId"] === "string" ? params["clientTurnId"] : undefined;
          // Simulate post-abort runtime.isBusy() queueing where no prior turnFinished will fire.
          return { queued: true, position: 1 };
        case SESSION_DETACH:
          return { closed: true };
        default:
          return {};
      }
    };

    const { manager, emit } = createSessionHarness(rpcCall);
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    const prompt = manager.runPrompt(sessionId, "Queued after abort", [], []);
    await setImmediate();

    // A stale notification for an unrelated turn id must be ignored.
    emit(SESSION_TURN_FINISHED, {
      sessionId,
      stopReason: "cancelled",
      clientTurnId: "some-older-turn",
    });

    emit(SESSION_TURN_FINISHED, {
      sessionId,
      stopReason: "completed",
      clientTurnId: lastClientTurnId,
    });
    assert.equal(await prompt, "end_turn");
    await manager.shutdown();
  });

  it("serializes cancel abort after an in-flight submitUserTurn so the submitted turn is aborted", async () => {
    const order: string[] = [];
    let releaseSubmitStarted!: () => void;
    const submitStarted = new Promise<void>((resolve) => {
      releaseSubmitStarted = resolve;
    });
    let resolveSubmit!: () => void;

    const rpcCall = async (method: string) => {
      switch (method) {
        case SESSION_CREATE:
          return sessionInfo("sess-cancel-mid-submit");
        case SESSION_ATTACH:
          return {
            session: sessionInfo("sess-cancel-mid-submit", { attachmentCount: 1 }),
            snapshot: {},
          };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case "session.runSessionStart":
          return { ok: true };
        case SESSION_SUBMIT_USER_TURN:
          order.push("submit:start");
          releaseSubmitStarted();
          await new Promise<void>((resolve) => {
            resolveSubmit = resolve;
          });
          order.push("submit:done");
          return { accepted: true };
        case SESSION_ABORT:
          order.push("abort");
          return { ok: true };
        case SESSION_DETACH:
          return { closed: true };
        default:
          return {};
      }
    };

    const { manager } = createSessionHarness(rpcCall);
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    const prompt = manager.runPrompt(sessionId, "Slow submit", [], []);
    await submitStarted;

    const cancelPromise = manager.cancel(sessionId);
    await Promise.resolve();
    assert.deepEqual(order, ["submit:start"]);

    resolveSubmit();
    await cancelPromise;
    assert.equal(await prompt, "cancelled");
    assert.deepEqual(order, ["submit:start", "submit:done", "abort"]);
    await manager.shutdown();
  });

  it("cleans up the daemon session with closeIfUnattached when reattach fails on session.attach after restoring from disk", async () => {
    let attachAttemptAfterDrop = 0;
    const detached: Array<{ sessionId: string; closeIfUnattached: boolean }> = [];

    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return sessionInfo("sess-reattach-attach-fail");
        case SESSION_ATTACH:
          if (attachAttemptAfterDrop > 0) {
            const attempt = attachAttemptAfterDrop++;
            if (attempt === 1) {
              throw new Error("session not found: sess-reattach-attach-fail");
            }
            throw new Error("attach failed during reattach");
          }
          return {
            session: sessionInfo("sess-reattach-attach-fail", { attachmentCount: 1 }),
            snapshot: {},
          };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case "session.runSessionStart":
          return { ok: true };
        case SESSION_DETACH:
          detached.push({
            sessionId: String(params?.["sessionId"] ?? ""),
            closeIfUnattached: Boolean(params?.["closeIfUnattached"]),
          });
          return { closed: true };
        default:
          return {};
      }
    };

    const { manager, disconnect } = createSessionHarness(rpcCall);
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    attachAttemptAfterDrop = 1;
    disconnect(new Error("socket dropped"));

    await assert.rejects(
      () => manager.runPrompt(sessionId, "After drop", [], []),
      /Session sess-reattach-attach-fail not found/,
    );
    assert.deepEqual(detached, [
      { sessionId: "sess-reattach-attach-fail", closeIfUnattached: true },
    ]);
    await manager.shutdown();
  });

  it("serializes loadSession after an in-flight closeSession so close cannot delete the reopened session", async () => {
    const order: string[] = [];
    let releaseDetachStarted!: () => void;
    const detachStarted = new Promise<void>((resolve) => {
      releaseDetachStarted = resolve;
    });
    let resolveDetach!: () => void;
    let createCount = 0;

    const rpcCall = async (method: string) => {
      switch (method) {
        case SESSION_CREATE:
          createCount += 1;
          order.push(`create:${createCount}`);
          return sessionInfo("sess-reopen");
        case SESSION_ATTACH:
          order.push(`attach:${createCount}`);
          return {
            session: sessionInfo("sess-reopen", { attachmentCount: 1 }),
            snapshot: {},
          };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case "session.runSessionStart":
          return { ok: true };
        case "session.exportArchive":
          return { llmHistory: [] };
        case SESSION_DETACH:
          if (createCount === 1) {
            order.push("detach:start");
            releaseDetachStarted();
            await new Promise<void>((resolve) => {
              resolveDetach = resolve;
            });
            order.push("detach:done");
          }
          return { closed: true };
        default:
          return {};
      }
    };

    const { manager } = createSessionHarness(rpcCall);
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    const closePromise = manager.closeSession(sessionId);
    await detachStarted;

    const loadPromise = manager.loadSession(sessionId, "/tmp/ws", () => {});
    await Promise.resolve();
    assert.deepEqual(order, ["create:1", "attach:1", "detach:start"]);

    resolveDetach();
    await closePromise;
    await loadPromise;

    assert.deepEqual(order, [
      "create:1",
      "attach:1",
      "detach:start",
      "detach:done",
      "create:2",
      "attach:2",
    ]);
    assert.ok(manager.getSession(sessionId));
    await manager.shutdown();
  });

  it("preserves ownedTurnId across reconnect when snapshot.isBusy is true even if SessionInfo.isBusy is false", async () => {
    let attaches = 0;
    const abortPayloads: Array<Record<string, unknown>> = [];
    let lastClientTurnId: string | undefined;

    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return sessionInfo("sess-snapshot-busy");
        case SESSION_ATTACH:
          return {
            session: sessionInfo("sess-snapshot-busy", { attachmentCount: 1 }),
            snapshot: { isBusy: ++attaches > 1 },
          };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case "session.runSessionStart":
          return { ok: true };
        case SESSION_ABORT:
          abortPayloads.push({ ...params });
          return { ok: true };
        case SESSION_SUBMIT_USER_TURN:
          lastClientTurnId =
            typeof params?.["clientTurnId"] === "string" ? params["clientTurnId"] : undefined;
          return { accepted: true };
        case SESSION_DETACH:
          return { closed: true };
        default:
          return {};
      }
    };

    const { manager, emit, disconnect } = createSessionHarness(rpcCall);
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    const prompt1 = manager.runPrompt(sessionId, "Before disconnect", [], []);
    await Promise.resolve();
    const firstTurnId = lastClientTurnId;
    assert.ok(firstTurnId);

    disconnect(new Error("socket dropped"));
    await assert.rejects(() => prompt1, /socket dropped/);

    const prompt2 = manager.runPrompt(sessionId, "After busy snapshot", [], []);
    await setImmediate();
    assert.deepEqual(abortPayloads, [{ sessionId, clientTurnId: firstTurnId }]);
    emit(SESSION_TURN_FINISHED, {
      sessionId,
      stopReason: "completed",
      clientTurnId: lastClientTurnId,
    });
    assert.equal(await prompt2, "end_turn");
    await manager.shutdown();
  });

  it("allows retried delivery of an interaction request after releaseInteractionRequest", async () => {
    const deliveredApprovals: string[] = [];
    const rpcCall = async (method: string) => {
      switch (method) {
        case SESSION_CREATE:
          return sessionInfo("sess-retry-approval");
        case SESSION_ATTACH:
          return {
            session: sessionInfo("sess-retry-approval", { attachmentCount: 1 }),
            snapshot: {},
          };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case "session.runSessionStart":
          return { ok: true };
        case SESSION_DETACH:
          return { closed: true };
        default:
          return {};
      }
    };

    const { manager, emit } = createSessionHarness(rpcCall);
    const { sessionId } = await manager.createSession("/tmp/ws", (_sid, event) => {
      if (event.kind === "approval-requested" && event.approval.requestId) {
        deliveredApprovals.push(event.approval.requestId);
      }
    });

    const approval = {
      requestId: "req-1",
      toolName: "execute",
      summary: "Run command",
      arguments: { command: "echo hi" },
    };

    emit("runtime.event", { sessionId, event: { kind: "approval-requested", approval } });
    emit("session.snapshot", { sessionId, snapshot: { currentPendingApproval: approval } });
    assert.deepEqual(deliveredApprovals, ["req-1"]);

    manager.releaseInteractionRequest(sessionId, "approval", "req-1");
    emit("session.snapshot", { sessionId, snapshot: { currentPendingApproval: approval } });
    assert.deepEqual(deliveredApprovals, ["req-1", "req-1"]);

    await manager.shutdown();
  });

  it("refreshes skill catalog on reconnect without deadlocking AcpDaemonConnection when the workspace changes", async () => {
    let workspaceRoot = "/tmp/ws";
    const disconnectHandlers = new Set<(error: Error) => void>();

    const makeMockClient = () => {
      let isOpen = true;
      return {
        isConnected: () => isOpen,
        onNotification: () => () => {},
        onDisconnect(listener: (error: Error) => void) {
          disconnectHandlers.add(listener);
          return () => disconnectHandlers.delete(listener);
        },
        close() {
          isOpen = false;
        },
        async call(method: string, params?: Record<string, unknown>) {
          switch (method) {
            case SERVER_INITIALIZE:
              return {
                protocolVersion: 1,
                instanceId: "inst",
                version: "0.0.0",
                startedAt: "",
                dataDir: "",
              };
            case SESSION_CREATE:
              return sessionInfo("sess-reattach-workspace", { workspaceRoot });
            case SESSION_ATTACH:
              return {
                session: sessionInfo("sess-reattach-workspace", {
                  workspaceRoot,
                  attachmentCount: 1,
                }),
                snapshot: {},
              };
            case "host.loadCliMetadata":
              return workspaceSkillMetadata(params);
            case SESSION_DETACH:
              return { closed: true };
            default:
              return {};
          }
        },
      } as unknown as ServerRpcClient;
    };

    let currentClient: ServerRpcClient | undefined;
    const daemonConn = new AcpDaemonConnection({
      dataDir: "/tmp/data",
      workspaceRoot,
      connect: async () => {
        currentClient = makeMockClient();
        return currentClient;
      },
    });
    const manager = new SessionManager({ spiritDataDir: "/tmp/data", workspaceRoot }, daemonConn);

    const created = await manager.createSession(workspaceRoot, () => {});
    assert.deepEqual(
      created.enabledSkillCatalog.map((s) => s.name),
      ["skill-ws"],
    );

    currentClient?.close();
    for (const listener of disconnectHandlers) {
      listener(new Error("socket dropped"));
    }

    // Reattachment runs inside onConnected. Calling ensureConnected again would deadlock.
    workspaceRoot = "/tmp/new-ws";
    await daemonConn.ensureConnected();
    assert.deepEqual(
      manager.getSession(created.sessionId)?.enabledSkillCatalog.map((s) => s.name),
      ["skill-new-ws"],
    );

    await manager.shutdown();
    daemonConn.close();
  });

  it("sends clientTurnId on cancel, skips duplicate/late unscoped aborts, and ignores other clients' turnFinished", async () => {
    const abortPayloads: Array<Record<string, unknown>> = [];
    let failNextAbort = false;
    let lastClientTurnId: string | undefined;

    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return sessionInfo("sess-scoped-cancel");
        case SESSION_ATTACH:
          return {
            session: sessionInfo("sess-scoped-cancel", { attachmentCount: 1 }),
            snapshot: {},
          };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case "session.runSessionStart":
          return { ok: true };
        case SESSION_SUBMIT_USER_TURN:
          lastClientTurnId =
            typeof params?.["clientTurnId"] === "string" ? params["clientTurnId"] : undefined;
          return { queued: true, position: 1 };
        case SESSION_ABORT:
          abortPayloads.push({ ...params });
          if (failNextAbort) {
            failNextAbort = false;
            throw new Error("transient abort failure");
          }
          return { ok: true, outcome: "cancelled-queued", clientTurnId: params?.["clientTurnId"] };
        case SESSION_DETACH:
          return { closed: true };
        default:
          return {};
      }
    };

    const { manager, emit } = createSessionHarness(rpcCall);
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    await manager.cancel(sessionId);
    assert.deepEqual(abortPayloads, []);

    const prompt = manager.runPrompt(sessionId, "Queued ACP turn", [], []);
    await Promise.resolve();
    const submittedId = lastClientTurnId;
    assert.ok(submittedId);

    failNextAbort = true;
    await manager.cancel(sessionId);
    assert.equal(await prompt, "cancelled");
    assert.deepEqual(abortPayloads, [{ sessionId, clientTurnId: submittedId }]);

    emit(SESSION_TURN_FINISHED, {
      sessionId,
      stopReason: "completed",
      clientTurnId: "other-client-turn",
    });

    await manager.cancel(sessionId);
    assert.deepEqual(abortPayloads, [
      { sessionId, clientTurnId: submittedId },
      { sessionId, clientTurnId: submittedId },
    ]);

    await manager.cancel(sessionId);
    assert.equal(abortPayloads.length, 2);

    await manager.shutdown();
  });

  it("never sends an unscoped abort after loadSession or reconnect on another client's busy session", async () => {
    const abortPayloads: Array<Record<string, unknown>> = [];
    let lastClientTurnId: string | undefined;

    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return sessionInfo("sess-other-client-busy", {
            hostKind: "cli",
            isBusy: true,
            attachmentCount: 1,
          });
        case SESSION_ATTACH:
          return {
            session: sessionInfo("sess-other-client-busy", {
              hostKind: "cli",
              isBusy: true,
              attachmentCount: 2,
            }),
            snapshot: { isBusy: true },
          };
        case "session.exportArchive":
          return { llmHistory: [] };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case SESSION_ABORT:
          abortPayloads.push({ ...params });
          return { ok: true };
        case SESSION_SUBMIT_USER_TURN:
          lastClientTurnId =
            typeof params?.["clientTurnId"] === "string" ? params["clientTurnId"] : undefined;
          return { queued: true, position: 1 };
        case SESSION_DETACH:
          return { closed: false };
        default:
          return {};
      }
    };

    const { manager, emit, disconnect, reconnect } = createSessionHarness(rpcCall);
    const loaded = await manager.loadSession("sess-other-client-busy", "/tmp/ws", () => {});

    await manager.cancel(loaded.sessionId);
    assert.deepEqual(abortPayloads, []);

    disconnect(new Error("transient drop"));
    await reconnect();

    await manager.cancel(loaded.sessionId);
    assert.deepEqual(abortPayloads, []);

    const prompt = manager.runPrompt(loaded.sessionId, "Queued ACP prompt", [], []);
    await setImmediate();
    assert.deepEqual(abortPayloads, []);
    emit(SESSION_TURN_FINISHED, {
      sessionId: loaded.sessionId,
      stopReason: "completed",
      clientTurnId: lastClientTurnId,
    });
    assert.equal(await prompt, "end_turn");

    await manager.shutdown();
  });

  it("preserves ownedTurnId across reconnect when session.attach reports queuedTurns > 0 during persist gap", async () => {
    let attaches = 0;
    const abortPayloads: Array<Record<string, unknown>> = [];
    let lastClientTurnId: string | undefined;

    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return sessionInfo("sess-queued-reattach");
        case SESSION_ATTACH:
          return {
            session: sessionInfo("sess-queued-reattach", {
              queuedTurns: ++attaches > 1 ? 1 : 0,
              attachmentCount: 1,
            }),
            snapshot: { isBusy: false },
          };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case SESSION_SUBMIT_USER_TURN:
          lastClientTurnId =
            typeof params?.["clientTurnId"] === "string" ? params["clientTurnId"] : undefined;
          return { queued: true, position: 1 };
        case SESSION_ABORT:
          abortPayloads.push({ ...params });
          return { ok: true, outcome: "cancelled-queued", clientTurnId: params?.["clientTurnId"] };
        case SESSION_DETACH:
          return { closed: true };
        default:
          return {};
      }
    };

    const { manager, disconnect, reconnect } = createSessionHarness(rpcCall);
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    const prompt = manager.runPrompt(sessionId, "Queued before gap", [], []);
    await Promise.resolve();
    const turnId = lastClientTurnId;
    assert.ok(turnId);

    disconnect(new Error("socket dropped"));
    await assert.rejects(() => prompt, /socket dropped/);

    // Reconnect lands in the persist() -> drainQueue() gap (isBusy: false, queuedTurns: 1).
    await reconnect();
    await manager.cancel(sessionId);
    assert.deepEqual(abortPayloads, [{ sessionId, clientTurnId: turnId }]);

    await manager.shutdown();
  });

  it("updates workspaceRoot and refreshes enabledSkillCatalog on session.workspaceChanged and reattachSessions drift", async () => {
    const resolveSkillCalls: Array<Record<string, unknown>> = [];
    const metadataCalls: Array<Record<string, unknown>> = [];
    let currentDaemonWorkspace = "/tmp/ws-initial";

    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return sessionInfo("sess-ws", { workspaceRoot: currentDaemonWorkspace });
        case SESSION_ATTACH:
          return {
            session: sessionInfo("sess-ws", {
              workspaceRoot: currentDaemonWorkspace,
              attachmentCount: 1,
            }),
            snapshot: {},
          };
        case "host.loadCliMetadata":
          metadataCalls.push({ ...params });
          return workspaceSkillMetadata(params);
        case "host.resolveActiveSkill": {
          resolveSkillCalls.push({ ...params });
          return {
            id: "skill:user",
            name: "skill-user",
            path: "/tmp/user/SKILL.md",
            body: "User skill body",
          };
        }
        case "session.runSessionStart":
          return { ok: true };
        case SESSION_DETACH:
          return { closed: true };
        default:
          return {};
      }
    };

    const { manager, emit, disconnect, reconnect } = createSessionHarness(rpcCall, {
      workspaceRoot: "/tmp/ws-initial",
    });
    const created = await manager.createSession("/tmp/ws-initial", () => {});
    assert.equal(created.workspaceRoot, "/tmp/ws-initial");
    assert.deepEqual(
      created.enabledSkillCatalog.map((s) => s.name),
      ["skill-ws-initial"],
    );

    currentDaemonWorkspace = "/tmp/ws-live-move";
    emit(SESSION_WORKSPACE_CHANGED, {
      sessionId: created.sessionId,
      sessionKind: "default",
      previousWorkspaceRoot: "/tmp/ws-initial",
      workspaceRoot: "/tmp/ws-live-move",
      workspaceBinding: "project",
      workLocation: "local",
      updatedAtUnixMs: Date.now(),
    });
    await setImmediate();

    assert.equal(manager.getSession(created.sessionId)?.workspaceRoot, "/tmp/ws-live-move");
    assert.deepEqual(
      manager.getSession(created.sessionId)?.enabledSkillCatalog.map((s) => s.name),
      ["skill-ws-live-move"],
    );

    disconnect(new Error("socket dropped"));
    currentDaemonWorkspace = "/tmp/ws-offline-drift";
    await reconnect();

    assert.equal(manager.getSession(created.sessionId)?.workspaceRoot, "/tmp/ws-offline-drift");
    assert.deepEqual(
      manager.getSession(created.sessionId)?.enabledSkillCatalog.map((s) => s.name),
      ["skill-ws-offline-drift"],
    );

    assert.equal(metadataCalls.at(-1)?.["workspaceRoot"], "/tmp/ws-offline-drift");
    assert.equal(metadataCalls.at(-1)?.["workspaceBinding"], "project");

    const { homedir } = await import("node:os");
    const homeRoot = path.resolve(homedir());
    currentDaemonWorkspace = homeRoot;
    emit(SESSION_WORKSPACE_CHANGED, {
      sessionId: created.sessionId,
      sessionKind: "default",
      previousWorkspaceRoot: "/tmp/ws-offline-drift",
      workspaceRoot: homeRoot,
      workspaceBinding: "none",
      workLocation: "local",
      updatedAtUnixMs: Date.now(),
    });
    await setImmediate();
    assert.equal(manager.getSession(created.sessionId)?.workspaceBinding, "none");
    assert.equal(metadataCalls.at(-1)?.["workspaceBinding"], "none");
    assert.equal(metadataCalls.at(-1)?.["workspaceRoot"], homeRoot);

    await manager.resolveActiveSkill(created.sessionId, {
      id: "skill:user",
      name: "skill-user",
      description: "User skill",
      path: "/tmp/user/SKILL.md",
      scope: "user",
    });
    assert.equal(resolveSkillCalls.at(-1)?.["workspaceRoot"], homeRoot);
    assert.equal(resolveSkillCalls.at(-1)?.["workspaceBinding"], "none");

    disconnect(new Error("socket dropped again"));
    await reconnect();
    assert.equal(manager.getSession(created.sessionId)?.workspaceBinding, "none");

    await manager.shutdown();
  });

  it("forwards session.titleUpdated notifications for tracked sessions", async () => {
    const { manager, emit } = createSessionHarness(async (method) => {
      if (method === SESSION_CREATE) return sessionInfo("sess-title");
      if (method === SESSION_ATTACH) return { session: sessionInfo("sess-title"), snapshot: {} };
      if (method === "cli.metadata") return workspaceSkillMetadata({ workspaceRoot: "/tmp/ws" });
      return {};
    });

    const updates: Array<{ sessionId: string; title: string }> = [];
    const created = await manager.createSession("/tmp/ws", () => {}, {
      onTitleUpdated: (sessionId, title) => updates.push({ sessionId, title }),
    });

    emit(SESSION_TITLE_UPDATED, {
      sessionId: created.sessionId,
      title: "  Release checklist  ",
      titleSource: "manual",
    });
    emit(SESSION_TITLE_UPDATED, {
      sessionId: created.sessionId,
      title: "   ",
      titleSource: "manual",
    });
    emit(SESSION_TITLE_UPDATED, {
      sessionId: "other-session",
      title: "Ignored",
      titleSource: "manual",
    });

    assert.deepEqual(updates, [{ sessionId: created.sessionId, title: "Release checklist" }]);

    await manager.shutdown();
  });

  it("skips duplicate PROVIDER_LIST_INSTANCES on newSession/loadSession and maps daemon auth errors", async () => {
    let providerListCalls = 0;
    let failCredentials = false;
    const { daemon } = createSessionHarness(async (method, params) => {
      switch (method) {
        case PROVIDER_LIST_INSTANCES:
          providerListCalls += 1;
          return { instances: [] };
        case SESSION_CREATE:
          if (failCredentials) {
            throw new Error("No active model configured.");
          }
          return sessionInfo(String(params?.["sessionId"] ?? "sess-no-preflight"));
        case SESSION_ATTACH:
          return {
            session: sessionInfo(String(params?.["sessionId"] ?? "sess-no-preflight")),
            snapshot: {},
          };
        case "session.exportArchive":
          return { llmHistory: [] };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        default:
          return {};
      }
    });
    const authState = new AuthState(true);
    const agent = new SpiritAcpAgent(
      { async sessionUpdate() {} } as unknown as AgentSideConnection,
      { workspaceRoot: "/tmp/ws", spiritDataDir: "/tmp/data" },
      authState,
      daemon,
    );
    try {
      await agent.newSession({ cwd: "/tmp/ws", mcpServers: [] });
      await agent.loadSession({ sessionId: "sess-loaded", cwd: "/tmp/ws", mcpServers: [] });
      assert.equal(providerListCalls, 0);

      failCredentials = true;
      await assert.rejects(
        () => agent.newSession({ cwd: "/tmp/ws", mcpServers: [] }),
        (err: { code?: number }) => err?.code === -32000,
      );
      assert.equal(providerListCalls, 0);

      failCredentials = false;
      await agent.unstable_logout({});
      await assert.rejects(
        () => agent.newSession({ cwd: "/tmp/ws", mcpServers: [] }),
        (err: { code?: number }) => err?.code === -32000,
      );
      await assert.rejects(
        () => agent.loadSession({ sessionId: "sess-loaded", cwd: "/tmp/ws", mcpServers: [] }),
        (err: { code?: number }) => err?.code === -32000,
      );
      assert.equal(providerListCalls, 0);
    } finally {
      await agent.shutdown();
    }
  });

  it("pipelines openExistingSession RPCs after session.create and handles attach failure without unhandled rejections", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    cleanups.push(async () => {
      process.off("unhandledRejection", onUnhandled);
    });

    const inFlight = new Set<string>();
    let maxConcurrent = 0;
    let failAttach = false;
    const detached: string[] = [];

    const { manager } = createSessionHarness(async (method, params) => {
      if (
        method === SESSION_ATTACH ||
        method === "host.loadCliMetadata" ||
        method === "session.exportArchive"
      ) {
        inFlight.add(method);
        maxConcurrent = Math.max(maxConcurrent, inFlight.size);
        await new Promise((resolve) => setTimeout(resolve, 15));
        inFlight.delete(method);
      }
      switch (method) {
        case SESSION_CREATE:
          return sessionInfo(String(params?.["sessionId"] ?? "sess-open"));
        case SESSION_ATTACH:
          if (failAttach) {
            throw new Error("attach rejected");
          }
          return { session: sessionInfo(String(params?.["sessionId"])), snapshot: {} };
        case "host.loadCliMetadata":
          return workspaceSkillMetadata(params);
        case "session.exportArchive":
          if (failAttach) {
            throw new Error("export failed alongside attach");
          }
          return { llmHistory: [] };
        case SESSION_DETACH:
          detached.push(String(params?.["sessionId"] ?? ""));
          return { closed: true };
        default:
          return {};
      }
    });

    const loaded = await manager.loadSession("sess-parallel", "/tmp/ws", () => {});
    assert.equal(loaded.sessionId, "sess-parallel");
    assert.equal(loaded.enabledSkillCatalog.length, 1);
    assert.equal(maxConcurrent, 3);

    failAttach = true;
    await assert.rejects(
      () => manager.loadSession("sess-attach-err", "/tmp/ws", () => {}),
      /attach rejected/,
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.deepEqual(detached, ["sess-attach-err"]);
    assert.deepEqual(unhandled, []);
    await manager.shutdown();
  });

  it("reattaches sessions with bounded concurrency, partial-failure isolation, and deterministic interaction order", async () => {
    const total = 12;
    let activeAttaches = 0;
    let maxActiveAttaches = 0;
    let reattachMode = false;
    const deliveredApprovals: string[] = [];
    const droppedSessions: string[] = [];

    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      const id = String(params?.["sessionId"] ?? "");
      switch (method) {
        case SESSION_CREATE:
          return sessionInfo(id || `s-${Math.random()}`);
        case SESSION_ATTACH: {
          if (reattachMode) {
            activeAttaches += 1;
            maxActiveAttaches = Math.max(maxActiveAttaches, activeAttaches);
            // Reverse delay so later sessions settle before earlier ones.
            const idx = Number(id.replace("sess-r-", "")) || 0;
            await new Promise((resolve) => setTimeout(resolve, (total - idx) * 2));
            activeAttaches -= 1;
            if (id === "sess-r-3") {
              throw new Error("permanent attach rejection");
            }
            return {
              session: sessionInfo(id),
              snapshot: {
                currentPendingApproval: {
                  requestId: `req-${id}`,
                  toolName: "shell",
                  summary: "run",
                  arguments: {},
                },
              },
            };
          }
          return { session: sessionInfo(id), snapshot: {} };
        }
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case SESSION_DETACH:
          return { closed: true };
        default:
          return {};
      }
    };

    const { daemon, disconnect, reconnect } = createSessionHarness(rpcCall);
    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      daemon,
      {
        onSessionDropped: (sid) => droppedSessions.push(sid),
      },
    );

    const createdIds: string[] = [];
    for (let i = 0; i < total; i += 1) {
      const loaded = await manager.loadSession(`sess-r-${i}`, "/tmp/ws", (_sid, event) => {
        if (event.kind === "approval-requested" && event.approval.requestId) {
          deliveredApprovals.push(event.approval.requestId);
        }
      });
      createdIds.push(loaded.sessionId);
    }

    reattachMode = true;
    disconnect(new Error("socket dropped"));
    await reconnect();

    assert.ok(maxActiveAttaches > 1, `expected parallel reattach, got max=${maxActiveAttaches}`);
    assert.ok(
      maxActiveAttaches <= 8,
      `expected bounded concurrency <= 8, got ${maxActiveAttaches}`,
    );
    assert.deepEqual(droppedSessions, ["sess-r-3"]);
    assert.equal(manager.getSession("sess-r-3"), undefined);
    const expectedOrder = createdIds.filter((id) => id !== "sess-r-3").map((id) => `req-${id}`);
    assert.deepEqual(deliveredApprovals, expectedOrder);

    await manager.shutdown();
  });

  it("enforces credentials on live-session loadSession hits and replays reused toolCallIds cleanly", async () => {
    let credentialsReady = true;
    const { daemon } = createSessionHarness(async (method, params) => {
      switch (method) {
        case PROVIDER_LIST_INSTANCES:
          return credentialsReady
            ? {
                instances: [
                  {
                    id: "fixture",
                    enabled: true,
                    status: "ready",
                    credentialsConfigured: true,
                    models: [{ name: "fixture-model" }],
                  },
                ],
                activeModel: { providerId: "fixture", name: "fixture-model" },
              }
            : { instances: [] };
        case SESSION_CREATE:
          if (params?.["sessionId"] === "sess-desktop-draft") {
            return sessionInfo("sess-desktop-draft", {
              hostKind: "desktop",
              attachmentCount: 1,
              model: "",
            });
          }
          return sessionInfo(String(params?.["sessionId"] ?? "sess-live-auth"));
        case SESSION_ATTACH:
          return {
            session: sessionInfo(String(params?.["sessionId"] ?? "sess-live-auth")),
            snapshot: {},
          };
        case "session.poll":
          return { snapshot: {} };
        case "session.exportArchive":
          return {
            llmHistory: [
              {
                role: "assistant",
                content: [],
                toolCalls: [{ id: "call_0", name: "read_file", argumentsJson: '{"path":"a.ts"}' }],
              },
              { role: "tool", toolCallId: "call_0", content: [{ type: "text", text: "ok1" }] },
              {
                role: "assistant",
                content: [],
                toolCalls: [{ id: "call_0", name: "read_file", argumentsJson: '{"path":"a.ts"}' }],
              },
              { role: "tool", toolCallId: "call_0", content: [{ type: "text", text: "ok2" }] },
            ],
          };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        default:
          return {};
      }
    });

    const updates: SessionNotification[] = [];
    const agent = new SpiritAcpAgent(
      {
        async sessionUpdate(n: SessionNotification) {
          updates.push(n);
        },
      } as unknown as AgentSideConnection,
      { workspaceRoot: "/tmp/ws", spiritDataDir: "/tmp/data" },
      new AuthState(true),
      daemon,
    );

    try {
      // Replayed history with repeated toolCallId ("call_0") emits both tool_call announcements
      await agent.loadSession({
        sessionId: "sess-live-auth",
        cwd: "/tmp/ws",
        mcpServers: [],
      });
      const toolCalls = updates.filter((u) => u.update.sessionUpdate === "tool_call");
      assert.equal(toolCalls.length, 2);

      // Removing credentials causes local live loadSession hit AND unconfigured daemon draft to fail authRequired
      credentialsReady = false;
      await assert.rejects(
        () => agent.loadSession({ sessionId: "sess-live-auth", cwd: "/tmp/ws", mcpServers: [] }),
        (err: { code?: number }) => err?.code === -32000,
      );
      await assert.rejects(
        () =>
          agent.loadSession({
            sessionId: "sess-desktop-draft",
            cwd: "/tmp/ws",
            mcpServers: [],
          }),
        (err: { code?: number }) => err?.code === -32000,
      );
    } finally {
      await agent.shutdown();
    }
  });

  it("keeps needsReattach=true when socket drops right as SESSION_ATTACH resolves during reattachSessions", async () => {
    let reattachAttempt = 0;
    const attachedInAttempt: number[] = [];

    const { manager, disconnect, reconnect } = createSessionHarness(async (method, params) => {
      const id = String(params?.["sessionId"] ?? "sess-race");
      switch (method) {
        case SESSION_CREATE:
          return sessionInfo(id);
        case SESSION_ATTACH: {
          if (reattachAttempt === 1) {
            attachedInAttempt.push(1);
            // Drop socket synchronously right as SESSION_ATTACH resolves so handleDisconnect
            // marks needsReattach=true before the worker's continuation microtask runs.
            disconnect(new Error("mid-reattach drop"));
            return { session: sessionInfo(id), snapshot: {} };
          }
          if (reattachAttempt === 2) {
            attachedInAttempt.push(2);
          }
          return { session: sessionInfo(id), snapshot: {} };
        }
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case SESSION_DETACH:
          return { closed: true };
        default:
          return {};
      }
    });

    await manager.createSession("/tmp/ws", () => {});

    disconnect(new Error("initial drop"));
    reattachAttempt = 1;
    await reconnect();

    // Subsequent reconnect must still reattach the session (needsReattach was NOT cleared on dead socket)
    reattachAttempt = 2;
    await reconnect();
    assert.deepEqual(attachedInAttempt, [1, 2]);
    assert.ok(manager.getSession("sess-race"));

    await manager.shutdown();
  });
});
