import { markdownToPlainText } from "@spiritagent/api/lib/markdown-plain-text";
import {
  buildAutomationTriggerMessage,
  defaultAutomationRunTriggerContext,
  mostRecentDueAt,
  shouldFireNow,
  type AutomationRunSource,
  type AutomationRunTriggerContext,
  type AutomationTimeSchedule,
  type AutomationTriggerPollResult,
  type AutomationDefinition,
  type AutomationExtensionTrigger,
  type HostAutomationStore,
  type AutomationRun,
  type RegisteredAutomationTriggerContribution,
} from "@spiritagent/automations";
import type {
  SpiritBackgroundSessionResult,
  SpiritExtensionContext,
  SpiritHostBackground,
  SpiritNotification,
} from "@spiritagent/extension-sdk";

import { resolveLocale, resources } from "./locales.js";
import type { TriggerRegistry } from "./triggers/index.js";

type EventDefinition = AutomationDefinition & { trigger: AutomationExtensionTrigger };

interface RunningAutomation {
  controller: AbortController;
  finishing?: Promise<AutomationRun>;
}

interface SchedulerOptions {
  store: HostAutomationStore;
  background: SpiritHostBackground;
  triggers: Pick<TriggerRegistry, "list" | "poll" | "registrationSignal">;
  context: Pick<SpiritExtensionContext, "locale" | "log" | "signal">;
  notify(notification: SpiritNotification): Promise<boolean>;
  changed(): void;
  pollTimeoutMs?: number;
}

function formatTimestamp(unixMs: number): string {
  const date = new Date(unixMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const EVENT_POLL_INTERVAL_MS = 60_000;
/** Node.js `setTimeout` overflows signed 32-bit delays (`> 2^31 - 1 ms`) to 1 ms. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;
const ONE_HOUR_MS = 3_600_000;
/** Backward wall-clock jump threshold that triggers recomputing next due times from schedules. */
const CLOCK_JUMP_BACK_THRESHOLD_MS = 5_000;

/**
 * Computes the next timestamp (UTC ms) at which a time-based automation should fire,
 * using local wall-clock Date semantics consistent with `mostRecentDueAt` / `shouldFireNow`.
 */
export function nextTimeScheduleDueAtMs(
  schedule: AutomationTimeSchedule,
  lastFiredMs: number | undefined,
  nowMs: number,
): number {
  if (shouldFireNow(schedule, lastFiredMs, nowMs)) {
    return nowMs;
  }
  if (schedule.kind === "hourly") {
    let candidate = mostRecentDueAt(schedule, nowMs) + ONE_HOUR_MS;
    if (candidate <= nowMs) candidate += ONE_HOUR_MS;
    // Guard against ambiguous DST fall-back hours where `mostRecentDueAt` may still equal last hour.
    for (let i = 0; i < 3 && !shouldFireNow(schedule, nowMs, candidate); i += 1) {
      candidate += ONE_HOUR_MS;
    }
    return candidate;
  }
  const now = new Date(nowMs);
  const daysUntilScheduledDay =
    schedule.kind === "daily" ? 0 : (schedule.weekday - now.getDay() + 7) % 7;
  const daysBetweenRuns = schedule.kind === "daily" ? 1 : 7;
  const dueAt = (daysAhead: number): number =>
    new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + daysAhead,
      schedule.hour,
      schedule.minute,
      0,
      0,
    ).getTime();
  let daysAhead = daysUntilScheduledDay;
  let candidate = dueAt(daysAhead);
  if (candidate <= nowMs || !shouldFireNow(schedule, lastFiredMs, candidate)) {
    daysAhead += daysBetweenRuns;
    candidate = dueAt(daysAhead);
  }
  return candidate;
}

/** One scheduler for the lifetime of the extension, independent of attached windows and sessions. */
export class AutomationScheduler {
  private timer?: ReturnType<typeof setTimeout>;
  private scheduledTargetAtMs?: number;
  private cachedDefinitions: AutomationDefinition[] = [];
  private disposed = false;
  private standby = false;
  private release?: () => void;
  private releaseSchedule?: () => Promise<void>;
  private pendingTick?: Promise<void>;
  private providersChanged = false;
  private readonly work = new Set<Promise<unknown>>();
  private readonly running = new Map<string, RunningAutomation>();
  private readonly deferredRunningIds = new Set<string>();
  private readonly notifiedErrors = new Map<string, { error: string }>();
  private revision = 0;

  constructor(private readonly options: SchedulerOptions) {}

  async initialize(): Promise<void> {
    await this.refresh();
    // Providers can register after the scheduler in the same activation cycle.
    if (this.timer) void this.tick(true);
  }

  private async relinquishSchedule() {
    this.standby = false;
    const release = this.releaseSchedule;
    this.releaseSchedule = undefined;
    await release?.();
  }

  private async scanSchedule() {
    const { definitions, recovered } = await this.options.store.scanSchedule();
    if (recovered && !this.options.context.signal.aborted) this.options.changed();
    return definitions;
  }

  private clearTimer() {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.scheduledTargetAtMs = undefined;
  }

  private armRelativeTimer(delayMs: number) {
    this.clearTimer();
    if (this.disposed || this.options.context.signal.aborted) return;
    const clamped = Math.min(Math.max(0, delayMs), MAX_TIMER_DELAY_MS);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.disposed || this.options.context.signal.aborted) return;
      void this.tick();
    }, clamped);
    this.timer.unref?.();
  }

  /**
   * Arms a single dynamic `setTimeout` for a wall-clock `targetAtMs`, safely chunking delays
   * that exceed Node's 32-bit signed int limit (`MAX_TIMER_DELAY_MS`) without scanning disk on
   * intermediate chunks or early timer wakeups.
   */
  private armTimerFor(targetAtMs: number) {
    this.clearTimer();
    if (this.disposed || this.options.context.signal.aborted) return;
    this.scheduledTargetAtMs = targetAtMs;
    const now = Date.now();
    const remaining = Math.max(0, targetAtMs - now);
    const delayMs = Math.min(remaining, MAX_TIMER_DELAY_MS);
    const isChunk = remaining > MAX_TIMER_DELAY_MS;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.disposed || this.options.context.signal.aborted) return;
      const currentNow = Date.now();
      const target = this.scheduledTargetAtMs;
      if (target !== undefined && (isChunk || currentNow < target)) {
        const left = target - currentNow;
        if (left > 0) {
          // If wall clock jumped backward significantly and we have cached schedules, recompute
          // target due time; otherwise re-arm for the remaining chunk without scanning disk.
          if (
            !isChunk &&
            left > CLOCK_JUMP_BACK_THRESHOLD_MS &&
            this.cachedDefinitions.length > 0
          ) {
            this.scheduleFromDefinitions(this.cachedDefinitions, currentNow);
          } else {
            this.armTimerFor(target);
          }
          return;
        }
      }
      this.scheduledTargetAtMs = undefined;
      void this.tick();
    }, delayMs);
    this.timer.unref?.();
  }

  private scheduleFromDefinitions(
    definitions: readonly AutomationDefinition[],
    now = Date.now(),
    justFiredIds?: ReadonlySet<string>,
  ) {
    this.cachedDefinitions = [...definitions];
    if (definitions.length === 0) {
      this.clearTimer();
      return;
    }
    let earliestDueAt = Number.POSITIVE_INFINITY;
    let hasEventTriggers = false;
    for (const definition of definitions) {
      const { trigger } = definition;
      if (trigger.kind !== "time") {
        hasEventTriggers = true;
        continue;
      }
      const effectiveLastFired =
        justFiredIds?.has(definition.id) || this.running.has(definition.id)
          ? now
          : (definition.lastFiredAtUnixMs ?? definition.createdAtUnixMs);
      const dueAt = nextTimeScheduleDueAtMs(trigger.schedule, effectiveLastFired, now);
      if (dueAt < earliestDueAt) earliestDueAt = dueAt;
    }
    if (hasEventTriggers) {
      const eventDueAt = now + EVENT_POLL_INTERVAL_MS;
      if (earliestDueAt < eventDueAt) {
        this.armTimerFor(earliestDueAt);
      } else {
        this.armRelativeTimer(EVENT_POLL_INTERVAL_MS);
      }
      return;
    }
    if (Number.isFinite(earliestDueAt)) {
      this.armTimerFor(earliestDueAt);
    } else {
      this.armRelativeTimer(EVENT_POLL_INTERVAL_MS);
    }
  }

  async refresh(): Promise<void> {
    const revision = ++this.revision;
    const enabled = await this.scanSchedule();
    if (this.disposed || this.options.context.signal.aborted || revision !== this.revision) return;
    for (const id of this.notifiedErrors.keys()) {
      if (!enabled.some((task) => task.id === id && task.triggerError))
        this.notifiedErrors.delete(id);
    }
    if (enabled.length > 0) {
      if (this.standby && !this.releaseSchedule) {
        // Standby peer must retain 60s takeover polling without holding keepAlive.
        this.cachedDefinitions = [...enabled];
        if (!this.timer) this.armRelativeTimer(EVENT_POLL_INTERVAL_MS);
      } else {
        if (!this.timer || this.releaseSchedule) {
          this.release ??= this.options.background.keepAlive();
        }
        this.scheduleFromDefinitions(enabled);
      }
    } else {
      this.cachedDefinitions = [];
      this.standby = false;
      this.clearTimer();
      this.release?.();
      this.release = undefined;
      await this.relinquishSchedule();
    }
  }

  cancel(id: string): void {
    this.running.get(id)?.controller.abort();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.clearTimer();
    this.release?.();
    for (const { controller } of this.running.values()) controller.abort();
    await this.pendingTick;
    while (this.work.size) await Promise.allSettled(this.work);
    await this.relinquishSchedule();
  }

  private track<T>(operation: Promise<T>): Promise<T> {
    this.work.add(operation);
    const remove = () => this.work.delete(operation);
    void operation.then(remove, remove);
    return operation;
  }

  tick(providersChanged = false): Promise<void> {
    if (this.pendingTick) {
      // A provider may re-register while an earlier poll is being cancelled.
      // Coalesce changes but give the new provider a chance to establish its baseline.
      this.providersChanged ||= providersChanged;
      return this.pendingTick;
    }
    this.pendingTick = this.runTicks(providersChanged);
    return this.pendingTick;
  }

  private async runTicks(startup: boolean): Promise<void> {
    try {
      do {
        this.providersChanged = false;
        await this.checkDue(startup).catch((error: unknown) => this.report(error));
        startup = true;
      } while (this.providersChanged && !this.disposed && !this.options.context.signal.aborted);
    } finally {
      this.pendingTick = undefined;
      // Recover if a transient error (e.g. scanSchedule / tryAcquireSchedule / record) left the
      // scheduler active or in standby without an armed timer.
      if (
        !this.disposed &&
        !this.options.context.signal.aborted &&
        !this.timer &&
        (this.releaseSchedule !== undefined || this.cachedDefinitions.length > 0 || this.standby)
      ) {
        this.armRelativeTimer(EVENT_POLL_INTERVAL_MS);
      }
    }
  }

  private report(error: unknown): void {
    if (!this.options.context.signal.aborted) this.options.context.log(message(error));
  }

  private async checkDue(startup: boolean) {
    const { store, context, triggers } = this.options;
    if (this.disposed || context.signal.aborted) return;
    if (!this.releaseSchedule) {
      const release = await store.tryAcquireSchedule();
      if (!release) {
        // A peer owns the schedule. Keep an unref'ed takeover timer while this daemon has
        // clients, but do not keep a second daemon alive.
        this.standby = true;
        this.release?.();
        this.release = undefined;
        this.armRelativeTimer(EVENT_POLL_INTERVAL_MS);
        return;
      }
      if (this.disposed || context.signal.aborted) return release();
      this.standby = false;
      this.releaseSchedule = release;
      // A provider can trigger this check before we see a peer's first task.
      // A lease holder must keep polling even if its initial scan fails.
      if (!this.timer) this.armRelativeTimer(EVENT_POLL_INTERVAL_MS);
    }
    const revisionBeforeScan = this.revision;
    const definitions = await this.scanSchedule();
    if (!definitions.length) {
      await this.refresh();
      return;
    }
    if (this.disposed || context.signal.aborted || !this.releaseSchedule) return;
    this.release ??= this.options.background.keepAlive();
    const providers = new Map(triggers.list().map((item) => [item.kind, item]));
    const groups = new Map<RegisteredAutomationTriggerContribution, EventDefinition[]>();
    const now = Date.now();
    const justFiredIds = new Set<string>();
    for (const definition of definitions) {
      if (this.disposed || context.signal.aborted) return;
      if (this.running.has(definition.id)) {
        this.deferredRunningIds.add(definition.id);
        continue;
      }
      const { trigger } = definition;
      if (trigger.kind === "time") {
        if (
          shouldFireNow(
            trigger.schedule,
            definition.lastFiredAtUnixMs ?? definition.createdAtUnixMs,
            now,
          )
        ) {
          justFiredIds.add(definition.id);
          void this.launch(definition, { kind: "schedule", now }).catch((error: unknown) =>
            this.report(error),
          );
        }
        continue;
      }
      const provider = providers.get(trigger.kind);
      if (!provider) {
        if (!startup)
          await this.record(definition, {
            error: `Automation trigger provider is unavailable: ${trigger.kind}`,
          });
        continue;
      }
      const group = groups.get(provider) ?? [];
      group.push({ ...definition, trigger });
      groups.set(provider, group);
    }
    await Promise.all(
      Array.from(groups, async ([provider, group]) => {
        try {
          await this.poll(provider, group);
        } catch (error) {
          this.report(error);
        }
      }),
    );
    if (!this.disposed && !context.signal.aborted && this.releaseSchedule !== undefined) {
      if (this.revision === revisionBeforeScan) {
        this.scheduleFromDefinitions(definitions, Date.now(), justFiredIds);
      } else if (!this.timer && this.cachedDefinitions.length > 0) {
        this.scheduleFromDefinitions(this.cachedDefinitions, Date.now(), justFiredIds);
      }
    }
  }

  /** Establish the cursor before reporting a newly enabled event task as ready. */
  async initializeTrigger(definition: AutomationDefinition): Promise<AutomationDefinition> {
    const { trigger } = definition;
    if (!definition.enabled || trigger.kind === "time" || trigger.state) return definition;
    const provider = this.options.triggers.list().find((item) => item.kind === trigger.kind);
    if (!provider) return definition;
    await this.track(this.poll(provider, [{ ...definition, trigger }]));
    return (await this.options.store.get(definition.id))?.definition ?? definition;
  }

  private async poll(provider: RegisteredAutomationTriggerContribution, group: EventDefinition[]) {
    const { context, triggers } = this.options;
    const registration = triggers.registrationSignal(provider.kind);
    if (!registration || registration.aborted) return;
    const timeout = AbortSignal.timeout(this.options.pollTimeoutMs ?? 45_000);
    const signal = AbortSignal.any([context.signal, registration, timeout]);
    let results: AutomationTriggerPollResult[];
    try {
      const output = await triggers.poll({
        extensionId: provider.extensionId,
        contributionId: provider.contributionId,
        triggers: group.map(({ id, trigger }) => ({
          automationId: id,
          config: trigger.config,
          ...(trigger.state ? { state: trigger.state } : {}),
        })),
        signal,
      });
      signal.throwIfAborted();
      results = output.results;
    } catch (error) {
      if (context.signal.aborted || registration.aborted) return;
      const reason = timeout.aborted ? "Automation trigger poll timed out." : message(error);
      results = group.map(({ id }) => ({ automationId: id, error: reason }));
    }
    const byId = new Map(results.map((result) => [result.automationId, result]));
    for (const definition of group) {
      if (registration.aborted || context.signal.aborted) return;
      const result = byId.get(definition.id);
      if (!result || result.error) {
        await this.record(definition, {
          error: result?.error || "The trigger provider returned no result.",
        });
      } else if (!definition.trigger.state && !result.checkpoint) {
        await this.record(definition, {
          error: "The trigger provider did not return a baseline checkpoint.",
        });
      } else if (!definition.trigger.state || !result.events?.length) {
        await this.record(definition, { checkpoint: result.checkpoint });
      } else {
        // Keep events ordered within one automation, without parking the next clock tick.
        const events = result.events;
        const batch = async () => {
          const saved = await this.options.store.get(definition.id);
          if (!saved) return;
          const consumed = new Set(saved.runs.map((run) => run.triggerEventId));
          let expected = definition;
          for (const event of events) {
            if (context.signal.aborted || registration.aborted) return;
            if (consumed.has(event.id)) continue;
            const started = await this.launch(
              expected,
              {
                kind: "event",
                eventId: event.id,
                checkpoint: event.checkpoint,
              },
              {
                kind: "extension",
                summary: event.summary,
                ...(event.context ? { context: event.context } : {}),
              },
            );
            if (!started || (await started.completion)?.status !== "completed") return;
            expected = { ...expected, trigger: { ...expected.trigger, state: event.checkpoint } };
          }
        };
        void this.track(batch()).catch((error: unknown) => this.report(error));
      }
    }
  }

  private async record(
    definition: AutomationDefinition,
    patch: Pick<AutomationTriggerPollResult, "error" | "checkpoint">,
  ) {
    const updated = await this.options.store.recordPoll(definition, patch);
    if (!updated) return;
    if (updated.changed) this.options.changed();
    const { id, triggerError } = updated.definition;
    if (!triggerError) {
      this.notifiedErrors.delete(id);
    } else if (this.notifiedErrors.get(id)?.error !== triggerError) {
      // A sleeping client can take seconds to reply. Never hold up another job
      // or a shutdown while waiting for a notification receipt.
      const pending = { error: triggerError };
      this.notifiedErrors.set(id, pending);
      void this.notify(
        updated.definition,
        this.copy.automation.triggerErrorTitle,
        triggerError,
      ).then((delivered) => {
        if (!delivered && this.notifiedErrors.get(id) === pending) this.notifiedErrors.delete(id);
      });
    }
  }

  private get copy() {
    return resources[resolveLocale(this.options.context.locale)].translation.notification;
  }

  private async notify(
    definition: AutomationDefinition,
    template: string,
    body?: string,
    sessionId?: string,
  ) {
    if (this.options.context.signal.aborted) return false;
    return this.options
      .notify({
        title: template.replaceAll("{{title}}", () => definition.title),
        ...(body ? { body } : {}),
        tag: definition.id,
        ...(sessionId
          ? { sessionId }
          : { page: { contributionId: "automations", route: definition.id } }),
      })
      .catch((error: unknown) => {
        this.report(error);
        return false;
      });
  }

  async run(definition: AutomationDefinition) {
    const started = await this.launch(definition, { kind: "manual" });
    if (!started)
      throw new Error(`Automation "${definition.title}" already has an active run or was removed.`);
    const { id: runId, sessionId } = started.run;
    return {
      automationId: definition.id,
      title: definition.title,
      runId,
      sessionId,
      status: "running" as const,
    };
  }

  private launch(
    expected: AutomationDefinition,
    source: AutomationRunSource,
    triggerContext?: AutomationRunTriggerContext,
  ) {
    return this.track(this.start(expected, source, triggerContext));
  }

  private async start(
    expected: AutomationDefinition,
    source: AutomationRunSource,
    triggerContext?: AutomationRunTriggerContext,
  ) {
    const { context, store, background, changed } = this.options;
    context.signal.throwIfAborted();
    // History can expose the terminal status before the lease is released. Only a
    // manual retry may wait for that cleanup. A live turn still rejects overlaps.
    const prior = this.running.get(expected.id);
    if (prior) {
      if (source.kind !== "manual" || !prior.finishing) return undefined;
      await prior.finishing;
      context.signal.throwIfAborted();
      if (this.running.has(expected.id)) return undefined;
    }
    if (this.disposed) return undefined;
    const active: RunningAutomation = { controller: new AbortController() };
    const signal = AbortSignal.any([active.controller.signal, context.signal]);
    this.running.set(expected.id, active);
    let completion: Promise<AutomationRun | undefined> | undefined;
    let releaseRun: (() => Promise<void>) | undefined;
    const release = async () => {
      try {
        await releaseRun?.();
      } finally {
        this.running.delete(expected.id);
        if (
          this.deferredRunningIds.delete(expected.id) &&
          !this.disposed &&
          !context.signal.aborted
        ) {
          void this.tick();
        }
      }
    };
    try {
      const reservation = await store.startRun(expected, source, signal);
      if (!reservation) return undefined;
      releaseRun = reservation.release;
      const { definition, run } = reservation;
      const finish = (outcome: SpiritBackgroundSessionResult) => {
        active.finishing = this.finish(definition, run, outcome).finally(release);
        return active.finishing;
      };
      if (source.kind === "event") this.notifiedErrors.delete(expected.id);
      changed();
      let result: Promise<SpiritBackgroundSessionResult>;
      try {
        signal.throwIfAborted();
        const prompt = buildAutomationTriggerMessage({
          overview: definition.overview,
          trigger: definition.trigger,
          context: triggerContext ?? defaultAutomationRunTriggerContext(definition),
        });
        ({ result } = await background.start({
          sessionId: run.sessionId,
          sessionKind: "automation",
          origin: { automationId: definition.id, automationRunId: run.id },
          title: `${definition.title} · ${formatTimestamp(run.startedAtUnixMs)}`,
          workspaceRoot: definition.workspaceRoot,
          modelRef: definition.modelRef,
          effort: definition.effort,
          approvalLevel: definition.approvalLevel,
          prompt,
          displayPrompt: definition.overview,
          signal,
        }));
      } catch (error) {
        completion = finish({ status: "failed", error: message(error) });
        await completion;
        throw error;
      }
      completion = this.track(
        result
          .then(finish, async (error: unknown) => {
            await release();
            throw error;
          })
          .catch((error: unknown) => {
            this.report(error);
            return undefined;
          }),
      );
      return { run, completion };
    } finally {
      if (!completion) await release();
    }
  }

  private async finish(
    definition: AutomationDefinition,
    run: AutomationRun,
    outcome: SpiritBackgroundSessionResult,
  ) {
    const updated = await this.options.store.updateRun(definition.id, run.id, {
      status: outcome.status,
      ...(outcome.status === "blocked" ? {} : { completedAtUnixMs: Date.now() }),
      ...(outcome.status === "failed" ? { error: outcome.error } : {}),
    });
    this.options.changed();
    if (outcome.status === "completed") {
      void this.notify(
        definition,
        "{{title}}",
        markdownToPlainText(outcome.finalReply) || this.copy.taskComplete.fallbackBody,
        run.sessionId,
      );
    } else if (outcome.status === "blocked") {
      void this.notify(definition, this.copy.automation.blockedTitle, undefined, run.sessionId);
    } else {
      void this.notify(definition, this.copy.automation.failedTitle, outcome.error, run.sessionId);
    }
    return updated;
  }
}
