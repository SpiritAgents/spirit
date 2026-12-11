import path from "node:path";

/**
 * Non-blocking bootstrap for the main session's first Worktree message: enters the timeline first, then completes git/LLM naming in poll ticks and gates the LLM turn.
 */
import type { PendingWorkspaceFile } from "@spiritagent/agent-core";
import { cloneActiveSkills } from "./runtime.js";

import i18n from "@spiritagent/i18n/host";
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
import {
  applyDrainedRuntimeHostEvents,
  drainQueuedUserTurnIfIdle,
} from "./session-turn-orchestrator.js";

export interface WorktreeBootstrapHostContext {
  validateWorktreeBootstrapPreconditions(): void;
  executeWorktreeBootstrap(userPrompt: string): Promise<void>;
  setLastRuntimeError(error: string): void;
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
  host.validateWorktreeBootstrapPreconditions();

  const bundle = ctx.activeBundle();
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

  ctx.requireState();
  if (bundle.activeSession?.readOnly) {
    throw new Error(i18n.t("error.readonlySessionSend"));
  }
  bundle.rewindWarnings = [];
  ctx.clearAssistantContinuationMarkers();
  markSessionStarted(bundle);
  const timelineTurnsBeforeTurn = normalizeTimelineSnapshotForPersistence(
    bundle.messageTimeline.snapshot(),
  ).length;
  const localFileAttachments =
    explicitWorkspaceFiles.length > 0
      ? pendingWorkspaceFilesToAttachmentSnapshots(explicitWorkspaceFiles)
      : undefined;
  const userMessage: ConversationMessageSnapshot = {
    id: options.preallocatedMessageId ?? ctx.allocateMessageId(),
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
  ctx.resetStreamingPlacementState(false);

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
): Promise<void> {
  const runtime = ctx.requireRuntime();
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
    ctx.refreshArchiveFromRuntime();
    await runtime.poll();
    applyDrainedRuntimeHostEvents(ctx, bundle, runtime.drainEvents());
  } catch (error) {
    bundle.currentTurnSkills = [];
    bundle.messages.pop();
    ctx.rebuildMessageTimelineFromMessages();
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
): Promise<void> {
  const pending = bundle.pendingWorktreeBootstrap;
  if (!isWorktreeBootstrapInFlight(pending)) {
    return;
  }

  try {
    await host.executeWorktreeBootstrap(pending!.userPrompt);
    upsertWorktreeBootstrapCard(bundle, pending!.toolCallId, "succeeded");
    host.setLastRuntimeError("");
    ctx.emitLiveSnapshotUpdate();
    await startStreamingAfterWorktreeBootstrap(ctx, bundle, pending!);
    bundle.pendingWorktreeBootstrap = undefined;
    await ctx.persistCurrentSessionIfNeeded();
    ctx.emitLiveSnapshotUpdate();
    await drainQueuedUserTurnIfIdle(ctx, bundle);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    upsertWorktreeBootstrapCard(bundle, pending!.toolCallId, "failed");
    pending!.phase = "failed";
    pending!.error = message;
    host.setLastRuntimeError(message);
    bundle.pendingWorktreeBootstrap = undefined;
    bundle.currentTurnSkills = [];
    bundle.messageTimeline.markActiveTurnCompleted();
    bundle.messages = bundle.messageTimeline.toMessages();
    await ctx.persistCurrentSessionIfNeeded();
    ctx.emitLiveSnapshotUpdate();
  }
}

export function shouldAdvanceWorktreeBootstrap(bundle: SessionBundle): boolean {
  return isWorktreeBootstrapInFlight(bundle.pendingWorktreeBootstrap);
}

/** Terminates in-flight bootstraps on session switch/reset; the card is marked failed and the pending state is not persisted. */
export function cancelPendingWorktreeBootstrapOnBundle(bundle: SessionBundle): void {
  const pending = bundle.pendingWorktreeBootstrap;
  if (!isWorktreeBootstrapInFlight(pending)) {
    return;
  }
  upsertWorktreeBootstrapCard(bundle, pending!.toolCallId, "failed");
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
  host.setLastRuntimeError("");
  void ctx.persistCurrentSessionIfNeeded();
  ctx.emitLiveSnapshotUpdate();
  return true;
}
