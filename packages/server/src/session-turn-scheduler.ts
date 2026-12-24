import type {
  ThreadMessage,
  PendingWorkspaceFile,
  ToolAgentActiveSkill,
} from "@spiritagent/agent-core";
import type { SessionAbortResponse } from "@spiritagent/api/types";

import type { ServerRuntimeResult } from "./runtime-factory.js";

export type TurnStopReason = "completed" | "failed" | "cancelled";

export type ServerTurnResult =
  | {
      kind: "completed";
      assistantText: string;
      toolExecutions: unknown[];
    }
  | {
      kind: "failed";
      error: string;
      providerError?: import("@spiritagent/provider").ProviderErrorDetail;
      toolExecutions: unknown[];
    };

/** The user message a turn belongs to, so the turn can be rewound to before it. */
export interface TurnRewindTarget {
  messageId: number;
  messageIndex: number;
  /** Timeline turns that precede the message. */
  timelineTurns: number;
}

export interface QueuedUserTurn {
  threadMessage?: ThreadMessage;
  text: string;
  /** Daemon-local presentation override for a turn with an expanded model prompt. */
  displayText?: string;
  clientTurnId?: string;
  rewind?: TurnRewindTarget;
  explicitImages: string[];
  explicitWorkspaceFiles: PendingWorkspaceFile[];
  activeSkills: ToolAgentActiveSkill[];
}

export interface SubmitUserTurnParams {
  text: string;
  /** Daemon-local presentation override for a turn with an expanded model prompt. */
  displayText?: string;
  clientTurnId?: string;
  rewind?: TurnRewindTarget;
  explicitImages?: string[];
  explicitWorkspaceFiles?: PendingWorkspaceFile[];
  activeSkills?: ToolAgentActiveSkill[];
}

export type SubmitUserTurnOutcome = { accepted: true } | { queued: true; position: number };

/**
 * Idle ticks (×25ms) with an active turn but no pending work before the turn
 * is declared cancelled. Approval resolution flickers idle for one await
 * boundary — far below this grace window.
 */
export const IDLE_GRACE_TICKS = 40;

export interface SessionTurnSchedulerHost {
  getRuntimeResult(): ServerRuntimeResult;
  serialize<T>(action: () => Promise<T>, allowClosing?: boolean): Promise<T>;
  onClientTurnStarting?(): void | Promise<void>;
  prepareUserTurnStart(
    turn: QueuedUserTurn,
    isStillCurrent: () => boolean,
  ): Promise<{
    activeSkills: ToolAgentActiveSkill[];
    daemonTitled: boolean;
  } | null>;
  onUserTurnBroadcast(turn: QueuedUserTurn, presentationSequence: number): void;
  onUserTurnStarted(turn: QueuedUserTurn, daemonTitled: boolean): void;
  onActiveTurnFinished(
    stopReason: TurnStopReason,
    result?: ServerTurnResult,
    clientTurnId?: string,
  ): void;
  onQueuedTurnFinished(
    stopReason: TurnStopReason,
    result?: ServerTurnResult,
    clientTurnId?: string,
    options?: { queued?: boolean },
  ): void;
  onSnapshotChanged(): void;
  onBusyChanged(isBusy: boolean): void;
  onPersistError(error: unknown): void;
  log?: (message: string) => void;
}

/**
 * Single writer for a live server session's foreground turn identity, queue,
 * start, finish, failure, and abort state transitions.
 */
export class SessionTurnScheduler {
  /** Incremented per turn; stale completions drop their broadcast. */
  private generation = 0;
  /** A turn/compaction is in flight (set by the initiator, cleared on finish). */
  private turnActive = false;
  /** Caller-supplied turn id for the active foreground turn, echoed on `session.turnFinished`. */
  private activeClientTurnIdValue: string | undefined;
  /** Ticks spent idle while turnActive — guards against result-less endings. */
  private idleTicksWhileActive = 0;
  private queue: QueuedUserTurn[] = [];
  private inbox: ThreadMessage[] = [];
  private receiving = Promise.resolve();
  /** Pending serialized submit entries awaiting or inside `host.serialize` per `clientTurnId`. */
  private readonly pendingSerializedSubmits = new Map<
    string,
    Array<{ cancelled: boolean; consumed: boolean }>
  >();

  constructor(private readonly host: SessionTurnSchedulerHost) {}

  isTurnActive(): boolean {
    return this.turnActive;
  }

  isBusy(): boolean {
    return this.turnActive || this.host.getRuntimeResult().runtime.isBusy();
  }

  activeClientTurnId(): string | undefined {
    return this.activeClientTurnIdValue;
  }

  queuedCount(): number {
    return this.queue.length + this.inbox.length;
  }

  // Never wait for a recipient's poll lock. Two agents can send while both
  // polls are waiting for their respective function results.
  receiveThreadMessage(text: string, senderThreadId: string): Promise<void> {
    const receive = this.receiving.then(async () => {
      const result = this.host.getRuntimeResult();
      if (result.unconfiguredError) throw result.unconfiguredError;
      if (result.unconfiguredReason) throw new Error(result.unconfiguredReason);
      const message = await result.runtime.prepareThreadMessage(text, senderThreadId);
      if (this.disposed) throw new Error("The recipient thread was closed.");
      this.inbox.push(message);
    });
    this.receiving = receive.catch(() => {});
    return receive;
  }

  private disposed = false;

  takeThreadMessages(): ThreadMessage[] {
    const messages = this.inbox.splice(0);
    for (const message of messages) {
      const sequence = this.host.getRuntimeResult().presentation.append({
        kind: "user",
        text: message.text,
        explicitWorkspaceFiles: [],
      });
      this.host.onUserTurnBroadcast(this.threadTurn(message), sequence);
    }
    return messages;
  }

  private threadTurn(message: ThreadMessage): QueuedUserTurn {
    return {
      threadMessage: message,
      text: message.text,
      explicitImages: [],
      explicitWorkspaceFiles: [],
      activeSkills: [],
    };
  }

  hasPendingInput(): boolean {
    const { runtime } = this.host.getRuntimeResult();
    return runtime.hasPendingApproval() || runtime.hasPendingQuestions();
  }

  assertIdleForeground(): void {
    if (this.isBusy() || this.hasPendingInput()) {
      throw new Error("session is busy; wait for the current turn to finish");
    }
  }

  async submitUserTurn(params: SubmitUserTurnParams): Promise<SubmitUserTurnOutcome> {
    const normalized = params.clientTurnId?.trim() || undefined;
    const entry = normalized ? { cancelled: false, consumed: false } : undefined;
    if (normalized && entry) {
      const list = this.pendingSerializedSubmits.get(normalized) ?? [];
      list.push(entry);
      this.pendingSerializedSubmits.set(normalized, list);
    }
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned || !normalized || !entry) {
        return;
      }
      cleaned = true;
      const list = this.pendingSerializedSubmits.get(normalized);
      if (!list) {
        return;
      }
      const index = list.indexOf(entry);
      if (index !== -1) {
        list.splice(index, 1);
      }
      if (list.length === 0) {
        this.pendingSerializedSubmits.delete(normalized);
      }
    };
    try {
      return await this.host.serialize(async () => {
        try {
          if (normalized && entry?.cancelled) {
            return this.consumePreCancelledSubmit(normalized, entry);
          }
          return await this.submitUserTurnNow(params);
        } finally {
          cleanup();
        }
      });
    } finally {
      cleanup();
    }
  }

  private consumePreCancelledSubmit(
    clientTurnId: string,
    entry: { cancelled: boolean; consumed: boolean },
  ): SubmitUserTurnOutcome {
    entry.consumed = true;
    if (this.isBusy() || this.queue.length > 0) {
      this.host.onQueuedTurnFinished("cancelled", undefined, clientTurnId, { queued: true });
      return { queued: true, position: this.queue.length + 1 };
    }
    this.host.onQueuedTurnFinished("cancelled", undefined, clientTurnId);
    return { accepted: true };
  }

  private async submitUserTurnNow(params: SubmitUserTurnParams): Promise<SubmitUserTurnOutcome> {
    const { runtime } = this.host.getRuntimeResult();
    const clientTurnId = params.clientTurnId?.trim() || undefined;

    const text = params.text.trim();
    const imageCount = params.explicitImages?.length ?? 0;
    const fileCount = params.explicitWorkspaceFiles?.length ?? 0;
    const pendingImageCount = runtime.pendingImagePaths().length;
    const hasPayload = Boolean(text) || imageCount > 0 || fileCount > 0 || pendingImageCount > 0;
    if (!hasPayload) {
      throw new Error("empty user turn");
    }

    const turn: QueuedUserTurn = {
      text: params.text,
      ...(params.displayText ? { displayText: params.displayText } : {}),
      ...(clientTurnId ? { clientTurnId } : {}),
      ...(params.rewind ? { rewind: params.rewind } : {}),
      explicitImages: params.explicitImages ?? [],
      explicitWorkspaceFiles: params.explicitWorkspaceFiles ?? [],
      activeSkills: params.activeSkills ?? [],
    };

    if (this.isBusy() || this.queue.length > 0) {
      // Busy sessions (or sessions with already-queued turns waiting to drain) enqueue
      // to preserve strict FIFO ordering.
      this.queue.push(turn);
      const position = this.queue.length;
      if (!this.isBusy() && !this.hasPendingInput()) {
        await this.drainQueue();
      }
      return { queued: true, position };
    }
    if (this.hasPendingInput()) {
      throw new Error("session has a pending approval or questionnaire; answer it first");
    }

    await this.startUserTurn(turn);
    return { accepted: true };
  }

  async startUserTurn(turn: QueuedUserTurn, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    let runtimeResult = this.host.getRuntimeResult();
    if (runtimeResult.unconfiguredError) {
      throw runtimeResult.unconfiguredError;
    }
    if (runtimeResult.unconfiguredReason) {
      throw new Error(runtimeResult.unconfiguredReason);
    }
    this.assertIdleForeground();

    const generation = this.beginActiveTurn(turn.clientTurnId);
    const isStillCurrent = (): boolean => this.generation === generation && this.turnActive;

    try {
      // The previous turn's completion can trigger asynchronous cleanup. Claim this
      // turn synchronously before yielding to it, including when draining the queue.
      if (!turn.threadMessage) {
        const takeover = this.host.onClientTurnStarting?.();
        if (takeover) {
          await takeover;
          if (!isStillCurrent()) return;
          runtimeResult = this.host.getRuntimeResult();
        }
      }
      await runtimeResult.refreshTurnConfig();
      signal?.throwIfAborted();
      if (!isStillCurrent()) {
        return;
      }
      // Session-start hooks can append system context before the first user turn.
      const startsConversation =
        turn.displayText !== undefined &&
        !runtimeResult.restoredFromDisk &&
        !runtimeResult.runtime.history().some((message) => message.role === "user");
      const prepared = await this.host.prepareUserTurnStart(
        turn,
        () => !signal?.aborted && isStillCurrent(),
      );
      signal?.throwIfAborted();
      if (!prepared || !isStillCurrent()) {
        return;
      }

      const presentationSequence = runtimeResult.presentation.append({
        kind: "user",
        text: turn.displayText ?? turn.text,
        ...(startsConversation ? { startsConversation: true as const } : {}),
        explicitWorkspaceFiles: turn.explicitWorkspaceFiles,
        ...(turn.clientTurnId ? { clientTurnId: turn.clientTurnId } : {}),
      });
      this.host.onUserTurnBroadcast(turn, presentationSequence);

      signal?.throwIfAborted();
      await runtimeResult.runtime.startUserTurnStreaming(
        turn.text,
        turn.explicitImages,
        turn.explicitWorkspaceFiles,
        prepared.activeSkills,
        turn.threadMessage,
      );
      if (!isStillCurrent()) {
        runtimeResult.runtime.abort();
        return;
      }

      this.host.onUserTurnStarted(turn, prepared.daemonTitled);
      // Push the busy edge immediately so clients see the turn start.
      this.host.onSnapshotChanged();
    } catch (error) {
      if (this.generation === generation) {
        this.clearActiveTurn();
        throw error;
      }
    }
  }

  async startForegroundAction<T>(action: () => Promise<T>, clientTurnId?: string): Promise<T> {
    this.assertIdleForeground();
    const generation = this.beginActiveTurn(clientTurnId);
    const isStillCurrent = (): boolean => this.generation === generation && this.turnActive;
    try {
      await this.host.getRuntimeResult().refreshTurnConfig();
      if (!isStillCurrent()) {
        throw new Error("Turn was cancelled.");
      }
      const result = await action();
      if (!isStillCurrent()) {
        this.host.getRuntimeResult().runtime.abort();
      }
      return result;
    } catch (error) {
      if (this.generation === generation) {
        this.clearActiveTurn();
      }
      throw error;
    }
  }

  /**
   * Harvests completed turn / compaction results, checks the idle grace window,
   * drains queued user turns, and wakes pending background task notifications.
   * Caller must invoke inside `host.serialize(...)` after `runtime.poll()`.
   */
  async advanceAfterPoll(): Promise<void> {
    const runtimeResult = this.host.getRuntimeResult();
    const { runtime } = runtimeResult;

    const turnResult = runtime.takeCompletedTurnResult();
    if (turnResult && this.turnActive) {
      if (turnResult.kind !== "completed" && turnResult.kind !== "failed") {
        return;
      }
      await this.finishTurn(
        this.generation,
        turnResult.kind === "failed" ? "failed" : "completed",
        turnResult.kind === "failed"
          ? (() => {
              const providerId = turnResult.providerError?.providerId ?? runtimeResult.providerId;
              const providerError =
                turnResult.providerError || providerId
                  ? {
                      ...turnResult.providerError,
                      ...(providerId ? { providerId } : {}),
                    }
                  : undefined;
              return {
                kind: "failed" as const,
                error: turnResult.error,
                ...(providerError ? { providerError } : {}),
                toolExecutions: turnResult.toolExecutions,
              };
            })()
          : {
              kind: "completed",
              assistantText: turnResult.assistantText,
              toolExecutions: turnResult.toolExecutions,
            },
      );
      return;
    }

    const compactionResult = runtime.takeCompletedManualHistoryCompactionResult();
    if (compactionResult && this.turnActive) {
      if (compactionResult.kind === "failed") {
        await this.finishTurn(this.generation, "failed", {
          kind: "failed",
          error: compactionResult.error,
          toolExecutions: [],
        });
      } else {
        await this.finishTurn(this.generation, "completed");
      }
      return;
    }

    if (this.turnActive) {
      const idle = !runtime.isBusy() && !this.hasPendingInput();
      this.idleTicksWhileActive = idle ? this.idleTicksWhileActive + 1 : 0;
      if (this.idleTicksWhileActive >= IDLE_GRACE_TICKS) {
        // The turn machine went idle without producing a result (should not
        // happen outside abort); release the session instead of hanging.
        await this.finishTurn(this.generation, "cancelled");
        return;
      }
    } else {
      this.idleTicksWhileActive = 0;
    }

    const beforeDrain = this.generation;
    await this.drainQueue();
    if (
      this.generation === beforeDrain &&
      !this.isBusy() &&
      !this.hasPendingInput() &&
      runtime.hasPendingBackgroundTaskNotifications()
    ) {
      const generation = this.beginActiveTurn(undefined);
      try {
        if (!(await runtime.resumeBackgroundTaskNotifications())) {
          if (this.generation === generation) {
            this.clearActiveTurn();
          }
        }
      } catch (error) {
        if (this.generation === generation) {
          this.clearActiveTurn();
        }
        throw error;
      }
      this.host.onSnapshotChanged();
    }
  }

  async finishTurn(
    generation: number,
    stopReason: TurnStopReason,
    result?: ServerTurnResult,
  ): Promise<void> {
    if (this.generation !== generation || !this.turnActive) {
      return;
    }
    const clientTurnId = this.activeClientTurnIdValue;
    this.clearActiveTurn();
    await this.host.getRuntimeResult().persist();
    this.host.onActiveTurnFinished(stopReason, result, clientTurnId);
    await this.drainQueue();
  }

  async drainQueue(): Promise<void> {
    if (!this.queuedCount() || this.isBusy() || this.hasPendingInput()) {
      return;
    }
    const incoming = this.inbox.shift();
    const next = incoming ? this.threadTurn(incoming) : this.queue.shift()!;
    try {
      await this.startUserTurn(next);
    } catch (err) {
      this.clearActiveTurn();
      const message = err instanceof Error ? err.message : String(err);
      this.host.onQueuedTurnFinished(
        "failed",
        {
          kind: "failed",
          error: message,
          toolExecutions: [],
        },
        next.clientTurnId,
      );
      this.host.log?.(`drainQueue failed: ${message}`);
      await this.drainQueue();
    }
  }

  abort(
    options: { clientTurnId?: string; onActiveAborted?: () => void } = {},
  ): Promise<SessionAbortResponse> {
    const targetClientTurnId = options.clientTurnId?.trim() || undefined;
    if (targetClientTurnId === undefined) {
      return Promise.resolve(this.abortWholeSession(options.onActiveAborted));
    }
    return this.cancelTurnById(targetClientTurnId, options.onActiveAborted);
  }

  private abortWholeSession(onActiveAborted?: () => void): SessionAbortResponse {
    const runtimeResult = this.host.getRuntimeResult();
    const wasBusy = this.isBusy();
    const clientTurnId = this.activeClientTurnIdValue;
    this.generation += 1;
    onActiveAborted?.();
    runtimeResult.runtime.abort();
    this.clearActiveTurn();
    if (wasBusy) {
      this.host.onActiveTurnFinished("cancelled", undefined, clientTurnId);
    } else {
      this.host.onSnapshotChanged();
    }
    this.schedulePersistAndDrain();
    return {
      ok: true,
      outcome: wasBusy ? "aborted-active" : "no-op",
      ...(clientTurnId ? { clientTurnId } : {}),
    };
  }

  private async cancelTurnById(
    targetClientTurnId: string,
    onActiveAborted?: () => void,
  ): Promise<SessionAbortResponse> {
    const immediate = this.tryCancelTurnByIdNow(targetClientTurnId, onActiveAborted);
    if (immediate) {
      return immediate;
    }
    const pendingEntry = this.pendingSerializedSubmits
      .get(targetClientTurnId)
      ?.find((entry) => !entry.cancelled);
    if (!pendingEntry) {
      return { ok: true, outcome: "no-op" };
    }
    pendingEntry.cancelled = true;
    // A matching submission is queued ahead in `host.serialize`; wait for it to short-circuit
    // (or enter the scheduler if already past the pre-cancel check) without touching other turns.
    return this.host.serialize(async () => {
      if (pendingEntry.consumed) {
        return {
          ok: true,
          outcome: "cancelled-queued",
          clientTurnId: targetClientTurnId,
        };
      }
      return (
        this.tryCancelTurnByIdNow(targetClientTurnId, onActiveAborted) ?? {
          ok: true,
          outcome: "no-op",
        }
      );
    });
  }

  private tryCancelTurnByIdNow(
    targetClientTurnId: string,
    onActiveAborted?: () => void,
  ): SessionAbortResponse | undefined {
    if (this.turnActive && this.activeClientTurnIdValue === targetClientTurnId) {
      const runtimeResult = this.host.getRuntimeResult();
      this.generation += 1;
      onActiveAborted?.();
      runtimeResult.runtime.abort();
      this.clearActiveTurn();
      this.host.onActiveTurnFinished("cancelled", undefined, targetClientTurnId);
      this.schedulePersistAndDrain();
      return {
        ok: true,
        outcome: "aborted-active",
        clientTurnId: targetClientTurnId,
      };
    }

    const queuedIndex = this.queue.findIndex((entry) => entry.clientTurnId === targetClientTurnId);
    if (queuedIndex !== -1) {
      this.queue.splice(queuedIndex, 1);
      this.host.onQueuedTurnFinished("cancelled", undefined, targetClientTurnId, { queued: true });
      return {
        ok: true,
        outcome: "cancelled-queued",
        clientTurnId: targetClientTurnId,
      };
    }

    return undefined;
  }

  async resetAfterReconfigure(): Promise<void> {
    this.generation += 1;
    this.clearActiveTurn();
    this.host.onSnapshotChanged();
    await this.drainQueue();
  }

  dispose(): void {
    this.generation += 1;
    this.disposed = true;
    this.inbox = [];
    this.queue = [];
    this.pendingSerializedSubmits.clear();
    this.clearActiveTurn();
    this.host.getRuntimeResult().runtime.abort();
  }

  private beginActiveTurn(clientTurnId: string | undefined): number {
    this.turnActive = true;
    this.activeClientTurnIdValue = clientTurnId;
    this.idleTicksWhileActive = 0;
    this.generation += 1;
    this.host.onBusyChanged(true);
    return this.generation;
  }

  private clearActiveTurn(): void {
    this.activeClientTurnIdValue = undefined;
    this.turnActive = false;
    this.idleTicksWhileActive = 0;
    this.host.onBusyChanged(false);
  }

  private schedulePersistAndDrain(): void {
    void this.host
      .serialize(async () => {
        await this.host.getRuntimeResult().persist();
        await this.drainQueue();
      })
      .catch((error: unknown) => {
        this.host.onPersistError(error);
      });
  }
}
