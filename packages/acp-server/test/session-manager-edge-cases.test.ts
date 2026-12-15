import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import {
  SERVER_INITIALIZE,
  SESSION_ABORT,
  SESSION_ATTACH,
  SESSION_CREATE,
  SESSION_DETACH,
  SESSION_LIST,
  SESSION_SUBMIT_USER_TURN,
  SESSION_TURN_FINISHED,
  SESSION_WORKSPACE_CHANGED,
  type JsonRpcNotification,
  type SessionInfo,
} from "@spiritagent/server";
import { ServerRpcClient } from "@spiritagent/server/client";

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

function chatResponse(text = "Done."): Response {
  return new Response(
    `data: ${JSON.stringify({
      id: "edge",
      object: "chat.completion.chunk",
      created: 0,
      model: "fixture-model",
      choices: [{ index: 0, delta: { content: text }, finish_reason: "stop" }],
      usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
    })}\n\ndata: [DONE]\n\n`,
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

describe("ACP SessionManager concurrency and reconnect edge cases", () => {
  it("waits for an in-flight cancel abort before submitting a new prompt so stale cancelled notifications cannot settle it", async () => {
    const notifications = new Set<(notification: JsonRpcNotification) => void>();
    const emit = (method: string, params: Record<string, unknown>) => {
      for (const listener of notifications) {
        listener({ jsonrpc: "2.0", method, params });
      }
    };

    let releaseAbort!: () => void;
    const abortStarted = new Promise<void>((resolve) => {
      releaseAbort = resolve;
    });
    let resolveAbortRpc!: () => void;
    const submittedTurns: string[] = [];
    let activeClientTurnId: string | undefined;

    const fakeDaemon = {
      onNotification(listener: (n: JsonRpcNotification) => void) {
        notifications.add(listener);
        return () => notifications.delete(listener);
      },
      onDisconnect() {
        return () => {};
      },
      onConnected() {
        return () => {};
      },
      close() {},
      async ensureConnected() {
        return {
          isConnected: () => true,
          call: (method: string, params?: Record<string, unknown>) =>
            fakeDaemon.call(method, params),
        };
      },
      async call(method: string, params?: Record<string, unknown>) {
        switch (method) {
          case "session.create":
            return {
              sessionId: "sess-1",
              workspaceRoot: "/tmp/ws",
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              isBusy: false,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 0,
            };
          case "session.attach":
            return {
              session: {
                sessionId: "sess-1",
                workspaceRoot: "/tmp/ws",
                hostKind: "acp",
                createdAt: new Date().toISOString(),
                isBusy: false,
                approvalLevel: "default",
                agentMode: "agent",
                model: "fixture-model",
                sessionKind: "default",
                attachmentCount: 1,
              },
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
      },
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );
    const created = await manager.createSession("/tmp/ws", () => {});

    // Start Prompt 1, then cancel it while session.abort is still in flight.
    const prompt1 = manager.runPrompt(created.sessionId, "First", [], []);
    await Promise.resolve();
    const cancelPromise = manager.cancel(created.sessionId);
    await abortStarted;

    // Immediately submit Prompt 2 BEFORE session.abort has returned.
    const prompt2 = manager.runPrompt(created.sessionId, "Second", [], []);
    assert.deepEqual(submittedTurns, ["First"]);

    // Now finish the earlier abort (which emits the stale `cancelled` notification).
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
        return chatResponse(JSON.stringify({ title: "Reconnect Test" }));
      }
      return chatResponse("Reconnected reply.");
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

    // Drop the underlying WebSocket abruptly.
    openedClients[0]!.close();
    await new Promise((resolve) => setTimeout(resolve, 30));

    // Next prompt automatically reconnects and reattaches the tracked session.
    const stopReason = await manager.runPrompt(sessionId, "After drop", [], []);
    assert.equal(stopReason, "end_turn");
    assert.equal(openedClients.length, 2);

    // Closing now succeeds with closeIfUnattached=true and actually removes the live session on the daemon.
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
    const fakeDaemon = {
      onNotification() {
        return () => {};
      },
      onDisconnect() {
        return () => {};
      },
      onConnected() {
        return () => {};
      },
      close() {},
      async call(method: string) {
        switch (method) {
          case "session.create":
            return {
              sessionId: "sess-retry",
              workspaceRoot: "/tmp/ws",
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              isBusy: false,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 0,
            };
          case "session.attach":
            return {
              session: {
                sessionId: "sess-retry",
                workspaceRoot: "/tmp/ws",
                hostKind: "acp",
                createdAt: new Date().toISOString(),
                isBusy: false,
                approvalLevel: "default",
                agentMode: "agent",
                model: "fixture-model",
                sessionKind: "default",
                attachmentCount: 1,
              },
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
      },
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    await assert.rejects(() => manager.closeSession(sessionId), /transient detach error/);
    // Session must still be tracked after a failed detach so retry/shutdown cleans it up.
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

    // A second concurrent call arrives while SERVER_INITIALIZE is still in flight;
    // it must wait for initialize + onConnected rather than firing early.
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
    const notifications = new Set<(notification: JsonRpcNotification) => void>();
    const disconnectListeners = new Set<(error: Error) => void>();
    const connectedListeners = new Set<(client: ServerRpcClient) => Promise<void> | void>();
    const emit = (method: string, params: Record<string, unknown>) => {
      for (const listener of notifications) {
        listener({ jsonrpc: "2.0", method, params });
      }
    };

    let connected = true;
    let remoteBusy = false;
    let failNextAbort = false;
    let abortCalls = 0;
    const submittedTurns: string[] = [];
    let lastClientTurnId: string | undefined;

    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return {
            sessionId: "sess-busy",
            workspaceRoot: "/tmp/ws",
            hostKind: "acp",
            createdAt: new Date().toISOString(),
            isBusy: remoteBusy,
            approvalLevel: "default",
            agentMode: "agent",
            model: "fixture-model",
            sessionKind: "default",
            attachmentCount: 0,
          };
        case SESSION_ATTACH:
          return {
            session: {
              sessionId: "sess-busy",
              workspaceRoot: "/tmp/ws",
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              isBusy: remoteBusy,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 1,
            },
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

    const makeClient = () =>
      ({
        isConnected: () => connected,
        call: rpcCall,
      }) as unknown as ServerRpcClient;

    const fakeDaemon = {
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
      async ensureConnected() {
        if (!connected) {
          connected = true;
          const client = makeClient();
          for (const listener of connectedListeners) {
            await listener(client);
          }
          return client;
        }
        return makeClient();
      },
      async call(method: string, params?: Record<string, unknown>) {
        const client = await fakeDaemon.ensureConnected();
        return client.call(method, params);
      },
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    // 1) Start Turn 1, then drop the socket while the daemon turn is STILL running (remoteBusy = true).
    const prompt1 = manager.runPrompt(sessionId, "Turn 1", [], []);
    await Promise.resolve();
    assert.equal(remoteBusy, true);
    connected = false;
    for (const listener of disconnectListeners) {
      listener(new Error("socket dropped"));
    }
    await assert.rejects(() => prompt1, /socket dropped/);

    // 2) Reconnect via Turn 2: reattach sees isBusy=true, so runPrompt MUST abort Turn 1 first.
    const prompt2 = manager.runPrompt(sessionId, "Turn 2", [], []);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(abortCalls, 1);
    assert.deepEqual(submittedTurns, ["Turn 1", "Turn 2"]);

    // 3) Cancel Turn 2 with a failing abort: turnActive must remain true so Turn 3 aborts before submitting.
    failNextAbort = true;
    await manager.cancel(sessionId);
    assert.equal(await prompt2, "cancelled");
    assert.equal(abortCalls, 2);
    assert.equal(remoteBusy, true);

    const prompt3 = manager.runPrompt(sessionId, "Turn 3", [], []);
    await new Promise((resolve) => setTimeout(resolve, 10));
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
    const disconnectListeners = new Set<(error: Error) => void>();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    cleanups.push(async () => {
      process.off("unhandledRejection", onUnhandled);
    });

    let connected = true;
    const rpcCall = async (method: string) => {
      switch (method) {
        case SESSION_CREATE:
          return {
            sessionId: "sess-drop",
            workspaceRoot: "/tmp/ws",
            hostKind: "acp",
            createdAt: new Date().toISOString(),
            isBusy: false,
            approvalLevel: "default",
            agentMode: "agent",
            model: "fixture-model",
            sessionKind: "default",
            attachmentCount: 0,
          };
        case SESSION_ATTACH:
          return {
            session: {
              sessionId: "sess-drop",
              workspaceRoot: "/tmp/ws",
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              isBusy: false,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 1,
            },
            snapshot: {},
          };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case "session.runSessionStart":
          return { ok: true };
        case SESSION_SUBMIT_USER_TURN: {
          connected = false;
          const dropError = new Error("connection lost during submit");
          for (const listener of disconnectListeners) {
            listener(dropError);
          }
          throw dropError;
        }
        case SESSION_DETACH:
          return { closed: true };
        default:
          return {};
      }
    };

    const fakeDaemon = {
      onNotification: () => () => {},
      onDisconnect(listener: (error: Error) => void) {
        disconnectListeners.add(listener);
        return () => disconnectListeners.delete(listener);
      },
      onConnected: () => () => {},
      close() {},
      async ensureConnected() {
        return { isConnected: () => connected, call: rpcCall };
      },
      call: rpcCall,
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    await assert.rejects(
      () => manager.runPrompt(sessionId, "Hello", [], []),
      /connection lost during submit/,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(unhandled, []);
    await manager.shutdown();
  });

  it("rejects runPrompt immediately when reattach fails after disconnect instead of hanging", async () => {
    const disconnectListeners = new Set<(error: Error) => void>();
    const connectedListeners = new Set<(client: ServerRpcClient) => Promise<void> | void>();
    let connected = true;
    let failReattach = false;
    let submitCalls = 0;

    const rpcCall = async (method: string) => {
      switch (method) {
        case SESSION_CREATE:
          if (failReattach) {
            throw new Error("stored session missing");
          }
          return {
            sessionId: "sess-gone",
            workspaceRoot: "/tmp/ws",
            hostKind: "acp",
            createdAt: new Date().toISOString(),
            isBusy: false,
            approvalLevel: "default",
            agentMode: "agent",
            model: "fixture-model",
            sessionKind: "default",
            attachmentCount: 0,
          };
        case SESSION_ATTACH:
          if (failReattach) {
            throw new Error("session not found: sess-gone");
          }
          return {
            session: {
              sessionId: "sess-gone",
              workspaceRoot: "/tmp/ws",
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              isBusy: false,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 1,
            },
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

    const fakeDaemon = {
      onNotification: () => () => {},
      onDisconnect(listener: (error: Error) => void) {
        disconnectListeners.add(listener);
        return () => disconnectListeners.delete(listener);
      },
      onConnected(listener: (client: ServerRpcClient) => Promise<void> | void) {
        connectedListeners.add(listener);
        return () => connectedListeners.delete(listener);
      },
      close() {},
      async ensureConnected() {
        const client = { isConnected: () => true, call: rpcCall } as unknown as ServerRpcClient;
        if (!connected) {
          connected = true;
          for (const listener of connectedListeners) {
            await listener(client);
          }
        }
        return client;
      },
      async call(method: string) {
        const client = await fakeDaemon.ensureConnected();
        return client.call(method);
      },
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    // Drop the socket and make reattach fail.
    connected = false;
    failReattach = true;
    for (const listener of disconnectListeners) {
      listener(new Error("socket dropped"));
    }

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

    const fakeDaemon = {
      onNotification: () => () => {},
      onDisconnect: () => () => {},
      onConnected: () => () => {},
      close() {},
      async call(method: string, params?: Record<string, unknown>) {
        switch (method) {
          case SESSION_CREATE:
            releaseCreate();
            await new Promise<void>((resolve) => {
              resolveCreate = resolve;
            });
            return {
              sessionId: "sess-inflight-create",
              workspaceRoot: "/tmp/ws",
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              isBusy: false,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 0,
            };
          case SESSION_ATTACH:
            return {
              session: {
                sessionId: "sess-inflight-create",
                workspaceRoot: "/tmp/ws",
                hostKind: "acp",
                createdAt: new Date().toISOString(),
                isBusy: false,
                approvalLevel: "default",
                agentMode: "agent",
                model: "fixture-model",
                sessionKind: "default",
                attachmentCount: 1,
              },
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
      },
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );

    const createPromise = manager.createSession("/tmp/ws", () => {});
    await createStarted;

    // Trigger shutdown while SESSION_CREATE is still pending.
    const shutdownPromise = manager.shutdown();
    await Promise.resolve();
    assert.deepEqual(detached, []);

    resolveCreate();
    await assert.rejects(() => createPromise, /shutting down/i);
    await shutdownPromise;

    assert.deepEqual(detached, [{ sessionId: "sess-inflight-create", closeIfUnattached: true }]);
  });

  it("preserves turnActive when closeSession fails so a subsequent prompt still aborts the live daemon turn", async () => {
    const notifications = new Set<(notification: JsonRpcNotification) => void>();
    const emit = (method: string, params: Record<string, unknown>) => {
      for (const listener of notifications) {
        listener({ jsonrpc: "2.0", method, params });
      }
    };

    let abortCalls = 0;
    let detachCalls = 0;
    let lastClientTurnId: string | undefined;
    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return {
            sessionId: "sess-close-fail",
            workspaceRoot: "/tmp/ws",
            hostKind: "acp",
            createdAt: new Date().toISOString(),
            isBusy: false,
            approvalLevel: "default",
            agentMode: "agent",
            model: "fixture-model",
            sessionKind: "default",
            attachmentCount: 0,
          };
        case SESSION_ATTACH:
          return {
            session: {
              sessionId: "sess-close-fail",
              workspaceRoot: "/tmp/ws",
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              isBusy: false,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 1,
            },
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

    const fakeDaemon = {
      onNotification(listener: (n: JsonRpcNotification) => void) {
        notifications.add(listener);
        return () => notifications.delete(listener);
      },
      onDisconnect: () => () => {},
      onConnected: () => () => {},
      close() {},
      async ensureConnected() {
        return { isConnected: () => true, call: rpcCall };
      },
      call: rpcCall,
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    const prompt1 = manager.runPrompt(sessionId, "First", [], []);
    await Promise.resolve();
    await assert.rejects(() => manager.closeSession(sessionId), /detach rejected/);
    assert.equal(await prompt1, "cancelled");

    // Next prompt MUST still abort the daemon turn that remained active after failed detach.
    const prompt2 = manager.runPrompt(sessionId, "Second", [], []);
    await new Promise((resolve) => setTimeout(resolve, 10));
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
    const notifications = new Set<(notification: JsonRpcNotification) => void>();
    const emit = (method: string, params: Record<string, unknown>) => {
      for (const listener of notifications) {
        listener({ jsonrpc: "2.0", method, params });
      }
    };

    let failEnsureConnected = false;
    let lastClientTurnId: string | undefined;
    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return {
            sessionId: "sess-no-premature-cancel",
            workspaceRoot: "/tmp/ws",
            hostKind: "acp",
            createdAt: new Date().toISOString(),
            isBusy: false,
            approvalLevel: "default",
            agentMode: "agent",
            model: "fixture-model",
            sessionKind: "default",
            attachmentCount: 0,
          };
        case SESSION_ATTACH:
          return {
            session: {
              sessionId: "sess-no-premature-cancel",
              workspaceRoot: "/tmp/ws",
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              isBusy: false,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 1,
            },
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

    const fakeDaemon = {
      onNotification(listener: (n: JsonRpcNotification) => void) {
        notifications.add(listener);
        return () => notifications.delete(listener);
      },
      onDisconnect: () => () => {},
      onConnected: () => () => {},
      close() {},
      async ensureConnected() {
        if (failEnsureConnected) {
          throw new Error("daemon temporarily unreachable");
        }
        return { isConnected: () => true, call: rpcCall };
      },
      call: rpcCall,
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    const prompt1 = manager.runPrompt(sessionId, "First", [], []);
    await Promise.resolve();

    failEnsureConnected = true;
    await assert.rejects(
      () => manager.runPrompt(sessionId, "Second", [], []),
      /daemon temporarily unreachable/,
    );

    // Prompt 1 was never aborted on the daemon, so its waiter must still settle with its real result.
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
    const fakeDaemon = {
      onNotification: () => () => {},
      onDisconnect: () => () => {},
      onConnected: () => () => {},
      close() {},
      async call(method: string, params?: Record<string, unknown>) {
        switch (method) {
          case SESSION_CREATE:
            return {
              sessionId: "sess-attach-fail",
              workspaceRoot: "/tmp/ws",
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              isBusy: false,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 0,
            };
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
      },
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );

    await assert.rejects(() => manager.createSession("/tmp/ws", () => {}), /attach failed/);
    assert.deepEqual(detached, [{ sessionId: "sess-attach-fail", closeIfUnattached: true }]);
    await manager.shutdown();
  });

  it("correlates queued turns by clientTurnId so post-abort queued prompts settle without hanging", async () => {
    const notifications = new Set<(notification: JsonRpcNotification) => void>();
    const emit = (method: string, params: Record<string, unknown>) => {
      for (const listener of notifications) {
        listener({ jsonrpc: "2.0", method, params });
      }
    };

    let lastClientTurnId: string | undefined;
    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return {
            sessionId: "sess-queued",
            workspaceRoot: "/tmp/ws",
            hostKind: "acp",
            createdAt: new Date().toISOString(),
            isBusy: false,
            approvalLevel: "default",
            agentMode: "agent",
            model: "fixture-model",
            sessionKind: "default",
            attachmentCount: 0,
          };
        case SESSION_ATTACH:
          return {
            session: {
              sessionId: "sess-queued",
              workspaceRoot: "/tmp/ws",
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              isBusy: false,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 1,
            },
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

    const fakeDaemon = {
      onNotification(listener: (n: JsonRpcNotification) => void) {
        notifications.add(listener);
        return () => notifications.delete(listener);
      },
      onDisconnect: () => () => {},
      onConnected: () => () => {},
      close() {},
      async ensureConnected() {
        return { isConnected: () => true, call: rpcCall };
      },
      call: rpcCall,
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    const prompt = manager.runPrompt(sessionId, "Queued after abort", [], []);
    await new Promise((resolve) => setTimeout(resolve, 10));

    // A stale notification for an unrelated turn id must be ignored.
    emit(SESSION_TURN_FINISHED, {
      sessionId,
      stopReason: "cancelled",
      clientTurnId: "some-older-turn",
    });

    // The matching turn's completion settles the queued prompt immediately.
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
          return {
            sessionId: "sess-cancel-mid-submit",
            workspaceRoot: "/tmp/ws",
            hostKind: "acp",
            createdAt: new Date().toISOString(),
            isBusy: false,
            approvalLevel: "default",
            agentMode: "agent",
            model: "fixture-model",
            sessionKind: "default",
            attachmentCount: 0,
          };
        case SESSION_ATTACH:
          return {
            session: {
              sessionId: "sess-cancel-mid-submit",
              workspaceRoot: "/tmp/ws",
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              isBusy: false,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 1,
            },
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

    const fakeDaemon = {
      onNotification: () => () => {},
      onDisconnect: () => () => {},
      onConnected: () => () => {},
      close() {},
      async ensureConnected() {
        return { isConnected: () => true, call: rpcCall };
      },
      call: rpcCall,
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    const prompt = manager.runPrompt(sessionId, "Slow submit", [], []);
    await submitStarted;

    // Cancel arrives while submitUserTurn is still in flight; abort must wait for submit to land first.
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
    const disconnectListeners = new Set<(error: Error) => void>();
    const connectedListeners = new Set<(client: ServerRpcClient) => Promise<void> | void>();
    let connected = true;
    let attachAttemptAfterDrop = 0;
    const detached: Array<{ sessionId: string; closeIfUnattached: boolean }> = [];

    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return {
            sessionId: "sess-reattach-attach-fail",
            workspaceRoot: "/tmp/ws",
            hostKind: "acp",
            createdAt: new Date().toISOString(),
            isBusy: false,
            approvalLevel: "default",
            agentMode: "agent",
            model: "fixture-model",
            sessionKind: "default",
            attachmentCount: 0,
          };
        case SESSION_ATTACH:
          if (attachAttemptAfterDrop > 0) {
            const attempt = attachAttemptAfterDrop++;
            if (attempt === 1) {
              throw new Error("session not found: sess-reattach-attach-fail");
            }
            throw new Error("attach failed during reattach");
          }
          return {
            session: {
              sessionId: "sess-reattach-attach-fail",
              workspaceRoot: "/tmp/ws",
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              isBusy: false,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 1,
            },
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

    const fakeDaemon = {
      onNotification: () => () => {},
      onDisconnect(listener: (error: Error) => void) {
        disconnectListeners.add(listener);
        return () => disconnectListeners.delete(listener);
      },
      onConnected(listener: (client: ServerRpcClient) => Promise<void> | void) {
        connectedListeners.add(listener);
        return () => connectedListeners.delete(listener);
      },
      close() {},
      async ensureConnected() {
        const client = { isConnected: () => true, call: rpcCall } as unknown as ServerRpcClient;
        if (!connected) {
          connected = true;
          for (const listener of connectedListeners) {
            await listener(client);
          }
        }
        return client;
      },
      async call(method: string, params?: Record<string, unknown>) {
        const client = await fakeDaemon.ensureConnected();
        return client.call(method, params);
      },
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    connected = false;
    attachAttemptAfterDrop = 1;
    for (const listener of disconnectListeners) {
      listener(new Error("socket dropped"));
    }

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

    const fakeDaemon = {
      onNotification: () => () => {},
      onDisconnect: () => () => {},
      onConnected: () => () => {},
      close() {},
      async call(method: string) {
        switch (method) {
          case SESSION_CREATE:
            createCount += 1;
            order.push(`create:${createCount}`);
            return {
              sessionId: "sess-reopen",
              workspaceRoot: "/tmp/ws",
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              isBusy: false,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 0,
            };
          case SESSION_ATTACH:
            order.push(`attach:${createCount}`);
            return {
              session: {
                sessionId: "sess-reopen",
                workspaceRoot: "/tmp/ws",
                hostKind: "acp",
                createdAt: new Date().toISOString(),
                isBusy: false,
                approvalLevel: "default",
                agentMode: "agent",
                model: "fixture-model",
                sessionKind: "default",
                attachmentCount: 1,
              },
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
      },
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    const closePromise = manager.closeSession(sessionId);
    await detachStarted;

    // Concurrent loadSession arrives while closeSession's detach is still pending.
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
    const notifications = new Set<(notification: JsonRpcNotification) => void>();
    const disconnectListeners = new Set<(error: Error) => void>();
    const connectedListeners = new Set<(client: ServerRpcClient) => Promise<void> | void>();
    const emit = (method: string, params: Record<string, unknown>) => {
      for (const listener of notifications) {
        listener({ jsonrpc: "2.0", method, params });
      }
    };

    let connected = true;
    let reattached = false;
    const abortPayloads: Array<Record<string, unknown>> = [];
    let lastClientTurnId: string | undefined;

    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return {
            sessionId: "sess-snapshot-busy",
            workspaceRoot: "/tmp/ws",
            hostKind: "acp",
            createdAt: new Date().toISOString(),
            isBusy: false,
            approvalLevel: "default",
            agentMode: "agent",
            model: "fixture-model",
            sessionKind: "default",
            attachmentCount: 0,
          };
        case SESSION_ATTACH:
          return {
            session: {
              sessionId: "sess-snapshot-busy",
              workspaceRoot: "/tmp/ws",
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              isBusy: false,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 1,
            },
            snapshot: reattached ? { isBusy: true } : { isBusy: false },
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

    const fakeDaemon = {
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
      async ensureConnected() {
        const client = { isConnected: () => true, call: rpcCall } as unknown as ServerRpcClient;
        if (!connected) {
          connected = true;
          reattached = true;
          for (const listener of connectedListeners) {
            await listener(client);
          }
        }
        return client;
      },
      async call(method: string, params?: Record<string, unknown>) {
        const client = await fakeDaemon.ensureConnected();
        return client.call(method, params);
      },
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    // Start an ACP-owned turn before dropping the socket so reconnect sees snapshot.isBusy = true.
    const prompt1 = manager.runPrompt(sessionId, "Before disconnect", [], []);
    await Promise.resolve();
    const firstTurnId = lastClientTurnId;
    assert.ok(firstTurnId);

    connected = false;
    for (const listener of disconnectListeners) {
      listener(new Error("socket dropped"));
    }
    await assert.rejects(() => prompt1, /socket dropped/);

    const prompt2 = manager.runPrompt(sessionId, "After busy snapshot", [], []);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(abortPayloads, [{ sessionId, clientTurnId: firstTurnId }]);
    emit(SESSION_TURN_FINISHED, {
      sessionId,
      stopReason: "completed",
      clientTurnId: lastClientTurnId,
    });
    assert.equal(await prompt2, "end_turn");
    await manager.shutdown();
  });

  it("refreshes enabledSkillCatalog when setSessionMode switches modes", async () => {
    const requestedModes: string[] = [];
    const fakeDaemon = {
      onNotification: () => () => {},
      onDisconnect: () => () => {},
      onConnected: () => () => {},
      close() {},
      async call(method: string, params?: Record<string, unknown>) {
        switch (method) {
          case SESSION_CREATE:
            return {
              sessionId: "sess-skills-mode",
              workspaceRoot: "/tmp/ws",
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              isBusy: false,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 0,
            };
          case SESSION_ATTACH:
            return {
              session: {
                sessionId: "sess-skills-mode",
                workspaceRoot: "/tmp/ws",
                hostKind: "acp",
                createdAt: new Date().toISOString(),
                isBusy: false,
                approvalLevel: "default",
                agentMode: "agent",
                model: "fixture-model",
                sessionKind: "default",
                attachmentCount: 1,
              },
              snapshot: {},
            };
          case "host.loadCliMetadata": {
            const mode = String(params?.["agentMode"] ?? "agent");
            requestedModes.push(mode);
            return {
              skillEntries: [
                {
                  enabled: true,
                  source: {
                    id: `skill-${mode}`,
                    scope: "workspace",
                    name: `skill-${mode}`,
                    description: `Skill for ${mode}`,
                    path: `/tmp/ws/.agents/skills/skill-${mode}/SKILL.md`,
                  },
                },
              ],
              extensionSkillEntries: [],
            };
          }
          case "session.runSessionStart":
          case "session.setMode":
            return { ok: true };
          case SESSION_DETACH:
            return { closed: true };
          default:
            return {};
        }
      },
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );
    const created = await manager.createSession("/tmp/ws", () => {});
    assert.deepEqual(
      created.enabledSkillCatalog.map((entry) => entry.name),
      ["skill-agent"],
    );

    await manager.setSessionMode(created.sessionId, "plan");
    assert.deepEqual(requestedModes, ["agent", "plan"]);
    assert.deepEqual(
      manager.getSession(created.sessionId)?.enabledSkillCatalog.map((entry) => entry.name),
      ["skill-plan"],
    );
    await manager.shutdown();
  });

  it("allows retried delivery of an interaction request after releaseInteractionRequest", async () => {
    const notifications = new Set<(notification: JsonRpcNotification) => void>();
    const emit = (method: string, params: Record<string, unknown>) => {
      for (const listener of notifications) {
        listener({ jsonrpc: "2.0", method, params });
      }
    };

    const deliveredApprovals: string[] = [];
    const fakeDaemon = {
      onNotification(listener: (n: JsonRpcNotification) => void) {
        notifications.add(listener);
        return () => notifications.delete(listener);
      },
      onDisconnect: () => () => {},
      onConnected: () => () => {},
      close() {},
      async call(method: string) {
        switch (method) {
          case SESSION_CREATE:
            return {
              sessionId: "sess-retry-approval",
              workspaceRoot: "/tmp/ws",
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              isBusy: false,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 0,
            };
          case SESSION_ATTACH:
            return {
              session: {
                sessionId: "sess-retry-approval",
                workspaceRoot: "/tmp/ws",
                hostKind: "acp",
                createdAt: new Date().toISOString(),
                isBusy: false,
                approvalLevel: "default",
                agentMode: "agent",
                model: "fixture-model",
                sessionKind: "default",
                attachmentCount: 1,
              },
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
      },
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );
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

    // First delivery is recorded and deduplicated while in flight.
    emit("runtime.event", { sessionId, event: { kind: "approval-requested", approval } });
    emit("session.snapshot", { sessionId, snapshot: { currentPendingApproval: approval } });
    assert.deepEqual(deliveredApprovals, ["req-1"]);

    // After a prompt failure releases the request id, a subsequent snapshot re-delivers it.
    manager.releaseInteractionRequest(sessionId, "approval", "req-1");
    emit("session.snapshot", { sessionId, snapshot: { currentPendingApproval: approval } });
    assert.deepEqual(deliveredApprovals, ["req-1", "req-1"]);

    await manager.shutdown();
  });

  it("refreshes skill catalog on reconnect without deadlocking AcpDaemonConnection when mode changed", async () => {
    let connectCount = 0;
    const disconnectHandlers = new Set<(error: Error) => void>();

    const makeMockClient = () => {
      connectCount += 1;
      const attempt = connectCount;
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
              return {
                sessionId: "sess-reattach-mode",
                workspaceRoot: "/tmp/ws",
                hostKind: "acp",
                createdAt: new Date().toISOString(),
                isBusy: false,
                approvalLevel: "default",
                agentMode: "agent",
                model: "fixture-model",
                sessionKind: "default",
                attachmentCount: 0,
              };
            case SESSION_ATTACH:
              return {
                session: {
                  sessionId: "sess-reattach-mode",
                  workspaceRoot: "/tmp/ws",
                  hostKind: "acp",
                  createdAt: new Date().toISOString(),
                  isBusy: false,
                  approvalLevel: "default",
                  // Second connect (reconnect) reports a mode changed by another client.
                  agentMode: attempt === 1 ? "agent" : "plan",
                  model: "fixture-model",
                  sessionKind: "default",
                  attachmentCount: 1,
                },
                snapshot: {},
              };
            case "host.loadCliMetadata": {
              const mode = String(params?.["agentMode"] ?? "agent");
              return {
                skillEntries: [
                  {
                    enabled: true,
                    source: {
                      id: `skill-${mode}`,
                      scope: "workspace",
                      name: `skill-${mode}`,
                      description: `Skill for ${mode}`,
                      path: `/tmp/ws/.agents/skills/skill-${mode}/SKILL.md`,
                    },
                  },
                ],
                extensionSkillEntries: [],
              };
            }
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
      workspaceRoot: "/tmp/ws",
      connect: async () => {
        currentClient = makeMockClient();
        return currentClient;
      },
    });
    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      daemonConn,
    );

    const created = await manager.createSession("/tmp/ws", () => {});
    assert.deepEqual(
      created.enabledSkillCatalog.map((s) => s.name),
      ["skill-agent"],
    );

    // Simulate a socket drop so the next call reconnects via AcpDaemonConnection.openConnection().
    currentClient?.close();
    for (const listener of disconnectHandlers) {
      listener(new Error("socket dropped"));
    }

    // Reconnect triggers reattachSessions inside onConnected while mode changed agent -> plan.
    // Must complete without deadlocking on daemon.call -> ensureConnected().
    await daemonConn.ensureConnected();
    assert.equal(manager.getSession(created.sessionId)?.currentMode, "plan");
    assert.deepEqual(
      manager.getSession(created.sessionId)?.enabledSkillCatalog.map((s) => s.name),
      ["skill-plan"],
    );

    await manager.shutdown();
    daemonConn.close();
  });

  it("sends clientTurnId on cancel, skips duplicate/late unscoped aborts, and ignores other clients' turnFinished", async () => {
    const notifications = new Set<(notification: JsonRpcNotification) => void>();
    const emit = (method: string, params: Record<string, unknown>) => {
      for (const listener of notifications) {
        listener({ jsonrpc: "2.0", method, params });
      }
    };

    const abortPayloads: Array<Record<string, unknown>> = [];
    let failNextAbort = false;
    let lastClientTurnId: string | undefined;

    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return {
            sessionId: "sess-scoped-cancel",
            workspaceRoot: "/tmp/ws",
            hostKind: "acp",
            createdAt: new Date().toISOString(),
            isBusy: false,
            approvalLevel: "default",
            agentMode: "agent",
            model: "fixture-model",
            sessionKind: "default",
            attachmentCount: 0,
          };
        case SESSION_ATTACH:
          return {
            session: {
              sessionId: "sess-scoped-cancel",
              workspaceRoot: "/tmp/ws",
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              isBusy: false,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 1,
            },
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

    const fakeDaemon = {
      onNotification(listener: (n: JsonRpcNotification) => void) {
        notifications.add(listener);
        return () => notifications.delete(listener);
      },
      onDisconnect: () => () => {},
      onConnected: () => () => {},
      close() {},
      async ensureConnected() {
        return { isConnected: () => true, call: rpcCall };
      },
      call: rpcCall,
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    // Cancel on an idle session with no owned turn must not send an unscoped session.abort.
    await manager.cancel(sessionId);
    assert.deepEqual(abortPayloads, []);

    // Submit a queued turn; first cancel fails transiently so ownedTurnId must remain tracked.
    const prompt = manager.runPrompt(sessionId, "Queued ACP turn", [], []);
    await Promise.resolve();
    const submittedId = lastClientTurnId;
    assert.ok(submittedId);

    failNextAbort = true;
    await manager.cancel(sessionId);
    assert.equal(await prompt, "cancelled");
    assert.deepEqual(abortPayloads, [{ sessionId, clientTurnId: submittedId }]);

    // Another client's turnFinished must NOT clear ACP's unconfirmed ownedTurnId.
    emit(SESSION_TURN_FINISHED, {
      sessionId,
      stopReason: "completed",
      clientTurnId: "other-client-turn",
    });

    // Retry cancel still targets submittedId (never an unscoped abort).
    await manager.cancel(sessionId);
    assert.deepEqual(abortPayloads, [
      { sessionId, clientTurnId: submittedId },
      { sessionId, clientTurnId: submittedId },
    ]);

    // Subsequent duplicate cancel after successful abort is a local no-op (no unscoped abort).
    await manager.cancel(sessionId);
    assert.equal(abortPayloads.length, 2);

    await manager.shutdown();
  });

  it("never sends an unscoped abort after loadSession or reconnect on another client's busy session", async () => {
    const notifications = new Set<(notification: JsonRpcNotification) => void>();
    const disconnectListeners = new Set<(error: Error) => void>();
    const connectedListeners = new Set<(client: ServerRpcClient) => Promise<void> | void>();
    const emit = (method: string, params: Record<string, unknown>) => {
      for (const listener of notifications) {
        listener({ jsonrpc: "2.0", method, params });
      }
    };

    let connected = true;
    const abortPayloads: Array<Record<string, unknown>> = [];
    let lastClientTurnId: string | undefined;

    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return {
            sessionId: "sess-other-client-busy",
            workspaceRoot: "/tmp/ws",
            hostKind: "cli",
            createdAt: new Date().toISOString(),
            isBusy: true,
            approvalLevel: "default",
            agentMode: "agent",
            model: "fixture-model",
            sessionKind: "default",
            attachmentCount: 1,
          };
        case SESSION_ATTACH:
          return {
            session: {
              sessionId: "sess-other-client-busy",
              workspaceRoot: "/tmp/ws",
              hostKind: "cli",
              createdAt: new Date().toISOString(),
              isBusy: true,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 2,
            },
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

    const fakeDaemon = {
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
      async ensureConnected() {
        const client = { isConnected: () => true, call: rpcCall } as unknown as ServerRpcClient;
        if (!connected) {
          connected = true;
          for (const listener of connectedListeners) {
            await listener(client);
          }
        }
        return client;
      },
      async call(method: string, params?: Record<string, unknown>) {
        const client = await fakeDaemon.ensureConnected();
        return client.call(method, params);
      },
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );
    const loaded = await manager.loadSession("sess-other-client-busy", "/tmp/ws", () => {});

    // Neither cancel nor reconnect while another client is busy may emit an unscoped abort.
    await manager.cancel(loaded.sessionId);
    assert.deepEqual(abortPayloads, []);

    connected = false;
    for (const listener of disconnectListeners) {
      listener(new Error("transient drop"));
    }
    await fakeDaemon.ensureConnected();

    await manager.cancel(loaded.sessionId);
    assert.deepEqual(abortPayloads, []);

    // Submitting an ACP prompt queues behind Client A without aborting Client A.
    const prompt = manager.runPrompt(loaded.sessionId, "Queued ACP prompt", [], []);
    await new Promise((resolve) => setTimeout(resolve, 10));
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
    const disconnectListeners = new Set<(error: Error) => void>();
    const connectedListeners = new Set<(client: ServerRpcClient) => Promise<void> | void>();

    let connected = true;
    let reattached = false;
    const abortPayloads: Array<Record<string, unknown>> = [];
    let lastClientTurnId: string | undefined;

    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return {
            sessionId: "sess-queued-reattach",
            workspaceRoot: "/tmp/ws",
            hostKind: "acp",
            createdAt: new Date().toISOString(),
            isBusy: false,
            approvalLevel: "default",
            agentMode: "agent",
            model: "fixture-model",
            sessionKind: "default",
            attachmentCount: 0,
          };
        case SESSION_ATTACH:
          return {
            session: {
              sessionId: "sess-queued-reattach",
              workspaceRoot: "/tmp/ws",
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              // Simulate the daemon's persist() -> drainQueue() gap: isBusy is false while queuedTurns is 1.
              isBusy: false,
              queuedTurns: reattached ? 1 : 0,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 1,
            },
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

    const fakeDaemon = {
      onNotification: () => () => {},
      onDisconnect(listener: (error: Error) => void) {
        disconnectListeners.add(listener);
        return () => disconnectListeners.delete(listener);
      },
      onConnected(listener: (client: ServerRpcClient) => Promise<void> | void) {
        connectedListeners.add(listener);
        return () => connectedListeners.delete(listener);
      },
      close() {},
      async ensureConnected() {
        const client = { isConnected: () => true, call: rpcCall } as unknown as ServerRpcClient;
        if (!connected) {
          connected = true;
          reattached = true;
          for (const listener of connectedListeners) {
            await listener(client);
          }
        }
        return client;
      },
      async call(method: string, params?: Record<string, unknown>) {
        const client = await fakeDaemon.ensureConnected();
        return client.call(method, params);
      },
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws" },
      fakeDaemon,
    );
    const { sessionId } = await manager.createSession("/tmp/ws", () => {});

    const prompt = manager.runPrompt(sessionId, "Queued before gap", [], []);
    await Promise.resolve();
    const turnId = lastClientTurnId;
    assert.ok(turnId);

    connected = false;
    for (const listener of disconnectListeners) {
      listener(new Error("socket dropped"));
    }
    await assert.rejects(() => prompt, /socket dropped/);

    // Reconnect lands in the persist() -> drainQueue() gap (isBusy: false, queuedTurns: 1).
    await fakeDaemon.ensureConnected();
    await manager.cancel(sessionId);
    assert.deepEqual(abortPayloads, [{ sessionId, clientTurnId: turnId }]);

    await manager.shutdown();
  });

  it("updates workspaceRoot and refreshes enabledSkillCatalog on session.workspaceChanged and reattachSessions drift", async () => {
    const notifications = new Set<(notification: JsonRpcNotification) => void>();
    const disconnectListeners = new Set<(error: Error) => void>();
    const connectedListeners = new Set<(client: ServerRpcClient) => Promise<void>>();
    const emit = (method: string, params: Record<string, unknown>) => {
      for (const listener of notifications) {
        listener({ jsonrpc: "2.0", method, params });
      }
    };

    const resolveSkillCalls: Array<Record<string, unknown>> = [];
    const metadataCalls: Array<Record<string, unknown>> = [];
    let currentDaemonWorkspace = "/tmp/ws-initial";
    let connected = true;

    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return {
            sessionId: "sess-ws",
            workspaceRoot: currentDaemonWorkspace,
            hostKind: "acp",
            createdAt: new Date().toISOString(),
            isBusy: false,
            approvalLevel: "default",
            agentMode: "agent",
            model: "fixture-model",
            sessionKind: "default",
            attachmentCount: 0,
          };
        case SESSION_ATTACH:
          return {
            session: {
              sessionId: "sess-ws",
              workspaceRoot: currentDaemonWorkspace,
              hostKind: "acp",
              createdAt: new Date().toISOString(),
              isBusy: false,
              approvalLevel: "default",
              agentMode: "agent",
              model: "fixture-model",
              sessionKind: "default",
              attachmentCount: 1,
            },
            snapshot: {},
          };
        case "host.loadCliMetadata": {
          metadataCalls.push({ ...params });
          const ws = String(params?.["workspaceRoot"] ?? "");
          return {
            skillEntries: [
              {
                enabled: true,
                source: {
                  id: `skill:${path.basename(ws)}`,
                  name: `skill-${path.basename(ws)}`,
                  description: `Skill for ${ws}`,
                  path: path.join(ws, "SKILL.md"),
                },
              },
            ],
            extensionSkillEntries: [],
          };
        }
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
        case "session.setMode":
          return { ok: true };
        case SESSION_DETACH:
          return { closed: true };
        default:
          return {};
      }
    };

    const fakeDaemon = {
      onNotification(listener: (n: JsonRpcNotification) => void) {
        notifications.add(listener);
        return () => notifications.delete(listener);
      },
      onDisconnect(listener: (error: Error) => void) {
        disconnectListeners.add(listener);
        return () => disconnectListeners.delete(listener);
      },
      onConnected(listener: (client: ServerRpcClient) => Promise<void>) {
        connectedListeners.add(listener);
        return () => connectedListeners.delete(listener);
      },
      close() {},
      async ensureConnected() {
        const client = { isConnected: () => true, call: rpcCall } as unknown as ServerRpcClient;
        if (!connected) {
          connected = true;
          for (const listener of connectedListeners) {
            await listener(client);
          }
        }
        return client;
      },
      async call(method: string, params?: Record<string, unknown>) {
        const client = await fakeDaemon.ensureConnected();
        return client.call(method, params);
      },
    } as unknown as AcpDaemonConnection;

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/tmp/ws-initial" },
      fakeDaemon,
    );
    const created = await manager.createSession("/tmp/ws-initial", () => {});
    assert.equal(created.workspaceRoot, "/tmp/ws-initial");
    assert.deepEqual(
      created.enabledSkillCatalog.map((s) => s.name),
      ["skill-ws-initial"],
    );

    // 1. Live session.workspaceChanged updates workspaceRoot and refreshes enabledSkillCatalog.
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
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(manager.getSession(created.sessionId)?.workspaceRoot, "/tmp/ws-live-move");
    assert.deepEqual(
      manager.getSession(created.sessionId)?.enabledSkillCatalog.map((s) => s.name),
      ["skill-ws-live-move"],
    );

    // 2. Disconnect, daemon moves session offline, reconnect reattaches and syncs workspaceRoot + skills.
    connected = false;
    for (const listener of disconnectListeners) {
      listener(new Error("socket dropped"));
    }
    currentDaemonWorkspace = "/tmp/ws-offline-drift";
    await fakeDaemon.ensureConnected();

    assert.equal(manager.getSession(created.sessionId)?.workspaceRoot, "/tmp/ws-offline-drift");
    assert.deepEqual(
      manager.getSession(created.sessionId)?.enabledSkillCatalog.map((s) => s.name),
      ["skill-ws-offline-drift"],
    );

    // setSessionMode uses the updated workspaceRoot rather than the stale initial root.
    await manager.setSessionMode(created.sessionId, "plan");
    assert.equal(metadataCalls.at(-1)?.["workspaceRoot"], "/tmp/ws-offline-drift");
    assert.equal(metadataCalls.at(-1)?.["workspaceBinding"], "project");

    // 3. Moving to workspaceBinding "none" retains the binding across setSessionMode, resolveActiveSkill, and reconnect.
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
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(manager.getSession(created.sessionId)?.workspaceBinding, "none");
    assert.equal(metadataCalls.at(-1)?.["workspaceBinding"], "none");

    await manager.setSessionMode(created.sessionId, "agent");
    assert.equal(metadataCalls.at(-1)?.["workspaceRoot"], homeRoot);
    assert.equal(metadataCalls.at(-1)?.["workspaceBinding"], "none");

    await manager.resolveActiveSkill(created.sessionId, {
      id: "skill:user",
      name: "skill-user",
      description: "User skill",
      path: "/tmp/user/SKILL.md",
      scope: "user",
    });
    assert.equal(resolveSkillCalls.at(-1)?.["workspaceRoot"], homeRoot);
    assert.equal(resolveSkillCalls.at(-1)?.["workspaceBinding"], "none");

    // Disconnect and reconnect while daemon remains at homeRoot (no-workspace) -> keeps "none" binding.
    connected = false;
    for (const listener of disconnectListeners) {
      listener(new Error("socket dropped again"));
    }
    await fakeDaemon.ensureConnected();
    assert.equal(manager.getSession(created.sessionId)?.workspaceBinding, "none");

    await manager.shutdown();
  });
});
