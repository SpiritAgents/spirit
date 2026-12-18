import { markdownToPlainText } from "@spiritagent/api/lib/markdown-plain-text";
import {
  buildAutomationTriggerMessage,
  defaultAutomationRunTriggerContext,
  shouldFireNow,
  type AutomationRunSource,
  type AutomationRunTriggerContext,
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

/** One scheduler for the lifetime of the extension, independent of attached windows and sessions. */
export class AutomationScheduler {
  private timer?: ReturnType<typeof setInterval>;
  private release?: () => void;
  private releaseSchedule?: () => Promise<void>;
  private pendingTick?: Promise<void>;
  private providersChanged = false;
  private readonly work = new Set<Promise<unknown>>();
  private readonly running = new Map<string, AbortController>();
  private readonly notifiedErrors = new Map<string, { error: string }>();
  private revision = 0;

  constructor(private readonly options: SchedulerOptions) {}

  async initialize(): Promise<void> {
    await this.refresh();
    // Providers can register after the scheduler in the same activation cycle.
    if (this.timer) void this.tick(true);
  }

  private async relinquishSchedule() {
    const release = this.releaseSchedule;
    this.releaseSchedule = undefined;
    await release?.();
  }

  private async scanSchedule() {
    const { definitions, recovered } = await this.options.store.scanSchedule();
    if (recovered && !this.options.context.signal.aborted) this.options.changed();
    return definitions;
  }

  private ensureTimer() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), 60_000);
    this.timer.unref();
  }

  async refresh(): Promise<void> {
    const revision = ++this.revision;
    const enabled = await this.scanSchedule();
    if (this.options.context.signal.aborted || revision !== this.revision) return;
    for (const id of this.notifiedErrors.keys()) {
      if (!enabled.some((task) => task.id === id && task.triggerError))
        this.notifiedErrors.delete(id);
    }
    if (enabled.length > 0) {
      if (!this.timer || this.releaseSchedule) this.release ??= this.options.background.keepAlive();
      this.ensureTimer();
    } else {
      clearInterval(this.timer);
      this.timer = undefined;
      this.release?.();
      this.release = undefined;
      await this.relinquishSchedule();
    }
  }

  cancel(id: string): void {
    this.running.get(id)?.abort();
  }

  async dispose(): Promise<void> {
    clearInterval(this.timer);
    this.release?.();
    for (const controller of this.running.values()) controller.abort();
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
      } while (this.providersChanged && !this.options.context.signal.aborted);
    } finally {
      this.pendingTick = undefined;
    }
  }

  private report(error: unknown): void {
    if (!this.options.context.signal.aborted) this.options.context.log(message(error));
  }

  private async checkDue(startup: boolean) {
    const { store, context, triggers } = this.options;
    if (context.signal.aborted) return;
    if (!this.releaseSchedule) {
      const release = await store.tryAcquireSchedule();
      if (!release) {
        // A peer owns the schedule. Keep the unref'ed timer for takeover while
        // this daemon has clients, but do not keep a second daemon alive.
        this.release?.();
        this.release = undefined;
        return;
      }
      if (context.signal.aborted) return release();
      this.releaseSchedule = release;
      // A provider can trigger this check before we see a peer's first task.
      // A lease holder must keep polling even if its initial scan fails.
      this.ensureTimer();
    }
    const definitions = await this.scanSchedule();
    if (!definitions.length) {
      await this.refresh();
      return;
    }
    if (context.signal.aborted || !this.releaseSchedule) return;
    this.release ??= this.options.background.keepAlive();
    const providers = new Map(triggers.list().map((item) => [item.kind, item]));
    const groups = new Map<RegisteredAutomationTriggerContribution, EventDefinition[]>();
    const now = Date.now();
    for (const definition of definitions) {
      if (context.signal.aborted) return;
      if (this.running.has(definition.id)) continue;
      const { trigger } = definition;
      if (trigger.kind === "time") {
        if (
          shouldFireNow(
            trigger.schedule,
            definition.lastFiredAtUnixMs ?? definition.createdAtUnixMs,
            now,
          )
        ) {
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
    if (this.running.has(expected.id)) return undefined;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, context.signal]);
    this.running.set(expected.id, controller);
    let completion: Promise<AutomationRun | undefined> | undefined;
    let releaseRun: (() => Promise<void>) | undefined;
    const release = async () => {
      try {
        await releaseRun?.();
      } finally {
        this.running.delete(expected.id);
      }
    };
    try {
      const reservation = await store.startRun(expected, source, signal);
      if (!reservation) return undefined;
      releaseRun = reservation.release;
      const { definition, run } = reservation;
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
        await this.finish(definition, run, { status: "failed", error: message(error) });
        throw error;
      }
      completion = this.track(
        result
          .then((outcome) => this.finish(definition, run, outcome))
          .catch((error: unknown) => {
            this.report(error);
            return undefined;
          })
          .finally(release),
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
