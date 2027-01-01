import {
  DEFAULT_BACKGROUND_DELAY_SECONDS,
  isBackgroundTaskTerminal,
  validateWaitSeconds,
  type BackgroundOptions,
  type BackgroundTaskCreateInput,
  type BackgroundTaskRecord,
  type BackgroundTaskStore,
  type DelayRequest,
} from "../background-tasks.js";
import { createToolExecutionTextOutput, type ToolExecutionOutput } from "../ports.js";

export interface TaskScope {
  runtimeId: string;
  parentTaskId?: string;
}

export interface SessionTaskContext {
  taskId: string;
  signal: AbortSignal;
  writeOutput(text: string): Promise<void>;
  /** Pause or resume the background-handoff timer (e.g. while waiting on user approval). */
  setHandoffTimerPaused?(paused: boolean): void;
  /** Returns true once this task has handed off from the foreground turn to the background. */
  isBackground?(): boolean;
  /**
   * Subscribes to the foreground-to-background handoff transition. If the task is already detached,
   * invokes `listener` immediately. Returns an unsubscribe callback.
   */
  onBackgroundHandoff?(listener: () => void): () => void;
  update(
    metadata: Partial<
      Pick<
        BackgroundTaskRecord,
        | "sessionId"
        | "sessionTranscript"
        | "model"
        | "worktreePath"
        | "worktreeBranch"
        | "finalOutputPreview"
      >
    >,
    status?: "running" | "blocked" | "waiting-for-background",
  ): Promise<void>;
}

export interface SessionTaskResult {
  output: ToolExecutionOutput;
  failed?: boolean;
  exitCode?: number;
}

export interface SessionTaskManagerOptions {
  ownerSessionId: string;
  store: BackgroundTaskStore;
  onChanged?(record: BackgroundTaskRecord): void;
  onOutput?(record: BackgroundTaskRecord, chunk: string): void;
  onError(error: Error, taskId: string): void;
}

interface TaskEntry {
  record: BackgroundTaskRecord;
  startedAt: number;
  checkpointAt: number;
  controller: AbortController;
  mutations: Promise<void>;
  completion: Promise<SessionTaskResult>;
  backgroundHandoff: Promise<void>;
  resolveBackgroundHandoff(): void;
  resolve(result: SessionTaskResult): void;
  reject(error: unknown): void;
  initialDelivered: boolean;
  settled: boolean;
  failure?: Error;
  stopping: boolean;
  releaseForeground?(): void;
  handoffPauseCount: number;
  handoffPauseListeners: Set<(paused: boolean) => void>;
  backgroundHandoffListeners: Set<() => void>;
}

export type SessionTaskInitialResult =
  | { kind: "completed"; record: BackgroundTaskRecord; result: SessionTaskResult }
  | {
      kind: "background";
      record: BackgroundTaskRecord;
      outputTail: string;
      outputTruncated: boolean;
    };

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function freezeTaskRecord(record: BackgroundTaskRecord): BackgroundTaskRecord {
  return Object.freeze({
    ...record,
    owner: Object.freeze({ ...record.owner }),
  });
}

function cloneTaskRecord(record: BackgroundTaskRecord): BackgroundTaskRecord {
  return {
    ...record,
    owner: { ...record.owner },
  };
}

function isPendingTaskNotification(record: BackgroundTaskRecord): boolean {
  return (
    record.background &&
    isBackgroundTaskTerminal(record.status) &&
    Boolean(record.terminalEventId) &&
    !record.notificationDelivered
  );
}

/** Pauseable delay used for background-handoff timers so user approval wait time is excluded. */
function waitForPauseableTaskDelay(
  seconds: number,
  entry: TaskEntry,
  signal?: AbortSignal,
): Promise<void> {
  validateWaitSeconds(seconds);
  signal?.throwIfAborted();
  if (seconds === 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    let remainingMs = seconds * 1000;
    let startedAt: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      signal?.removeEventListener("abort", onAbort);
      entry.handoffPauseListeners.delete(onPauseChange);
    };

    const onAbort = (): void => {
      cleanup();
      reject(signal?.reason ?? new Error("Delay cancelled."));
    };

    const startTick = (): void => {
      if (timer !== undefined || entry.handoffPauseCount > 0) return;
      if (remainingMs <= 0) {
        cleanup();
        resolve();
        return;
      }
      startedAt = performance.now();
      timer = setTimeout(
        () => {
          timer = undefined;
          if (startedAt !== undefined) {
            remainingMs -= performance.now() - startedAt;
            startedAt = undefined;
          }
          if (remainingMs <= 0) {
            cleanup();
            resolve();
          } else {
            startTick();
          }
        },
        Math.min(remainingMs, 2_147_483_647),
      );
    };

    const stopTick = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (startedAt !== undefined) {
        remainingMs = Math.max(remainingMs - (performance.now() - startedAt), 0);
        startedAt = undefined;
      }
    };

    const onPauseChange = (paused: boolean): void => {
      if (paused) stopTick();
      else startTick();
    };

    signal?.addEventListener("abort", onAbort, { once: true });
    entry.handoffPauseListeners.add(onPauseChange);
    startTick();
  });
}

/** Long waits use bounded timer slices rather than the platform's overflowing timeout coercion. */
export function waitForTaskDelay(seconds: number, signal?: AbortSignal): Promise<void> {
  validateWaitSeconds(seconds);
  signal?.throwIfAborted();
  const deadline = performance.now() + seconds * 1000;
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const cleanup = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    const abort = (): void => {
      cleanup();
      reject(signal?.reason ?? new Error("Delay cancelled."));
    };
    const tick = (): void => {
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        cleanup();
        resolve();
      } else {
        timer = setTimeout(tick, Math.min(remaining, 2_147_483_647));
      }
    };
    signal?.addEventListener("abort", abort, { once: true });
    tick();
  });
}

export class SessionTaskManager {
  private readonly entries = new Map<string, TaskEntry>();
  private readonly restored = new Map<string, BackgroundTaskRecord>();
  private mayHaveActiveRestoredChildren = false;
  private readonly pendingNotificationIds = new Set<string>();
  private readonly starting = new Map<Promise<string>, string | undefined>();
  private cancellation: Promise<void> | undefined;
  private closing = false;

  constructor(private readonly options: SessionTaskManagerOptions) {}

  private syncPendingNotification(record: BackgroundTaskRecord): void {
    if (isPendingTaskNotification(record)) {
      this.pendingNotificationIds.add(record.id);
    } else {
      this.pendingNotificationIds.delete(record.id);
    }
  }

  private setRestoredRecord(record: BackgroundTaskRecord): void {
    this.restored.set(record.id, record);
    // Restores can be partial. Once an active child appears, keep checking the latest records.
    if (record.parentTaskId !== undefined && !isBackgroundTaskTerminal(record.status)) {
      this.mayHaveActiveRestoredChildren = true;
    }
  }

  async restore(): Promise<void> {
    for (const record of await this.options.store.list()) {
      if (record.ownerSessionId !== this.options.ownerSessionId)
        throw new Error("Task session mismatch.");
      if (!this.entries.has(record.id)) {
        const frozen = freezeTaskRecord(record);
        this.setRestoredRecord(frozen);
        this.syncPendingNotification(frozen);
      }
    }
  }

  records(): BackgroundTaskRecord[] {
    const result: BackgroundTaskRecord[] = [];
    for (const record of this.restored.values()) {
      result.push(cloneTaskRecord(record));
    }
    for (const entry of this.entries.values()) {
      result.push(cloneTaskRecord(entry.record));
    }
    return result;
  }

  record(taskId: string, scope: TaskScope): BackgroundTaskRecord {
    return cloneTaskRecord(this.getRecord(taskId, scope));
  }

  private getRecord(taskId: string, scope: TaskScope): BackgroundTaskRecord {
    const record = this.entries.get(taskId)?.record ?? this.restored.get(taskId);
    if (!record) throw new Error(`Unknown background task: ${taskId}`);
    if (!this.isAccessible(record, scope))
      throw new Error(`Task ${taskId} belongs to another agent.`);
    return record;
  }

  private isAccessible(record: BackgroundTaskRecord, scope: TaskScope): boolean {
    if (!scope.parentTaskId || record.runtimeId === scope.runtimeId) return true;
    let parentId = record.parentTaskId;
    while (parentId) {
      if (parentId === scope.parentTaskId) return true;
      const parent = this.entries.get(parentId)?.record ?? this.restored.get(parentId);
      parentId = parent?.parentTaskId;
    }
    return false;
  }

  private mutate(entry: TaskEntry, action: () => Promise<void>): Promise<void> {
    const next = entry.mutations.then(action);
    entry.mutations = next;
    void next.catch((error: unknown) => {
      if (!entry.failure) {
        entry.failure = asError(error);
        entry.controller.abort(entry.failure);
      }
    });
    return next;
  }

  private timedRecord(entry: TaskEntry): BackgroundTaskRecord {
    return {
      ...entry.record,
      elapsedMs: Math.max(entry.record.elapsedMs, performance.now() - entry.startedAt),
      updatedAtUnixMs: Date.now(),
    };
  }

  private releaseResult(entry: TaskEntry): void {
    if (entry.initialDelivered && entry.settled && !entry.failure) {
      this.setRestoredRecord(entry.record);
      this.entries.delete(entry.record.id);
    }
  }

  launch(
    input: Omit<BackgroundTaskCreateInput, "ownerSessionId">,
    run: (context: SessionTaskContext) => Promise<SessionTaskResult>,
    foregroundSignal?: AbortSignal,
  ): Promise<string> {
    if (this.closing || this.cancellation) {
      return Promise.reject(new Error("The task host is stopping owned work."));
    }
    if (input.parentTaskId) {
      const parent = this.entries.get(input.parentTaskId);
      const record = parent?.record ?? this.restored.get(input.parentTaskId);
      // Late child work must not escape a parent's descendant-cancellation snapshot.
      if (!record || isBackgroundTaskTerminal(record.status) || parent?.controller.signal.aborted) {
        return Promise.reject(new Error("Parent task is no longer active."));
      }
    }
    const operation = this.launchOwned(input, run, foregroundSignal);
    this.starting.set(operation, input.parentTaskId);
    const finished = () => this.starting.delete(operation);
    void operation.then(finished, finished);
    return operation;
  }

  private async launchOwned(
    input: Omit<BackgroundTaskCreateInput, "ownerSessionId">,
    run: (context: SessionTaskContext) => Promise<SessionTaskResult>,
    foregroundSignal?: AbortSignal,
  ): Promise<string> {
    const record = freezeTaskRecord(
      await this.options.store.create({
        ...input,
        ownerSessionId: this.options.ownerSessionId,
      }),
    );
    let resolve!: TaskEntry["resolve"];
    let reject!: TaskEntry["reject"];
    const completion = new Promise<SessionTaskResult>((resolveResult, rejectResult) => {
      resolve = resolveResult;
      reject = rejectResult;
    });
    let resolveBackgroundHandoff!: () => void;
    const backgroundHandoff = new Promise<void>((resolveHandoff) => {
      resolveBackgroundHandoff = resolveHandoff;
    });
    const entry: TaskEntry = {
      record,
      startedAt: performance.now(),
      checkpointAt: performance.now(),
      controller: new AbortController(),
      mutations: Promise.resolve(),
      completion,
      backgroundHandoff,
      resolveBackgroundHandoff,
      resolve,
      reject,
      stopping: this.closing || this.cancellation !== undefined,
      initialDelivered: false,
      settled: false,
      handoffPauseCount: 0,
      handoffPauseListeners: new Set(),
      backgroundHandoffListeners: new Set(),
    };
    if (entry.stopping) entry.controller.abort(new Error("The task host is stopping owned work."));
    const stopForeground = (): void => {
      if (entry.record.background || isBackgroundTaskTerminal(entry.record.status)) return;
      entry.stopping = true;
      entry.controller.abort(foregroundSignal?.reason);
    };
    foregroundSignal?.addEventListener("abort", stopForeground, { once: true });
    entry.releaseForeground = () => foregroundSignal?.removeEventListener("abort", stopForeground);
    if (foregroundSignal?.aborted) stopForeground();
    this.entries.set(record.id, entry);
    void entry.completion.catch((error: unknown) =>
      this.options.onError(asError(error), record.id),
    );
    const context: SessionTaskContext = {
      taskId: record.id,
      signal: entry.controller.signal,
      setHandoffTimerPaused: (paused: boolean) => {
        const wasPaused = entry.handoffPauseCount > 0;
        entry.handoffPauseCount = paused
          ? entry.handoffPauseCount + 1
          : Math.max(0, entry.handoffPauseCount - 1);
        const nowPaused = entry.handoffPauseCount > 0;
        if (wasPaused !== nowPaused) {
          for (const listener of entry.handoffPauseListeners) {
            listener(nowPaused);
          }
        }
      },
      isBackground: () => entry.record.background,
      onBackgroundHandoff: (listener: () => void) => {
        if (entry.record.background) {
          listener();
          return () => {};
        }
        entry.backgroundHandoffListeners.add(listener);
        return () => {
          entry.backgroundHandoffListeners.delete(listener);
        };
      },
      writeOutput: (text) =>
        this.mutate(entry, async () => {
          await this.options.store.appendOutput(record.id, text);
          this.options.onOutput?.(entry.record, text);
        }),
      update: (metadata, status) =>
        this.mutate(entry, async () => {
          if (isBackgroundTaskTerminal(entry.record.status)) throw new Error("Task has finished.");
          const draft = { ...this.timedRecord(entry), ...metadata };
          if (status) draft.status = status;
          const next = freezeTaskRecord(draft);
          await this.options.store.save(next);
          entry.record = next;
          this.syncPendingNotification(next);
          this.options.onChanged?.(next);
        }),
    };
    void (async () => {
      let result: SessionTaskResult;
      try {
        await context.update({}, "running");
        context.signal.throwIfAborted();
        result = await run(context);
      } catch (error) {
        result = {
          output: createToolExecutionTextOutput(`[task error] ${asError(error).message}`),
          failed: true,
        };
      }
      try {
        if (result.failed || entry.controller.signal.aborted) {
          await this.stopDescendants(record.id, { runtimeId: record.runtimeId });
        }
        await this.mutate(entry, async () => {
          const draft = this.timedRecord(entry);
          draft.status = entry.stopping ? "stopped" : result.failed ? "failed" : "completed";
          draft.endedAtUnixMs = draft.updatedAtUnixMs;
          draft.terminalEventId = `${draft.id}:${draft.status}`;
          if (result.exitCode !== undefined) draft.exitCode = result.exitCode;
          if (result.failed) draft.error = result.output.summaryText;
          const next = freezeTaskRecord(draft);
          await this.options.store.save(next);
          entry.record = next;
          this.syncPendingNotification(next);
          this.options.onChanged?.(next);
        });
        entry.settled = true;
        entry.resolve(result);
        this.releaseResult(entry);
      } catch (error) {
        entry.settled = true;
        const failedRecord: BackgroundTaskRecord = {
          ...entry.record,
          status: "failed",
          error: asError(error).message,
        };
        delete failedRecord.terminalEventId;
        entry.record = freezeTaskRecord(failedRecord);
        this.syncPendingNotification(entry.record);
        entry.reject(error);
      } finally {
        entry.releaseForeground?.();
      }
    })();
    return record.id;
  }

  async initialResult(
    taskId: string,
    scope: TaskScope,
    background?: BackgroundOptions,
  ): Promise<SessionTaskInitialResult> {
    this.getRecord(taskId, scope);
    const entry = this.entries.get(taskId);
    if (!entry) throw new Error(`Task ${taskId} is not owned by this host instance.`);
    try {
      return await this.deliverInitialResult(entry, scope, background);
    } finally {
      entry.releaseForeground?.();
      entry.initialDelivered = true;
      this.releaseResult(entry);
    }
  }

  private async deliverInitialResult(
    entry: TaskEntry,
    scope: TaskScope,
    background?: BackgroundOptions,
  ): Promise<SessionTaskInitialResult> {
    const timer = new AbortController();
    let handoffRequested = false;
    let handoffRecord: BackgroundTaskRecord | undefined;
    try {
      const waiters: Promise<boolean>[] = [
        entry.completion.then(() => false),
        entry.backgroundHandoff.then(() => false),
      ];
      if (background?.type !== false) {
        waiters.push(
          waitForPauseableTaskDelay(
            background?.delay ?? DEFAULT_BACKGROUND_DELAY_SECONDS,
            entry,
            timer.signal,
          ).then(() => true),
        );
      }
      handoffRequested = await Promise.race(waiters);
    } finally {
      timer.abort();
    }
    if (handoffRequested) {
      await this.mutate(entry, async () => {
        if (isBackgroundTaskTerminal(entry.record.status)) return;
        if (!entry.record.background) {
          const next = freezeTaskRecord({ ...this.timedRecord(entry), background: true });
          await this.options.store.save(next);
          entry.record = next;
          this.syncPendingNotification(next);
          handoffRecord = cloneTaskRecord(next);
          for (const listener of entry.backgroundHandoffListeners) {
            listener();
          }
          entry.backgroundHandoffListeners.clear();
          this.options.onChanged?.(next);
          entry.resolveBackgroundHandoff();
        }
      });
    }
    if (!entry.record.background) {
      const result = await entry.completion;
      return { kind: "completed", record: cloneTaskRecord(entry.record), result };
    }
    const preview = await this.readOutputPreview(entry.record.id, scope);
    return {
      kind: "background",
      record: handoffRecord ?? cloneTaskRecord(entry.record),
      outputTail: preview.text,
      outputTruncated: preview.truncated,
    };
  }

  async moveToBackground(taskId: string, scope: TaskScope): Promise<BackgroundTaskRecord> {
    const record = this.getRecord(taskId, scope);
    if (isBackgroundTaskTerminal(record.status)) {
      throw new Error("Task has already finished.");
    }
    if (record.background) return cloneTaskRecord(record);
    const entry = this.entries.get(taskId);
    if (!entry) throw new Error(`Task ${taskId} is not owned by this host instance.`);
    const result = await this.deliverInitialResult(entry, scope, { type: true, delay: 0 });
    if (result.kind !== "background") {
      throw new Error("Task completed before it could move to the background.");
    }
    return cloneTaskRecord(result.record);
  }

  async checkpoint(): Promise<void> {
    const now = performance.now();
    await Promise.all(
      [...this.entries.values()].map(async (entry) => {
        if (
          isBackgroundTaskTerminal(entry.record.status) ||
          entry.failure ||
          now - entry.checkpointAt < 1000
        )
          return;
        entry.checkpointAt = now;
        await this.mutate(entry, async () => {
          if (isBackgroundTaskTerminal(entry.record.status)) return;
          const next = freezeTaskRecord(this.timedRecord(entry));
          await this.options.store.save(next);
          entry.record = next;
        });
      }),
    );
  }

  hasActive(scope: TaskScope): boolean {
    for (const entry of this.entries.values()) {
      if (
        !isBackgroundTaskTerminal(entry.record.status) &&
        this.isAccessible(entry.record, scope)
      ) {
        return true;
      }
    }
    for (const record of this.restored.values()) {
      if (!isBackgroundTaskTerminal(record.status) && this.isAccessible(record, scope)) {
        return true;
      }
    }
    return false;
  }

  hasPendingNotifications(scope: TaskScope): boolean {
    if (this.pendingNotificationIds.size === 0) {
      return false;
    }
    for (const taskId of this.pendingNotificationIds) {
      const record = this.entries.get(taskId)?.record ?? this.restored.get(taskId);
      if (record && record.runtimeId === scope.runtimeId && isPendingTaskNotification(record)) {
        return true;
      }
    }
    return false;
  }

  pendingNotifications(scope: TaskScope): BackgroundTaskRecord[] {
    if (this.pendingNotificationIds.size === 0) {
      return [];
    }
    const pending: BackgroundTaskRecord[] = [];
    for (const taskId of this.pendingNotificationIds) {
      const record = this.entries.get(taskId)?.record ?? this.restored.get(taskId);
      if (record && record.runtimeId === scope.runtimeId && isPendingTaskNotification(record)) {
        pending.push(cloneTaskRecord(record));
      }
    }
    return pending;
  }

  async readOutputPreview(taskId: string, scope: TaskScope) {
    this.getRecord(taskId, scope);
    const text = await this.options.store.readOutputTail(taskId, 16_385);
    return { text: text.slice(-16_384), truncated: text.length > 16_384 };
  }

  async markNotified(taskId: string, scope: TaskScope): Promise<void> {
    const record = this.getRecord(taskId, scope);
    if (!isBackgroundTaskTerminal(record.status)) throw new Error("Task has not finished.");
    const entry = this.entries.get(taskId);
    const mark = async (): Promise<void> => {
      const current =
        (entry && this.entries.get(taskId) === entry ? entry.record : this.restored.get(taskId)) ??
        record;
      const next = freezeTaskRecord({ ...current, notificationDelivered: true });
      await this.options.store.save(next);
      if (entry && this.entries.get(taskId) === entry) entry.record = next;
      else this.setRestoredRecord(next);
      this.syncPendingNotification(next);
    };
    if (entry) await this.mutate(entry, mark);
    else await mark();
  }

  async delay(
    request: DelayRequest,
    scope: TaskScope,
    signal?: AbortSignal,
  ): Promise<{
    elapsedSeconds: number;
    task?: BackgroundTaskRecord;
  }> {
    const startedAt = performance.now();
    let completion: Promise<SessionTaskResult> | undefined;
    if (request.task_id) {
      const record = this.getRecord(request.task_id, scope);
      if (!isBackgroundTaskTerminal(record.status)) {
        const entry = this.entries.get(record.id);
        if (!entry) throw new Error(`Task ${record.id} is owned by another host instance.`);
        completion = entry.completion;
      } else {
        return { elapsedSeconds: 0, task: cloneTaskRecord(record) };
      }
    }
    if (request.seconds === undefined && !completion)
      throw new Error("Provide seconds, task_id, or both.");
    const cancelWait = new AbortController();
    const abort = (): void => cancelWait.abort(signal?.reason);
    signal?.throwIfAborted();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const wait = waitForTaskDelay(request.seconds ?? Number.MAX_VALUE, cancelWait.signal);
      await (completion ? Promise.race([completion, wait]) : wait);
    } finally {
      cancelWait.abort();
      signal?.removeEventListener("abort", abort);
    }
    return {
      elapsedSeconds: (performance.now() - startedAt) / 1000,
      ...(request.task_id ? { task: cloneTaskRecord(this.getRecord(request.task_id, scope)) } : {}),
    };
  }

  async stop(taskId: string, scope: TaskScope): Promise<BackgroundTaskRecord> {
    const record = this.getRecord(taskId, scope);
    if (isBackgroundTaskTerminal(record.status)) return cloneTaskRecord(record);
    const entry = this.entries.get(taskId);
    if (!entry) throw new Error(`Task ${taskId} is owned by another host instance.`);
    entry.stopping = true;
    entry.controller.abort(new Error(`Task ${taskId} stopped.`));
    await this.stopDescendants(taskId, scope);
    await entry.completion;
    return cloneTaskRecord(entry.record);
  }

  private async stopDescendants(taskId: string, scope: TaskScope): Promise<void> {
    const initialized = await Promise.allSettled(
      [...this.starting]
        .filter(([, parentId]) => parentId === taskId)
        .map(([operation]) => operation),
    );
    const activeChildIds: string[] = [];
    if (this.mayHaveActiveRestoredChildren) {
      for (const record of this.restored.values()) {
        if (record.parentTaskId === taskId && !isBackgroundTaskTerminal(record.status)) {
          activeChildIds.push(record.id);
        }
      }
    }
    for (const entry of this.entries.values()) {
      if (entry.record.parentTaskId === taskId && !isBackgroundTaskTerminal(entry.record.status)) {
        activeChildIds.push(entry.record.id);
      }
    }
    await Promise.all(activeChildIds.map((childId) => this.stop(childId, scope)));
    const failures = initialized.flatMap((entry) =>
      entry.status === "rejected" ? [entry.reason] : [],
    );
    if (failures.length) throw new AggregateError(failures, "Child task initialization failed.");
  }

  async stopForeground(scope: TaskScope): Promise<void> {
    const foregroundIds: string[] = [];
    for (const record of this.restored.values()) {
      if (
        record.runtimeId === scope.runtimeId &&
        !record.background &&
        !isBackgroundTaskTerminal(record.status)
      ) {
        foregroundIds.push(record.id);
      }
    }
    for (const entry of this.entries.values()) {
      const record = entry.record;
      if (
        record.runtimeId === scope.runtimeId &&
        !record.background &&
        !isBackgroundTaskTerminal(record.status)
      ) {
        foregroundIds.push(record.id);
      }
    }
    await Promise.all(foregroundIds.map((id) => this.stop(id, scope)));
  }

  async shutdown(): Promise<void> {
    this.closing = true;
    await this.cancelOwnedWork();
  }

  cancelOwnedWork(): Promise<void> {
    if (this.cancellation) return this.cancellation;
    const operation = this.cancelOwnedWorkAndInitializations();
    this.cancellation = operation;
    const finished = () => {
      this.cancellation = undefined;
    };
    void operation.then(finished, finished);
    return operation;
  }

  private async cancelOwnedWorkAndInitializations(): Promise<void> {
    const initialized = await Promise.allSettled(this.starting.keys());
    const activeOwned: Array<{ id: string; runtimeId: string }> = [];
    for (const entry of this.entries.values()) {
      if (!isBackgroundTaskTerminal(entry.record.status)) {
        activeOwned.push({ id: entry.record.id, runtimeId: entry.record.runtimeId });
      }
    }
    const results = await Promise.allSettled(
      activeOwned.map((record) => this.stop(record.id, { runtimeId: record.runtimeId })),
    );
    const failures = [...initialized, ...results]
      .filter((result) => result.status === "rejected")
      .map((result) => result.reason);
    if (failures.length) throw new AggregateError(failures, "Background task shutdown failed.");
  }
}

export function formatTaskInitialResult(
  result: Extract<SessionTaskInitialResult, { kind: "background" }>,
): string {
  return [
    `Task ${result.record.status}.`,
    `task_id: ${result.record.id}`,
    `output_path: ${JSON.stringify(result.record.outputPath)}`,
    `elapsed_seconds: ${result.record.elapsedMs / 1000}`,
    "Use tools.delay(...) to wait, tools.read_file(...) to inspect the output, or tools.stop_task(...) to stop it.",
    ...(result.outputTail ? ["", "Latest output:", result.outputTail] : []),
  ].join("\n");
}
