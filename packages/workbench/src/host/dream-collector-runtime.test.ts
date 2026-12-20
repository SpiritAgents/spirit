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
        if (method === "session.exportArchive") {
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

test("submitDreamCollectorTurn parks on activity notifications instead of busy-spinning", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-dream-runtime-"));
  try {
    setupMockDaemon({
      workspaceRoot: dir,
      onSubmitTurn: (sessionId, emit) => {
        setTimeout(() => {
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
