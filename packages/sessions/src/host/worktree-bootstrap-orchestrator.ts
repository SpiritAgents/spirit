import path from "node:path";

/**
 * Non-blocking bootstrap for the main session's first Worktree message: enters the timeline first, then completes git/LLM naming in poll ticks and gates the LLM turn.
 */
import type { PendingWorkspaceFile, RuntimeEvent } from "@spiritagent/agent-core";
import { cloneActiveSkills } from "./runtime.js";

import i18n from "@spiritagent/i18n/host";
import type { DesktopToolRequest } from "@spiritagent/api/commands";
import type { ConversationMessageSnapshot, DesktopSnapshot } from "@spiritagent/api/types";
import { spreadChipNavigateMeta } from "@spiritagent/api/lib/composer-chip-navigate-meta";
import { normalizeTimelineSnapshotForPersistence } from "./chat-schema.js";
import { markSessionStarted, type SessionBundle } from "./session-bundle.js";
import {
  buildWorktreeBootstrapToolSnapshot,
  isWorktreeBootstrapInFlight,
  type PendingWorktreeBootstrap,
  worktreeBootstrapToolCallId,
} from "./worktree-bootstrap-card.js";
import type {
  SessionTurnOrchestratorContext,
  SubmitUserTurnAfterInitializedOptions,
} from "./session-turn-orchestrator.js";

export interface WorktreeBootstrapHostContext {
  validateWorktreeBootstrapPreconditions(bundle: SessionBundle): Promise<void>;
  executeWorktreeBootstrap(bundle: SessionBundle, userPrompt: string): Promise<void>;
  setLastRuntimeError(bundle: SessionBundle, error: string): void;
}

export interface WorktreeBootstrapTurnCallbacks {
  applyDrainedRuntimeHostEvents(
    bundle: SessionBundle,
    drained: RuntimeEvent<DesktopToolRequest>[],
  ): boolean;
  drainQueuedUserTurnIfIdle(bundle: SessionBundle): Promise<void>;
}

function defaultDisplayTextForUserTurn(text: string): string {
  return text.trim();
}

function pendingWorkspaceFilesToAttachmentSnapshots(
  files: readonly PendingWorkspaceFile[],
): ConversationMessageSnapshot["localFileAttachments"] {
  return files.map((file) => ({
    path: file.path,
    name: path.basename(file.path),
    isImage: file.kind === "image",
  }));
}

function syncMessagesFromTimeline(bundle: SessionBundle): void {
  bundle.messages = bundle.messageTimeline.toMessages();
}

function upsertWorktreeBootstrapCard(
  bundle: SessionBundle,
  toolCallId: string,
  phase: PendingWorktreeBootstrap["phase"],
): void {
  const snapshot = buildWorktreeBootstrapToolSnapshot(phase);
  snapshot.toolCallId = toolCallId;
  bundle.messageTimeline.upsertToolMessage(toolCallId, snapshot);
  syncMessagesFromTimeline(bundle);
}

export async function startWorktreeBootstrapTurnCommand(
  ctx: SessionTurnOrchestratorContext,
  host: WorktreeBootstrapHostContext,
  text: string,
  options: SubmitUserTurnAfterInitializedOptions = {},
): Promise<DesktopSnapshot> {
  const bundle = options.bundle ?? ctx.activeBundle();
  await host.validateWorktreeBootstrapPreconditions(bundle);
  const trimmed = text.trim();
  const explicitWorkspaceFiles = options.explicitWorkspaceFiles ?? [];
  const displayText = (options.displayText ?? defaultDisplayTextForUserTurn(text)).trim();
  if (!trimmed && explicitWorkspaceFiles.length === 0) {
    throw new Error(i18n.t("error.messageRequired"));
  }

  const turnSkills = cloneActiveSkills(options.turnSkills ?? []);
  bundle.currentTurnSkills = turnSkills;
  if (!bundle.runtime) {
    await ctx.refreshRuntimeForBundle(bundle);
    ctx.syncActiveRuntimePointer();
  }
  if (!bundle.runtime) {
    throw new Error(i18n.t("error.runtimeNotReady"));
  }

  ctx.requireState();
  if (bundle.activeSession?.readOnly) {
    throw new Error(i18n.t("error.readonlySessionSend"));
  }
  bundle.rewindWarnings = [];
  ctx.clearAssistantContinuationMarkers(bundle);
  markSessionStarted(bundle);
  const timelineTurnsBeforeTurn = normalizeTimelineSnapshotForPersistence(
    bundle.messageTimeline.snapshot(),
  ).length;
  const localFileAttachments =
    explicitWorkspaceFiles.length > 0
      ? pendingWorkspaceFilesToAttachmentSnapshots(explicitWorkspaceFiles)
      : undefined;
  const userMessage: ConversationMessageSnapshot = {
    id: options.preallocatedMessageId ?? ctx.allocateMessageId(bundle),
    role: "user",
    content: displayText,
    pending: false,
    ...(localFileAttachments ? { localFileAttachments } : {}),
    ...spreadChipNavigateMeta(options.chipNavigateMeta),
  };
  bundle.messages.push(userMessage);
  bundle.messageTimeline.beginUserTurn(userMessage.content, {
    messageId: userMessage.id,
    ...(localFileAttachments ? { localFileAttachments } : {}),
    ...spreadChipNavigateMeta(options.chipNavigateMeta),
  });
  ctx.resetStreamingPlacementState(false, bundle);

  const toolCallId = worktreeBootstrapToolCallId(bundle.id);
  upsertWorktreeBootstrapCard(bundle, toolCallId, "running");

  bundle.pendingWorktreeBootstrap = {
    toolCallId,
    userPrompt: trimmed,
    displayText,
    explicitWorkspaceFiles:
      explicitWorkspaceFiles.length > 0 ? [...explicitWorkspaceFiles] : undefined,
    userMessageId: userMessage.id,
    timelineTurnsBeforeTurn,
    phase: "running",
  };

  await ctx.dispatchUserMessageExtensionEvent(trimmed, displayText, userMessage.id);
  ctx.emitLiveSnapshotUpdate();
  return ctx.buildSnapshot();
}

async function startStreamingAfterWorktreeBootstrap(
  ctx: SessionTurnOrchestratorContext,
  bundle: SessionBundle,
  pending: PendingWorktreeBootstrap,
  callbacks: WorktreeBootstrapTurnCallbacks,
): Promise<void> {
  // Creating the worktree can replace the owning runtime while another pane stays active.
  const runtime = bundle.runtime;
  if (!runtime) {
    throw new Error(i18n.t("error.runtimeNotReady"));
  }
  await ctx.ensureToolExecutor(bundle);
  try {
    await runtime.startUserTurnStreaming(
      pending.userPrompt,
      [],
      pending.explicitWorkspaceFiles ?? [],
      cloneActiveSkills(bundle.currentTurnSkills),
      {
        messageId: pending.userMessageId,
        messageIndex: bundle.messageTimeline
          .toMessages()
          .findIndex((message) => message.id === pending.userMessageId),
        timelineTurns: pending.timelineTurnsBeforeTurn,
      },
    );
    bundle.rewindableMessageIds.add(pending.userMessageId);
    ctx.refreshArchiveFromRuntime(bundle);
    await runtime.poll();
    callbacks.applyDrainedRuntimeHostEvents(bundle, runtime.drainEvents());
  } catch (error) {
    bundle.currentTurnSkills = [];
    bundle.messages.pop();
    ctx.rebuildMessageTimelineFromMessages(bundle);
    throw error;
  }

  const orchestration = ctx.orchestrationFor(bundle);
  orchestration.runtimeEvents.consumeCompletedTurnResult();
  orchestration.runtimeEvents.syncPendingToolStates();
  orchestration.runtimeEvents.syncAssistantPrefixFromHistoryBeforeToolRow();
  await ctx.flushDeferredRuntimeRefreshIfIdle(bundle);
  await ctx.refreshTodoSnapshotForBundle(bundle);
}

export async function advancePendingWorktreeBootstrapCommand(
  ctx: SessionTurnOrchestratorContext,
  host: WorktreeBootstrapHostContext,
  bundle: SessionBundle,
  callbacks: WorktreeBootstrapTurnCallbacks,
): Promise<void> {
  const pending = bundle.pendingWorktreeBootstrap;
  if (!pending || !isWorktreeBootstrapInFlight(pending)) {
    return;
  }

  try {
    await host.executeWorktreeBootstrap(bundle, pending.userPrompt);
    upsertWorktreeBootstrapCard(bundle, pending.toolCallId, "succeeded");
    host.setLastRuntimeError(bundle, "");
    ctx.emitLiveSnapshotUpdate();
    await startStreamingAfterWorktreeBootstrap(ctx, bundle, pending, callbacks);
    bundle.pendingWorktreeBootstrap = undefined;
    await ctx.persistCurrentSessionIfNeeded(bundle);
    ctx.emitLiveSnapshotUpdate();
    await callbacks.drainQueuedUserTurnIfIdle(bundle);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    upsertWorktreeBootstrapCard(bundle, pending.toolCallId, "failed");
    pending.phase = "failed";
    pending.error = message;
    host.setLastRuntimeError(bundle, message);
    bundle.pendingWorktreeBootstrap = undefined;
    bundle.currentTurnSkills = [];
    bundle.messageTimeline.markActiveTurnCompleted();
    bundle.messages = bundle.messageTimeline.toMessages();
    await ctx.persistCurrentSessionIfNeeded(bundle);
    ctx.emitLiveSnapshotUpdate();
  }
}

export function shouldAdvanceWorktreeBootstrap(bundle: SessionBundle): boolean {
  return isWorktreeBootstrapInFlight(bundle.pendingWorktreeBootstrap);
}

/** Terminates in-flight bootstraps on session switch/reset; the card is marked failed and the pending state is not persisted. */
export function cancelPendingWorktreeBootstrapOnBundle(bundle: SessionBundle): void {
  const pending = bundle.pendingWorktreeBootstrap;
  if (!pending || !isWorktreeBootstrapInFlight(pending)) {
    return;
  }
  upsertWorktreeBootstrapCard(bundle, pending.toolCallId, "failed");
  bundle.pendingWorktreeBootstrap = undefined;
  bundle.currentTurnSkills = [];
}

export function abortPendingWorktreeBootstrap(
  ctx: SessionTurnOrchestratorContext,
  host: WorktreeBootstrapHostContext,
  bundle: SessionBundle,
): boolean {
  if (!isWorktreeBootstrapInFlight(bundle.pendingWorktreeBootstrap)) {
    return false;
  }
  cancelPendingWorktreeBootstrapOnBundle(bundle);
  bundle.messageTimeline.markActiveTurnCompleted();
  bundle.messages = bundle.messageTimeline.toMessages();
  host.setLastRuntimeError(bundle, "");
  void ctx.persistCurrentSessionIfNeeded(bundle);
  ctx.emitLiveSnapshotUpdate();
  return true;
}
