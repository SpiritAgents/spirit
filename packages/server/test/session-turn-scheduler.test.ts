import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { RuntimePresentationPayload } from "@spiritagent/sessions";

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
  journal: RuntimePresentationPayload[];
  broadcasts: { text: string; inTurn: true | undefined }[];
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
    queued?: boolean;
  }>;
  busyChanges: boolean[];
  snapshotCount: () => number;
  abortCount: () => number;
  persistCount: () => number;
  serializedWork: () => Promise<void>;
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
  const journal: RuntimePresentationPayload[] = [];
  const broadcasts: FakeRuntimeHarness["broadcasts"] = [];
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
    queued?: boolean;
  }> = [];
  const busyChanges: boolean[] = [];

  const runtimeResult = {
    providerId: "fixture-provider",
    presentation: {
      append: (entry: RuntimePresentationPayload) => journal.push(entry),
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
      history: () => [],
      isBusy: () => runtimeBusy,
      hasPendingApproval: () => pendingApproval,
      hasPendingQuestions: () => false,
      hasPendingBackgroundTaskNotifications: () => false,
      prepareThreadMessage: async (text: string, senderThreadId: string) => ({
        text,
        senderThreadId,
        additionalContexts: [],
      }),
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
      takeCompletedManualForegroundCompactionResult: () => undefined,
      abort: () => {
        aborts += 1;
        runtimeBusy = false;
      },
    },
  } as unknown as ServerRuntimeResult;

  const host: SessionTurnSchedulerHost = {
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
      return { activeSkills: turn.activeSkills };
    },
    messageSender: () => ({ kind: "internal" }),
    onUserTurnBroadcast: ({ text, inTurn }) => broadcasts.push({ text, inTurn }),
    onUserTurnStarted: () => {},
    onActiveTurnFinished: (stopReason, result, clientTurnId) => {
      activeFinished.push({
        stopReason,
        ...(result ? { result } : {}),
        ...(clientTurnId ? { clientTurnId } : {}),
      });
    },
    onQueuedTurnFinished: (stopReason, result, clientTurnId, options) => {
      queuedFinished.push({
        stopReason,
        ...(result ? { result } : {}),
        ...(clientTurnId ? { clientTurnId } : {}),
        ...(options?.queued ? { queued: true } : {}),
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
    journal,
    broadcasts,
    startedTurns,
    activeFinished,
    queuedFinished,
    busyChanges,
    snapshotCount: () => snapshots,
    abortCount: () => aborts,
    persistCount: () => persists,
    serializedWork: () => operations,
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
      finishReason: "length",
      toolExecutions: [],
    });
    await h.scheduler.advanceAfterPoll();

    assert.deepEqual(h.activeFinished, [
      {
        stopReason: "completed",
        result: {
          kind: "completed",
          assistantText: "Answer A",
          finishReason: "length",
          toolExecutions: [],
        },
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

  it("cancels only the matching queued turn by clientTurnId without aborting the active turn", async () => {
    const h = createHarness();
    await h.scheduler.submitUserTurn({ text: "Turn A", clientTurnId: "turn-a" });
    await h.scheduler.submitUserTurn({ text: "Turn B", clientTurnId: "turn-b" });
    await h.scheduler.submitUserTurn({ text: "Turn C", clientTurnId: "turn-c" });

    const outcome = await h.scheduler.abort({ clientTurnId: "turn-b" });
    assert.deepEqual(outcome, {
      ok: true,
      outcome: "cancelled-queued",
      clientTurnId: "turn-b",
    });
    assert.equal(h.abortCount(), 0);
    assert.equal(h.scheduler.isTurnActive(), true);
    assert.equal(h.scheduler.activeClientTurnId(), "turn-a");
    assert.equal(h.scheduler.queuedCount(), 1);
    assert.deepEqual(h.activeFinished, []);
    assert.deepEqual(h.queuedFinished, [
      {
        stopReason: "cancelled",
        clientTurnId: "turn-b",
        queued: true,
      },
    ]);

    // Duplicate cancel of turn-b is a no-op with no second completion event.
    assert.deepEqual(await h.scheduler.abort({ clientTurnId: "turn-b" }), {
      ok: true,
      outcome: "no-op",
    });
    assert.equal(h.queuedFinished.length, 1);
    assert.equal(h.abortCount(), 0);

    // Completing Turn A drains Turn C; Turn B never starts.
    h.setRuntimeBusy(false);
    h.setCompletedTurnResult({ kind: "completed", assistantText: "Done A", toolExecutions: [] });
    await h.scheduler.advanceAfterPoll();

    assert.equal(h.scheduler.activeClientTurnId(), "turn-c");
    assert.deepEqual(h.startedTurns, [
      { text: "Turn A", clientTurnId: "turn-a" },
      { text: "Turn C", clientTurnId: "turn-c" },
    ]);
  });

  it("cancels turn B cleanly while B transitions queued -> starting before LLM streaming begins", async () => {
    const h = createHarness();
    await h.scheduler.submitUserTurn({ text: "Turn A", clientTurnId: "turn-a" });
    await h.scheduler.submitUserTurn({ text: "Turn B", clientTurnId: "turn-b" });
    await h.scheduler.submitUserTurn({ text: "Turn C", clientTurnId: "turn-c" });

    let releasePrepareEntered!: () => void;
    const prepareEntered = new Promise<void>((resolve) => {
      releasePrepareEntered = resolve;
    });
    let releasePrepare!: () => void;
    const prepareGate = new Promise<void>((resolve) => {
      releasePrepare = resolve;
    });

    h.setPrepareHook(async (turn) => {
      if (turn.clientTurnId === "turn-b") {
        releasePrepareEntered();
        await prepareGate;
      }
    });

    // Complete Turn A so drainQueue begins starting Turn B and pauses inside prepareUserTurnStart.
    h.setRuntimeBusy(false);
    h.setCompletedTurnResult({ kind: "completed", assistantText: "Done A", toolExecutions: [] });
    const advancePromise = h.scheduler.advanceAfterPoll();
    await prepareEntered;

    assert.equal(h.scheduler.isTurnActive(), true);
    assert.equal(h.scheduler.activeClientTurnId(), "turn-b");

    // Cancel Turn B right during queued -> starting transition.
    const cancelOutcome = await h.scheduler.abort({ clientTurnId: "turn-b" });
    assert.deepEqual(cancelOutcome, {
      ok: true,
      outcome: "aborted-active",
      clientTurnId: "turn-b",
    });
    assert.equal(h.abortCount(), 1);

    // Duplicate cancel while still unwinding start must be a no-op.
    assert.deepEqual(await h.scheduler.abort({ clientTurnId: "turn-b" }), {
      ok: true,
      outcome: "no-op",
    });

    releasePrepare();
    await advancePromise;
    await h.serializedWork();

    assert.deepEqual(h.startedTurns, [
      { text: "Turn A", clientTurnId: "turn-a" },
      { text: "Turn C", clientTurnId: "turn-c" },
    ]);
    assert.deepEqual(
      h.activeFinished.map((entry) => ({
        clientTurnId: entry.clientTurnId,
        stopReason: entry.stopReason,
      })),
      [
        { clientTurnId: "turn-a", stopReason: "completed" },
        { clientTurnId: "turn-b", stopReason: "cancelled" },
      ],
    );
    assert.deepEqual(h.queuedFinished, []);
  });

  it("cancels a pipelined submission waiting in host.serialize and treats late cancels as no-op", async () => {
    const h = createHarness();
    let releaseFirstPrepareEntered!: () => void;
    const firstPrepareEntered = new Promise<void>((resolve) => {
      releaseFirstPrepareEntered = resolve;
    });
    let releaseFirstPrepare!: () => void;
    const firstPrepareGate = new Promise<void>((resolve) => {
      releaseFirstPrepare = resolve;
    });

    h.setPrepareHook(async (turn) => {
      if (turn.clientTurnId === "turn-a") {
        releaseFirstPrepareEntered();
        await firstPrepareGate;
      }
    });

    // Turn A holds host.serialize while preparing.
    const submitA = h.scheduler.submitUserTurn({ text: "Turn A", clientTurnId: "turn-a" });
    await firstPrepareEntered;

    // Turn B is submitted while host.serialize is held, then cancelled immediately before submitUserTurnNow runs.
    const submitB = h.scheduler.submitUserTurn({ text: "Turn B", clientTurnId: "turn-b" });
    const cancelB = h.scheduler.abort({ clientTurnId: "turn-b" });

    releaseFirstPrepare();
    assert.deepEqual(await submitA, { accepted: true });
    assert.deepEqual(await submitB, { queued: true, position: 1 });
    assert.deepEqual(await cancelB, {
      ok: true,
      outcome: "cancelled-queued",
      clientTurnId: "turn-b",
    });

    // Complete Turn A, then send a late cancel for Turn A while Turn C is running.
    h.setRuntimeBusy(false);
    h.setCompletedTurnResult({ kind: "completed", assistantText: "Done A", toolExecutions: [] });
    await h.scheduler.advanceAfterPoll();

    await h.scheduler.submitUserTurn({ text: "Turn C", clientTurnId: "turn-c" });
    assert.deepEqual(await h.scheduler.abort({ clientTurnId: "turn-a" }), {
      ok: true,
      outcome: "no-op",
    });
    assert.equal(h.scheduler.isTurnActive(), true);
    assert.equal(h.scheduler.activeClientTurnId(), "turn-c");
    assert.equal(h.abortCount(), 0);
  });

  it("preserves whole-session abort semantics and emits no turnFinished when already idle", async () => {
    const h = createHarness();

    assert.deepEqual(await h.scheduler.abort(), { ok: true, outcome: "no-op" });
    assert.equal(h.activeFinished.length, 0);

    await h.scheduler.submitUserTurn({ text: "Turn A", clientTurnId: "turn-a" });
    await h.scheduler.submitUserTurn({ text: "Turn B", clientTurnId: "turn-b" });

    assert.deepEqual(await h.scheduler.abort(), {
      ok: true,
      outcome: "aborted-active",
      clientTurnId: "turn-a",
    });
    await h.serializedWork();

    assert.deepEqual(
      h.activeFinished.map((entry) => ({
        clientTurnId: entry.clientTurnId,
        stopReason: entry.stopReason,
      })),
      [{ clientTurnId: "turn-a", stopReason: "cancelled" }],
    );
    assert.equal(h.scheduler.activeClientTurnId(), "turn-b");
  });

  it("short-circuits a pipelined cancel on an idle session before running the submit action or starting a turn", async () => {
    const h = createHarness();
    let releaseBlockerEntered!: () => void;
    const blockerEntered = new Promise<void>((resolve) => {
      releaseBlockerEntered = resolve;
    });
    let releaseBlocker!: () => void;
    const blockerGate = new Promise<void>((resolve) => {
      releaseBlocker = resolve;
    });

    // Simulate another serialized op (e.g. tickSession) holding host.serialize on an idle session.
    const blocker = h.scheduler["host"].serialize(async () => {
      releaseBlockerEntered();
      await blockerGate;
    });
    await blockerEntered;

    const submitIdle = h.scheduler.submitUserTurn({
      text: "Should not run",
      clientTurnId: "turn-idle",
    });
    const cancelIdle = h.scheduler.abort({ clientTurnId: "turn-idle" });
    // Duplicate cancel of the same pre-cancelled submit is an immediate no-op.
    assert.deepEqual(await h.scheduler.abort({ clientTurnId: "turn-idle" }), {
      ok: true,
      outcome: "no-op",
    });

    releaseBlocker();
    await blocker;
    assert.deepEqual(await submitIdle, { accepted: true });
    assert.deepEqual(await cancelIdle, {
      ok: true,
      outcome: "cancelled-queued",
      clientTurnId: "turn-idle",
    });

    assert.deepEqual(h.startedTurns, []);
    assert.deepEqual(h.queuedFinished, [{ stopReason: "cancelled", clientTurnId: "turn-idle" }]);
  });

  it("cleans up pendingSerializedSubmits when host.serialize rejects before callback entry or on dispose", async () => {
    const h = createHarness();
    const originalSerialize = h.scheduler["host"].serialize;
    let rejectSerialize = true;
    h.scheduler["host"].serialize = <T>(action: () => Promise<T>): Promise<T> => {
      if (rejectSerialize) {
        return Promise.reject(new Error("Session is closing."));
      }
      return originalSerialize(action);
    };

    await assert.rejects(
      () => h.scheduler.submitUserTurn({ text: "Closing turn", clientTurnId: "turn-closing" }),
      /Session is closing/,
    );

    // No leaked pending entry: abort returns an immediate no-op without calling host.serialize.
    assert.deepEqual(await h.scheduler.abort({ clientTurnId: "turn-closing" }), {
      ok: true,
      outcome: "no-op",
    });

    // dispose() also clears any remaining pending entries.
    rejectSerialize = false;
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const hold = originalSerialize(() => gate);
    const pendingSubmit = h.scheduler.submitUserTurn({ text: "Queued", clientTurnId: "turn-disp" });
    h.scheduler.dispose();
    assert.deepEqual(await h.scheduler.abort({ clientTurnId: "turn-disp" }), {
      ok: true,
      outcome: "no-op",
    });
    releaseGate();
    await hold;
    await pendingSubmit;
  });

  it("preserves FIFO order when a waiting submitUserTurn runs after an unserialized abort clears turnActive", async () => {
    const h = createHarness();
    let releasePrepareEntered!: () => void;
    const prepareEntered = new Promise<void>((resolve) => {
      releasePrepareEntered = resolve;
    });
    let releasePrepare!: () => void;
    const prepareGate = new Promise<void>((resolve) => {
      releasePrepare = resolve;
    });

    h.setPrepareHook(async (turn) => {
      if (turn.clientTurnId === "turn-a") {
        releasePrepareEntered();
        await prepareGate;
      }
    });

    // Turn A is starting and holds host.serialize; Turn B is already queued ahead of Turn C.
    const submitA = h.scheduler.submitUserTurn({ text: "Turn A", clientTurnId: "turn-a" });
    await prepareEntered;
    h.scheduler["queue"].push({
      turn: {
        text: "Turn B",
        clientTurnId: "turn-b",
        explicitImages: [],
        explicitWorkspaceFiles: [],
        activeSkills: [],
      },
    });

    // Turn C queues behind Turn A on host.serialize BEFORE abort(A) schedules persist+drainQueue.
    const submitC = h.scheduler.submitUserTurn({ text: "Turn C", clientTurnId: "turn-c" });
    assert.deepEqual(await h.scheduler.abort({ clientTurnId: "turn-a" }), {
      ok: true,
      outcome: "aborted-active",
      clientTurnId: "turn-a",
    });

    releasePrepare();
    await submitA;
    assert.deepEqual(await submitC, { queued: true, position: 2 });

    assert.equal(h.scheduler.activeClientTurnId(), "turn-b");
    assert.equal(h.scheduler.queuedCount(), 1);
    assert.deepEqual(h.startedTurns, [{ text: "Turn B", clientTurnId: "turn-b" }]);
  });

  it("runs refreshTurnConfig before prepareUserTurnStart so mid-refresh cancel avoids turn-start side effects", async () => {
    const h = createHarness();
    let releaseRefreshEntered!: () => void;
    const refreshEntered = new Promise<void>((resolve) => {
      releaseRefreshEntered = resolve;
    });
    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });

    let prepareCount = 0;
    h.setRefreshConfigHook(async () => {
      releaseRefreshEntered();
      await refreshGate;
    });
    h.setPrepareHook(async () => {
      prepareCount += 1;
    });

    const submitPromise = h.scheduler.submitUserTurn({
      text: "Cancelled during refresh",
      clientTurnId: "turn-refresh",
    });
    await refreshEntered;

    assert.deepEqual(await h.scheduler.abort({ clientTurnId: "turn-refresh" }), {
      ok: true,
      outcome: "aborted-active",
      clientTurnId: "turn-refresh",
    });

    releaseRefresh();
    await submitPromise;
    assert.equal(prepareCount, 0);
    assert.deepEqual(h.startedTurns, []);
  });
});

it("delivers messages in order at a model boundary and wakes an idle recipient", async () => {
  const { scheduler, startedTurns, abortCount, journal, broadcasts } = createHarness();
  await scheduler.submitUserTurn({ text: "Start" });
  await Promise.all([
    scheduler.receiveThreadMessage("First", "a"),
    scheduler.receiveThreadMessage("Second", "b"),
  ]);
  assert.equal(abortCount(), 0);
  assert.deepEqual(
    scheduler.takeThreadMessages().map((m) => m.text),
    ["First", "Second"],
  );
  assert.equal(scheduler.queuedCount(), 0);
  const idle = createHarness();
  await idle.scheduler.receiveThreadMessage("Wake", "c");
  await idle.scheduler.advanceAfterPoll();
  assert.deepEqual(idle.startedTurns, [{ text: "Wake" }]);
  assert.deepEqual(startedTurns, [{ text: "Start" }]);
  const rows = [
    { text: "Start", inTurn: undefined },
    { text: "First", inTurn: true },
    { text: "Second", inTurn: true },
    { text: "Wake", inTurn: undefined },
  ];
  assert.deepEqual([...broadcasts, ...idle.broadcasts], rows);
  assert.deepEqual(
    [...journal, ...idle.journal].flatMap((entry) =>
      entry.kind === "user" ? [{ text: entry.text, inTurn: entry.inTurn }] : [],
    ),
    rows,
  );
});
