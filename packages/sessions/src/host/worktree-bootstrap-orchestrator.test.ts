import assert from "node:assert/strict";
import { test, vi } from "vitest";

import type { RuntimeEvent } from "@spiritagent/agent-core";
import type { DesktopToolRequest } from "@spiritagent/api/commands";
import type { SessionBundle } from "./session-bundle.js";
import { createEmptySessionBundle, isSessionBundleBusy } from "./session-bundle.js";
import type { SessionTurnOrchestratorContext } from "./session-turn-orchestrator.js";
import {
  advancePendingWorktreeBootstrapCommand,
  type WorktreeBootstrapHostContext,
} from "./worktree-bootstrap-orchestrator.js";

function createTestContext(
  bundle: SessionBundle,
  events: RuntimeEvent<DesktopToolRequest>[] = [],
): {
  ctx: SessionTurnOrchestratorContext;
  persistedCount: () => number;
  liveUpdates: () => number;
} {
  let persisted = 0;
  let updates = 0;
  const runtime = {
    async startUserTurnStreaming() {},
    async poll() {},
    drainEvents: () => events,
    isBusy: () => false,
  };
  bundle.runtime = runtime as unknown as SessionBundle["runtime"];

  const ctx = {
    requireRuntime: () => assert.fail("The foreground runtime belongs to another session"),
    ensureToolExecutor: async () => undefined,
    refreshArchiveFromRuntime: (target: SessionBundle) => assert.equal(target, bundle),
    rebuildMessageTimelineFromMessages: () => {},
    orchestrationFor: () => ({
      runtimeEvents: {
        applyRuntimeHostEvents: () => {},
        finalizeInterruptedDeferredThinking: () => {},
        consumeCompletedTurnResult: () => false,
        syncPendingToolStates: () => {},
        syncAssistantPrefixFromHistoryBeforeToolRow: () => {},
        clearTurnErrorRetryState: () => {},
      },
    }),
    flushDeferredRuntimeRefreshIfIdle: async () => {},
    refreshTodoSnapshotForBundle: async () => {},
    persistCurrentSessionIfNeeded: async (target: SessionBundle) => {
      assert.equal(target, bundle);
      persisted += 1;
    },
    emitLiveSnapshotUpdate: () => {
      updates += 1;
    },
  } as unknown as SessionTurnOrchestratorContext;

  return {
    ctx,
    persistedCount: () => persisted,
    liveUpdates: () => updates,
  };
}

test("sessions host modules load cleanly from leaf to orchestrator with shared exports", async () => {
  vi.resetModules();
  const sessionBundle = await import("./session-bundle.js");
  const sessions = await import("./sessions.js");
  const continuation = await import("./conversation-continuation.js");
  const worktreeOrchestrator = await import("./worktree-bootstrap-orchestrator.js");
  const turnOrchestrator = await import("./session-turn-orchestrator.js");

  assert.equal(sessions.nextMessageIdFromMessages, sessionBundle.nextMessageIdFromMessages);
  assert.equal(typeof continuation.syncRuntimeHistoryFromBundleArchive, "function");
  assert.equal(typeof worktreeOrchestrator.advancePendingWorktreeBootstrapCommand, "function");
  assert.equal(typeof turnOrchestrator.tickSessionCommand, "function");
});

test("advancePendingWorktreeBootstrapCommand delegates drained events and queue draining via callbacks", async () => {
  const bundle = createEmptySessionBundle("/workspace/demo", { id: "session-wt-1" });
  bundle.messageTimeline.beginUserTurn("create worktree", { messageId: 1 });
  bundle.messages = bundle.messageTimeline.toMessages();
  bundle.pendingWorktreeBootstrap = {
    toolCallId: "worktree-bootstrap:session-wt-1",
    userPrompt: "create worktree",
    displayText: "create worktree",
    userMessageId: 1,
    timelineTurnsBeforeTurn: 0,
    phase: "running",
  };
  assert.equal(isSessionBundleBusy(bundle), true);

  const drainedSample: RuntimeEvent<DesktopToolRequest>[] = [];
  const { ctx, persistedCount, liveUpdates } = createTestContext(bundle, drainedSample);
  const errors: string[] = [];
  let executedPrompt: string | undefined;
  const host: WorktreeBootstrapHostContext = {
    validateWorktreeBootstrapPreconditions: async () => {},
    executeWorktreeBootstrap: async (target, prompt) => {
      assert.equal(target, bundle);
      executedPrompt = prompt;
    },
    setLastRuntimeError: (_bundle, error) => {
      errors.push(error);
    },
  };

  let appliedEvents: RuntimeEvent<DesktopToolRequest>[] | undefined;
  let drainedBundle: SessionBundle | undefined;

  await advancePendingWorktreeBootstrapCommand(ctx, host, bundle, {
    applyDrainedRuntimeHostEvents: (_targetBundle, drained) => {
      appliedEvents = drained;
      return false;
    },
    drainQueuedUserTurnIfIdle: async (targetBundle) => {
      drainedBundle = targetBundle;
    },
  });

  assert.equal(executedPrompt, "create worktree");
  assert.equal(appliedEvents, drainedSample);
  assert.equal(drainedBundle, bundle);
  assert.equal(bundle.pendingWorktreeBootstrap, undefined);
  assert.equal(isSessionBundleBusy(bundle), false);
  assert.deepEqual(errors, [""]);
  assert.equal(persistedCount(), 1);
  assert.equal(liveUpdates(), 2);
});

test("advancePendingWorktreeBootstrapCommand records failure and clears pending bootstrap", async () => {
  const bundle = createEmptySessionBundle("/workspace/demo", { id: "session-wt-fail" });
  bundle.messageTimeline.beginUserTurn("create worktree", { messageId: 1 });
  bundle.messages = bundle.messageTimeline.toMessages();
  bundle.pendingWorktreeBootstrap = {
    toolCallId: "worktree-bootstrap:session-wt-fail",
    userPrompt: "create worktree",
    displayText: "create worktree",
    userMessageId: 1,
    timelineTurnsBeforeTurn: 0,
    phase: "running",
  };

  const { ctx, persistedCount } = createTestContext(bundle);
  const errors: string[] = [];
  const host: WorktreeBootstrapHostContext = {
    validateWorktreeBootstrapPreconditions: async () => {},
    executeWorktreeBootstrap: async () => {
      throw new Error("git worktree add failed");
    },
    setLastRuntimeError: (_bundle, error) => {
      errors.push(error);
    },
  };

  let drainedCalled = false;
  await advancePendingWorktreeBootstrapCommand(ctx, host, bundle, {
    applyDrainedRuntimeHostEvents: () => false,
    drainQueuedUserTurnIfIdle: async () => {
      drainedCalled = true;
    },
  });

  assert.equal(drainedCalled, false);
  assert.equal(bundle.pendingWorktreeBootstrap, undefined);
  assert.equal(isSessionBundleBusy(bundle), false);
  assert.deepEqual(errors, ["git worktree add failed"]);
  assert.equal(bundle.messages.at(-1)?.turnOutcome, "failed");
  assert.equal(persistedCount(), 1);
});
