import assert from "node:assert/strict";
import { onTestFinished, test, vi } from "vitest";

import {
  canDrainQueuedUserTurn,
  canEnqueueUserTurn,
  isSessionBundleQueueBlocked,
  moveQueuedUserTurnUp,
  type QueuedUserTurn,
} from "./message-queue.js";
import { createEmptySessionBundle, type SessionBundle } from "./session-bundle.js";
import { DesktopRuntimeEventOrchestrator } from "./runtime-event-orchestrator.js";
import {
  abortConversationCommand,
  continueAssistantCompletionCommand,
  sendQueuedUserTurnNowCommand,
  type SessionTurnOrchestratorContext,
} from "./session-turn-orchestrator.js";
import { cloneQueuedUserTurns } from "./sessions.js";

function createBundle(overrides: Record<string, unknown> = {}): SessionBundle {
  const bundle = createEmptySessionBundle("/tmp/workspace");
  return {
    ...bundle,
    activeSession: { sessionId: bundle.id, displayName: "Test", kind: "stored" },
    queuedUserTurns: [],
    ...overrides,
  } as SessionBundle;
}

function queuedItem(id: string, messageId: number, content: string): QueuedUserTurn {
  return {
    queueId: id,
    messageId,
    text: content,
    displayText: content,
    enqueuedAtUnixMs: Date.now(),
  };
}

test("canEnqueueUserTurn requires busy non-blocked session", () => {
  const idleBundle = createBundle({
    runtime: {
      isBusy: () => false,
      currentPendingApproval: () => undefined,
      currentPendingQuestions: () => undefined,
    },
  });
  assert.equal(canEnqueueUserTurn(idleBundle), false);

  const busyBundle = createBundle({
    runtime: {
      isBusy: () => true,
      currentPendingApproval: () => undefined,
      currentPendingQuestions: () => undefined,
    },
  });
  assert.equal(canEnqueueUserTurn(busyBundle), true);

  const blockedBundle = createBundle({
    runtime: {
      isBusy: () => true,
      currentPendingApproval: () => ({ toolName: "bash" }),
      currentPendingQuestions: () => undefined,
    },
  });
  assert.equal(isSessionBundleQueueBlocked(blockedBundle), true);
  assert.equal(canEnqueueUserTurn(blockedBundle), false);
});

test("canDrainQueuedUserTurn requires idle queue with items", () => {
  const bundle = createBundle({
    queuedUserTurns: [queuedItem("a", 1, "one")],
    runtime: {
      isBusy: () => false,
      currentPendingApproval: () => undefined,
      currentPendingQuestions: () => undefined,
    },
  });
  assert.equal(canDrainQueuedUserTurn(bundle), true);

  bundle.runtime = {
    isBusy: () => true,
    currentPendingApproval: () => undefined,
    currentPendingQuestions: () => undefined,
  } as any;
  assert.equal(canDrainQueuedUserTurn(bundle), false);
});

test("moveQueuedUserTurnUp swaps with previous item", () => {
  const bundle = createBundle({
    queuedUserTurns: [queuedItem("a", 1, "one"), queuedItem("b", 2, "two")],
  });
  assert.equal(moveQueuedUserTurnUp(bundle, "b"), true);
  assert.deepEqual(
    bundle.queuedUserTurns.map((item) => item.queueId),
    ["b", "a"],
  );
  assert.equal(moveQueuedUserTurnUp(bundle, "b"), false);
});

test("cloneQueuedUserTurns deep-copies queue payload", () => {
  const source: QueuedUserTurn[] = [
    {
      ...queuedItem("a", 1, "one"),
      explicitWorkspaceFiles: [{ kind: "image", path: "/tmp/a.png", attachedAtUnixMs: 1 }],
    },
  ];
  const cloned = cloneQueuedUserTurns(source);
  assert.notEqual(cloned, source);
  assert.notEqual(cloned[0].explicitWorkspaceFiles, source[0].explicitWorkspaceFiles);
  cloned[0].explicitWorkspaceFiles![0].path = "/tmp/b.png";
  assert.equal(source[0].explicitWorkspaceFiles![0].path, "/tmp/a.png");
});

function streamingTurn() {
  let busy = true;
  const runtime = {
    pendingAssistantText: () => "Partial",
    thinkingText: () => "",
    compactionText: () => "",
    isBusy: () => busy,
    currentPendingApproval: () => undefined,
    currentPendingQuestions: () => undefined,
    abort: () => {
      busy = false;
    },
    continueAssistantCompletionStreaming: async () => {
      busy = true;
    },
    startUserTurnStreaming: async () => {
      busy = true;
    },
    poll: async () => {},
    drainEvents: () => [],
    takeCompletedTurnResult: () => undefined,
  };
  const bundle = createBundle({ runtime });
  const timeline = bundle.messageTimeline;
  timeline.beginUserTurn("Start");
  timeline.beginAssistantSegment();
  const partial = timeline.appendAssistantTextChunk("Partial");
  bundle.messages = timeline.toMessages();
  const runtimeEvents = new DesktopRuntimeEventOrchestrator({
    runtime: () => bundle.runtime,
    messageTimeline: () => timeline,
    clearCurrentTurnSkills: () => {},
    setLastRuntimeError: () => {},
    refreshArchiveFromRuntime: () => {},
    dispatchExtensionEvent: () => {},
  });
  const ctx = {
    activeBundle: () => bundle,
    bundleNeedsRuntimeProjection: () => false,
    runSerialized: (run: () => Promise<unknown>) => run(),
    ensureInitialized: async () => {},
    requireRuntime: () => runtime,
    requireState: () => ({}),
    orchestrationFor: () => ({ runtimeEvents }),
    markInterruptedToolsInCurrentTurn: () => {
      bundle.messages = timeline.toMessages();
    },
    markAssistantMessageContinuable: () => timeline.markRowContinuable(partial.id),
    latestContinuableAssistantMessage: () => timeline.latestContinuableAssistantMessage(),
    clearAssistantContinuationMarkers: () => timeline.clearContinuationMarkers(),
    persistCurrentSessionIfNeeded: async () => {},
    flushDeferredRuntimeRefreshIfIdle: async () => {},
    refreshTodoSnapshotForBundle: async () => {},
    refreshArchiveFromRuntime: () => {},
    resetStreamingPlacementState: () => {},
    dispatchUserMessageExtensionEvent: async () => {},
    buildSnapshot: () => ({}),
  } as unknown as SessionTurnOrchestratorContext;
  return { bundle, ctx, timeline, partial, runtimeEvents };
}

test("Stop ends immediately and Continue reopens the response before the next stream event", async () => {
  const { ctx, timeline, partial, runtimeEvents } = streamingTurn();
  await abortConversationCommand(ctx);
  assert.equal(timeline.toMessages().at(-1)?.turnOutcome, "stopped");
  await continueAssistantCompletionCommand(ctx, partial.id);
  assert.equal(timeline.toMessages().at(-1)?.turnOutcome, undefined);
  assert.equal(timeline.toMessages().at(-1)?.turnCompletedAt, undefined);
  timeline.beginAssistantSegment("continuation");
  runtimeEvents.applyCompletedTurnResult({
    kind: "completed",
    assistantText: "Done",
    state: {},
    toolExecutions: [],
    compactions: [],
    requestTrace: [],
  });
  assert.deepEqual(
    timeline.toMessages().map((row) => row.turnOutcome),
    [undefined, "completed", "completed"],
  );
});

test("Send Now interrupts the previous reply and timestamps the queued message only at submission", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  onTestFinished(() => clock.mockRestore());
  const { bundle, ctx, timeline } = streamingTurn();
  bundle.queuedUserTurns.push(queuedItem("next", 10, "Next"));
  clock.mockReturnValue(2000);
  await sendQueuedUserTurnNowCommand(ctx, "next");
  assert.deepEqual(
    timeline.toMessages().map((row) => [row.content, row.startedAtMs, row.turnOutcome]),
    [
      ["Start", 1000, undefined],
      ["Partial", 1000, "interrupted"],
      ["Next", 2000, undefined],
    ],
  );
  assert.equal(timeline.persistableTurnCount(), 2);
});
