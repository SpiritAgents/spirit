import assert from "node:assert/strict";
import { describe, it } from "vitest";

import {
  IDLE_GRACE_TICKS,
  SessionTurnScheduler,
  type QueuedUserTurn,
  type ServerTurnResult,
  type SessionTurnSchedulerHost,
  type TurnStopReason,
} from "../src/session-turn-scheduler.js";
import type { ServerRuntimeResult } from "../src/runtime-factory.js";

interface FakeRuntimeHarness {
  scheduler: SessionTurnScheduler;
  startedTurns: Array<{ text: string; clientTurnId?: string }>;
  activeFinished: Array<{
    stopReason: TurnStopReason;
    result?: ServerTurnResult;
    clientTurnId?: string;
  }>;
  queuedFinished: Array<{
    stopReason: TurnStopReason;
    result?: ServerTurnResult;
    clientTurnId?: string;
  }>;
  busyChanges: boolean[];
  snapshotCount: () => number;
  abortCount: () => number;
  persistCount: () => number;
  setRuntimeBusy: (busy: boolean) => void;
  setPendingApproval: (pending: boolean) => void;
  setCompletedTurnResult: (result: unknown) => void;
  setStartStreamingError: (error: Error | undefined) => void;
  setRefreshConfigHook: (hook: (() => Promise<void>) | undefined) => void;
  setPrepareHook: (hook: ((turn: QueuedUserTurn) => Promise<void>) | undefined) => void;
}

function createHarness(): FakeRuntimeHarness {
  let runtimeBusy = false;
  let pendingApproval = false;
  let completedTurnResult: unknown;
  let startStreamingError: Error | undefined;
  let refreshConfigHook: (() => Promise<void>) | undefined;
  let prepareHook: ((turn: QueuedUserTurn) => Promise<void>) | undefined;
  let snapshots = 0;
  let aborts = 0;
  let persists = 0;
  let sequence = 0;
  let operations: Promise<void> = Promise.resolve();

  const startedTurns: Array<{ text: string; clientTurnId?: string }> = [];
  const activeFinished: Array<{
    stopReason: TurnStopReason;
    result?: ServerTurnResult;
    clientTurnId?: string;
  }> = [];
  const queuedFinished: Array<{
    stopReason: TurnStopReason;
    result?: ServerTurnResult;
    clientTurnId?: string;
  }> = [];
  const busyChanges: boolean[] = [];

  const runtimeResult = {
    providerId: "fixture-provider",
    presentation: {
      append: () => ++sequence,
    },
    refreshTurnConfig: async () => {
      if (refreshConfigHook) {
        await refreshConfigHook();
      }
    },
    persist: async () => {
      persists += 1;
    },
    runtime: {
      isBusy: () => runtimeBusy,
      hasPendingApproval: () => pendingApproval,
      hasPendingQuestions: () => false,
      hasPendingBackgroundTaskNotifications: () => false,
      pendingImagePaths: () => [],
      startUserTurnStreaming: async (text: string) => {
        if (startStreamingError) {
          throw startStreamingError;
        }
        runtimeBusy = true;
        const activeId = scheduler.activeClientTurnId();
        startedTurns.push({
          text,
          ...(activeId ? { clientTurnId: activeId } : {}),
        });
      },
      takeCompletedTurnResult: () => {
        const result = completedTurnResult;
        completedTurnResult = undefined;
        return result;
      },
      takeCompletedManualHistoryCompactionResult: () => undefined,
      abort: () => {
        aborts += 1;
        runtimeBusy = false;
      },
    },
  } as unknown as ServerRuntimeResult;

  const host: SessionTurnSchedulerHost = {
    sessionId: "sess-scheduler-test",
    getRuntimeResult: () => runtimeResult,
    serialize: <T>(action: () => Promise<T>): Promise<T> => {
      const run = operations.then(action, action);
      operations = run.then(
        () => {},
        () => {},
      );
      return run;
    },
    prepareUserTurnStart: async (turn, isStillCurrent) => {
      if (prepareHook) {
        await prepareHook(turn);
      }
      if (!isStillCurrent()) {
        return null;
      }
      return { activeSkills: turn.activeSkills, daemonTitled: false };
    },
    onUserTurnBroadcast: () => {},
    onUserTurnStarted: () => {},
    onActiveTurnFinished: (stopReason, result, clientTurnId) => {
      activeFinished.push({
        stopReason,
        ...(result ? { result } : {}),
        ...(clientTurnId ? { clientTurnId } : {}),
      });
    },
    onQueuedTurnFinished: (stopReason, result, clientTurnId) => {
      queuedFinished.push({
        stopReason,
        ...(result ? { result } : {}),
        ...(clientTurnId ? { clientTurnId } : {}),
      });
    },
    onSnapshotChanged: () => {
      snapshots += 1;
    },
    onBusyChanged: (isBusy) => {
      busyChanges.push(isBusy);
    },
    onPersistError: () => {},
  };

  const scheduler = new SessionTurnScheduler(host);

  return {
    scheduler,
    startedTurns,
    activeFinished,
    queuedFinished,
    busyChanges,
    snapshotCount: () => snapshots,
    abortCount: () => aborts,
    persistCount: () => persists,
    setRuntimeBusy: (busy) => {
      runtimeBusy = busy;
    },
    setPendingApproval: (pending) => {
      pendingApproval = pending;
    },
    setCompletedTurnResult: (result) => {
      completedTurnResult = result;
    },
    setStartStreamingError: (error) => {
      startStreamingError = error;
    },
    setRefreshConfigHook: (hook) => {
      refreshConfigHook = hook;
    },
    setPrepareHook: (hook) => {
      prepareHook = hook;
    },
  };
}

describe("SessionTurnScheduler", () => {
  it("starts an idle turn, queues subsequent turns, and drains FIFO on completion", async () => {
    const h = createHarness();

    assert.deepEqual(await h.scheduler.submitUserTurn({ text: "Turn A", clientTurnId: "turn-a" }), {
      accepted: true,
    });
    assert.equal(h.scheduler.isTurnActive(), true);
    assert.equal(h.scheduler.activeClientTurnId(), "turn-a");
    assert.equal(h.scheduler.queuedCount(), 0);

    assert.deepEqual(await h.scheduler.submitUserTurn({ text: "Turn B", clientTurnId: "turn-b" }), {
      queued: true,
      position: 1,
    });
    assert.equal(h.scheduler.queuedCount(), 1);
    assert.deepEqual(h.startedTurns, [{ text: "Turn A", clientTurnId: "turn-a" }]);

    // Complete Turn A -> drains Turn B automatically.
    h.setRuntimeBusy(false);
    h.setCompletedTurnResult({
      kind: "completed",
      assistantText: "Answer A",
      toolExecutions: [],
    });
    await h.scheduler.advanceAfterPoll();

    assert.deepEqual(h.activeFinished, [
      {
        stopReason: "completed",
        result: { kind: "completed", assistantText: "Answer A", toolExecutions: [] },
        clientTurnId: "turn-a",
      },
    ]);
    assert.equal(h.scheduler.isTurnActive(), true);
    assert.equal(h.scheduler.activeClientTurnId(), "turn-b");
    assert.equal(h.scheduler.queuedCount(), 0);
    assert.deepEqual(h.startedTurns, [
      { text: "Turn A", clientTurnId: "turn-a" },
      { text: "Turn B", clientTurnId: "turn-b" },
    ]);
  });

  it("emits failed completion for a queued turn whose start fails and continues draining", async () => {
    const h = createHarness();
    await h.scheduler.submitUserTurn({ text: "Turn A", clientTurnId: "turn-a" });
    await h.scheduler.submitUserTurn({ text: "Turn B", clientTurnId: "turn-b" });
    await h.scheduler.submitUserTurn({ text: "Turn C", clientTurnId: "turn-c" });

    let attempts = 0;
    h.setRefreshConfigHook(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("config failed for B");
      }
    });

    h.setRuntimeBusy(false);
    h.setCompletedTurnResult({
      kind: "completed",
      assistantText: "Done A",
      toolExecutions: [],
    });
    await h.scheduler.advanceAfterPoll();

    assert.equal(h.queuedFinished.length, 1);
    assert.equal(h.queuedFinished[0]?.stopReason, "failed");
    assert.equal(h.queuedFinished[0]?.clientTurnId, "turn-b");
    assert.equal(h.scheduler.activeClientTurnId(), "turn-c");
    assert.deepEqual(h.startedTurns, [
      { text: "Turn A", clientTurnId: "turn-a" },
      { text: "Turn C", clientTurnId: "turn-c" },
    ]);
  });

  it("cancels a stuck active turn after IDLE_GRACE_TICKS", async () => {
    const h = createHarness();
    await h.scheduler.submitUserTurn({ text: "Stuck turn", clientTurnId: "turn-stuck" });
    h.setRuntimeBusy(false);

    for (let i = 0; i < IDLE_GRACE_TICKS - 1; i += 1) {
      await h.scheduler.advanceAfterPoll();
      assert.equal(h.scheduler.isTurnActive(), true);
    }

    await h.scheduler.advanceAfterPoll();
    assert.equal(h.scheduler.isTurnActive(), false);
    assert.deepEqual(h.activeFinished, [
      {
        stopReason: "cancelled",
        clientTurnId: "turn-stuck",
      },
    ]);
  });

  it("rejects empty turns and turns submitted while pending input exists on an idle session", async () => {
    const h = createHarness();
    await assert.rejects(() => h.scheduler.submitUserTurn({ text: "   " }), /empty user turn/);

    h.setPendingApproval(true);
    await assert.rejects(
      () => h.scheduler.submitUserTurn({ text: "Blocked" }),
      /pending approval or questionnaire/,
    );
  });
});
