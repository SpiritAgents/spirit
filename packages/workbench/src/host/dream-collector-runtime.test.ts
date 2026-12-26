import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "vitest";

import {
  closeSharedDesktopServerClient,
  type RemoteDesktopRuntime,
} from "@spiritagent/sessions/host/remote-runtime";
import {
  configureServerConnector,
  resetServerConnectorForTests,
  type ServerNotificationListener,
} from "@spiritagent/sessions/host/server-connector";
import { runWithSpiritDataDir } from "@spiritagent/sessions/host/storage";
import { createHostDreamStore } from "@spiritagent/automations";
import { emptyDreamCollectorSnapshot, runDesktopDreamCollectorOnce } from "./dreams.js";

import {
  createDreamCollectorRuntime,
  disposeDreamCollectorRuntime,
  resumeDreamCollectorTurn,
  submitDreamCollectorTurn,
} from "./dream-collector-runtime.js";

afterEach(async () => {
  await closeSharedDesktopServerClient();
  resetServerConnectorForTests();
});

function setupMockDaemon(options: {
  workspaceRoot: string;
  onCall?(method: string, params: Record<string, unknown>): unknown;
  onSubmitTurn: (
    sessionId: string,
    emit: (method: string, params: Record<string, unknown>) => void,
  ) => void;
}) {
  const listeners = new Set<ServerNotificationListener>();
  const emit = (method: string, params: Record<string, unknown>) => {
    for (const listener of listeners) {
      listener({ method, params });
    }
  };
  configureServerConnector(async () => ({
    client: {
      async call<Result = unknown>(method: string, params?: unknown): Promise<Result> {
        const record = (params ?? {}) as Record<string, unknown>;
        const custom = options.onCall?.(method, record);
        if (custom !== undefined) return custom as Result;
        if (method === "server.initialize") return {} as Result;
        if (method === "session.create") {
          return { sessionId: String(record["sessionId"]), restoredFromDisk: false } as Result;
        }
        if (method === "session.attach") {
          return {
            session: {
              sessionId: String(record["sessionId"]),
              workspaceRoot: options.workspaceRoot,
              model: "mock-model",
              providerId: "mock",
              approvalLevel: "default",
              initialized: false,
            },
            snapshot: {
              pendingImagePaths: [],
              pendingMcpResources: [],
              hasPendingApproval: false,
              hasPendingManualApproval: false,
              hasPendingQuestions: false,
              childSessions: [],
              isBusy: false,
              approvalLevel: "default",
            },
          } as Result;
        }
        if (method === "session.submitUserTurn") {
          options.onSubmitTurn(String(record["sessionId"]), emit);
          return {} as Result;
        }
        if (method === "session.readPresentation") {
          return {
            messages: [],
            assistantAux: [],
            llmHistory: [],
            subagentSessions: [],
          } as Result;
        }
        if (method === "session.close" || method === "session.detach") {
          return {} as Result;
        }
        return {} as Result;
      },
      onNotification(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      onDisconnect() {
        return () => {};
      },
      close() {},
    },
  }));
}

test("Dreams skip unavailable models and submit only the matching request history to each collector", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "dream-"));
  try {
    const workspace = { workspaceRoot: dir, gitBranch: "main" };
    const model = { providerId: "mock", name: "mock-model" };
    const source = {
      ...workspace,
      sessionId: "00000000-0000-4000-8000-000000000001",
      modifiedAtUnixMs: Date.now(),
      displayName: "Private annotation",
      requestSource: { model, start: 1, end: 3 },
    };
    const offline = {
      ...source,
      sessionId: "00000000-0000-4000-8000-000000000002",
      modifiedAtUnixMs: source.modifiedAtUnixMs - 10,
      requestSource: { model: { ...model, providerId: "offline" }, start: 0, end: 1 },
    };
    const calls: string[] = [];
    setupMockDaemon({
      ...workspace,
      onCall(method, params) {
        calls.push(method);
        if (method === "session.listStored") return [offline, source];
        if (method === "provider.listInstances")
          return {
            instances: [
              {
                id: model.providerId,
                status: "ready",
                enabled: true,
                credentialsConfigured: true,
                contribution: { capabilities: ["chat"] },
                models: [{ name: model.name, profile: { capabilities: ["languageModel"] } }],
              },
            ],
          };
        if (method === "session.loadStored") {
          assert.equal(params.sessionId, source.sessionId);
          return {
            ...source,
            activeModel: offline.requestSource.model,
            llmHistory: [
              { role: "user", content: [{ type: "text", text: "Trimmed before the request" }] },
              { role: "user", content: [{ type: "text", text: "Prepare the report" }] },
              { role: "assistant", content: [{ type: "text", text: "Report ready" }] },
              { role: "user", content: [{ type: "text", text: "Locally cancelled message" }] },
            ],
          };
        }
        if (method === "session.create") {
          assert.deepEqual(params.modelRef, model);
          assert.equal(params.approvalLevel, "default");
        }
        if (method === "session.submitUserTurn") {
          const prompt = String(params.text);
          assert.match(prompt, /Prepare the report/);
          assert.match(prompt, /Report ready/);
          assert.doesNotMatch(prompt, /Trimmed before|Locally cancelled|Private annotation/);
        }
      },
      onSubmitTurn(sessionId, emit) {
        setImmediate(() =>
          emit("session.turnFinished", {
            sessionId,
            stopReason: "completed",
            result: { kind: "completed", assistantText: "Done", toolExecutions: [] },
          }),
        );
      },
    });
    await runWithSpiritDataDir(dir, async () => {
      let status = emptyDreamCollectorSnapshot("idle");
      const run = () =>
        runDesktopDreamCollectorOnce(
          { ...workspace, debugMode: false },
          {
            getStatus: () => status,
            setStatus: (value) => {
              status = value;
            },
          },
        );
      await run();
      assert.equal(status.processedCount, 1);
      assert.equal(status.pendingCount, 1);
      assert.ok(calls.includes("session.deleteStored"));
      await run();
      assert.equal(status.state, "missing-model");
      assert.equal(calls.filter((name) => name === "session.create").length, 1);
      assert.equal(calls.filter((name) => name === "provider.listInstances").length, 2);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failed Dream source retains its checkpoint and releases the next eligible source", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "dream-"));
  try {
    const workspace = { workspaceRoot: dir, gitBranch: "main" };
    const model = { providerId: "mock", name: "mock-model" };
    const source = {
      ...workspace,
      sessionId: "00000000-0000-4000-8000-000000000001",
      displayName: "First",
      modifiedAtUnixMs: Date.now() - 100,
      requestSource: { model, start: 0, end: 2 },
    };
    const second = {
      ...source,
      sessionId: "00000000-0000-4000-8000-000000000002",
      modifiedAtUnixMs: Date.now(),
      displayName: "Second",
    };
    const selected: string[] = [];
    setupMockDaemon({
      ...workspace,
      onCall(method, params) {
        if (method === "session.listStored") return [source, second];
        if (method === "provider.listInstances")
          return {
            instances: [
              {
                id: model.providerId,
                status: "ready",
                enabled: true,
                credentialsConfigured: true,
                contribution: { capabilities: ["chat"] },
                models: [{ name: model.name, profile: { capabilities: ["languageModel"] } }],
              },
            ],
          };
        if (method === "session.loadStored") {
          selected.push(String(params.sessionId));
          return {
            ...(params.sessionId === source.sessionId ? source : second),
            llmHistory: [
              { role: "user", content: [{ type: "text", text: "Review" }] },
              { role: "assistant", content: [{ type: "text", text: "Done" }] },
            ],
          };
        }
        if (method === "session.create" && selected.at(-1) === source.sessionId)
          throw new Error("The selected provider changed.");
      },
      onSubmitTurn(sessionId, emit) {
        setImmediate(() =>
          emit("session.turnFinished", {
            sessionId,
            stopReason: "completed",
            result: { kind: "completed", assistantText: "Done", toolExecutions: [] },
          }),
        );
      },
    });
    await runWithSpiritDataDir(dir, async () => {
      const store = createHostDreamStore({ spiritDataDir: dir, scope: workspace });
      const checkpoint = {
        sessionId: source.sessionId,
        lastProcessedSavedAtUnixMs: source.modifiedAtUnixMs - 1,
        lastProcessedMessageCount: 1,
        lastProcessedPrefixHash: "prior",
        lastRunAtUnixMs: source.modifiedAtUnixMs - 1,
      };
      await store.upsertSessionProgress(checkpoint);
      let status = emptyDreamCollectorSnapshot("idle");
      const run = () =>
        runDesktopDreamCollectorOnce(
          { ...workspace, debugMode: false },
          {
            getStatus: () => status,
            setStatus: (next) => {
              status = next;
            },
          },
        );
      await run();
      assert.match(status.lastError ?? "", /selected provider changed/);
      assert.equal(status.backoffUntilUnixMs, undefined);
      assert.equal(status.processedCount, 0);
      const failed = (await store.pruneAndListSessionProgress(Date.now())).sessionProgress.find(
        (p) => p.sessionId === source.sessionId,
      );
      assert.ok(failed);
      assert.equal(failed.lastProcessedSavedAtUnixMs, checkpoint.lastProcessedSavedAtUnixMs);
      assert.equal(failed.lastProcessedMessageCount, 1);
      assert.equal(failed.lastProcessedPrefixHash, "prior");
      assert.ok((failed.cooldownUntilUnixMs ?? 0) > Date.now());
      await run();
      assert.deepEqual(selected, [source.sessionId, second.sessionId]);
      assert.equal(status.processedCount, 1);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("submitDreamCollectorTurn parks on activity notifications instead of busy-spinning", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-dream-runtime-"));
  try {
    setupMockDaemon({
      workspaceRoot: dir,
      onSubmitTurn: (sessionId, emit) => {
        setTimeout(() => {
          emit("session.userTurnSubmitted", { sessionId, text: "collect" });
          emit("runtime.event", {
            sessionId,
            event: { kind: "assistant-chunk", text: "Collected dream." },
          });
          emit("session.turnFinished", {
            sessionId,
            stopReason: "completed",
            result: {
              kind: "completed",
              assistantText: "Collected dream.",
              toolExecutions: [],
            },
          });
        }, 120);
      },
    });

    await runWithSpiritDataDir(dir, async () => {
      const handle = await createDreamCollectorRuntime({
        sessionId: "00000000-0000-4000-8000-000000000101",
        workspaceRoot: dir,
        gitBranch: "main",
        modelRef: { providerId: "mock", name: "mock-model" },
        dreamSourceSession: { sessionId: "00000000-0000-4000-8000-000000000001" },
      });

      let pollCalls = 0;
      const origPoll = handle.runtime.poll.bind(handle.runtime);
      handle.runtime.poll = async () => {
        pollCalls += 1;
        return origPoll();
      };

      try {
        const result = await submitDreamCollectorTurn(handle.runtime, "collect");
        assert.equal(result.kind, "completed");
        assert.equal(result.assistantText, "Collected dream.");
        assert.equal(handle.runtime.needsProjection(), false);
        // Only the initial pre-park poll runs while awaiting session.turnFinished.
        assert.ok(pollCalls <= 2, `expected <= 2 poll calls, got ${pollCalls}`);
      } finally {
        await disposeDreamCollectorRuntime(handle);
      }
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("submitDreamCollectorTurn throws promptly when cancelled or disposed mid-turn", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-dream-runtime-cancel-"));
  try {
    let triggerCancel: (() => void) | undefined;
    setupMockDaemon({
      workspaceRoot: dir,
      onSubmitTurn: (sessionId, emit) => {
        triggerCancel = () => {
          emit("session.turnFinished", {
            sessionId,
            stopReason: "cancelled",
          });
        };
      },
    });

    await runWithSpiritDataDir(dir, async () => {
      const handle = await createDreamCollectorRuntime({
        sessionId: "00000000-0000-4000-8000-000000000102",
        workspaceRoot: dir,
        gitBranch: "main",
        modelRef: { providerId: "mock", name: "mock-model" },
        dreamSourceSession: { sessionId: "00000000-0000-4000-8000-000000000001" },
      });
      try {
        const turnPromise = submitDreamCollectorTurn(handle.runtime, "collect");
        setTimeout(() => triggerCancel?.(), 30);
        await assert.rejects(turnPromise, /Dream collector runtime ended without a turn result\./);
      } finally {
        await disposeDreamCollectorRuntime(handle);
      }
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("disposeDreamCollectorRuntime wakes a parked turn waiter immediately", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-dream-runtime-dispose-"));
  try {
    setupMockDaemon({
      workspaceRoot: dir,
      onSubmitTurn: () => {
        // Never sends turnFinished; dispose must unblock the waiter.
      },
    });

    await runWithSpiritDataDir(dir, async () => {
      const handle = await createDreamCollectorRuntime({
        sessionId: "00000000-0000-4000-8000-000000000103",
        workspaceRoot: dir,
        gitBranch: "main",
        modelRef: { providerId: "mock", name: "mock-model" },
        dreamSourceSession: { sessionId: "00000000-0000-4000-8000-000000000001" },
      });
      const turnPromise = submitDreamCollectorTurn(handle.runtime, "collect");
      setTimeout(() => {
        void disposeDreamCollectorRuntime(handle);
      }, 30);
      await assert.rejects(turnPromise, /Dream collector runtime ended without a turn result\./);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resumeDreamCollectorTurn works with an untracked runtime without busy-spinning", async () => {
  let completed:
    | {
        kind: "completed";
        assistantText: string;
        state: undefined;
        requestTrace: never[];
        toolExecutions: never[];
        compactions: never[];
      }
    | undefined;
  let busy = true;
  let pollCalls = 0;
  const mockRuntime = {
    drainEvents: () => [],
    takeCompletedTurnResult: () => {
      const current = completed;
      completed = undefined;
      return current;
    },
    isBusy: () => busy,
    poll: async () => {
      pollCalls += 1;
    },
  } as unknown as RemoteDesktopRuntime;

  const result = await resumeDreamCollectorTurn(mockRuntime, async () => {
    setTimeout(() => {
      busy = false;
      completed = {
        kind: "completed",
        assistantText: "Resumed.",
        state: undefined,
        requestTrace: [],
        toolExecutions: [],
        compactions: [],
      };
    }, 60);
  });

  assert.equal(result.kind, "completed");
  assert.equal(result.assistantText, "Resumed.");
  assert.ok(pollCalls < 10, `expected timer backoff (< 10 polls), got ${pollCalls}`);
});
