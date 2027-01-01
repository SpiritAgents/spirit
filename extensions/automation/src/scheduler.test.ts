import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";

import {
  createHostAutomationStore,
  type AutomationTriggerPollResult,
  type HostAutomationStore,
  type RegisteredAutomationTriggerContribution,
} from "@spiritagent/automations";
import type {
  SpiritBackgroundSessionRequest,
  SpiritBackgroundSessionResult,
  SpiritNotification,
} from "@spiritagent/extension-sdk";

import { AutomationScheduler, MAX_TIMER_DELAY_MS, nextTimeScheduleDueAtMs } from "./scheduler.js";
import { createTasks } from "./tasks.js";
import type { TriggerRegistry } from "./triggers/index.js";

const kind = "extension:personal/demo/activity";
const contribution: RegisteredAutomationTriggerContribution = {
  kind,
  extensionId: "personal/demo",
  contributionId: "activity",
  id: "activity",
  name: "Activity",
  description: "Project activity",
  icon: { type: "spirit", name: "clock" },
  inputSchema: { type: "object" },
};

function event(n: number) {
  return {
    id: `event-${n}`,
    summary: `Update ${n}`,
    context: { item: n },
    checkpoint: { cursor: n },
  };
}

const completed = () =>
  Promise.resolve<SpiritBackgroundSessionResult>({ status: "completed", finalReply: "**Done**" });

async function fixture(options: { time?: boolean; pollTimeoutMs?: number } = {}) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "scheduler-"));
  const store = createHostAutomationStore(workspaceRoot);
  const task = await store.create({
    title: "Review",
    overview: "Summarize activity.",
    workspaceRoot,
    modelRef: { providerId: "fixture", name: "model" },
    effort: "high",
    approvalLevel: "default",
    trigger: options.time
      ? { kind: "time", schedule: { kind: "hourly" } }
      : { kind, label: "Activity", config: {} },
  });
  const controller = new AbortController();
  const registration = new AbortController();
  const start = vi.fn(async (_request: SpiritBackgroundSessionRequest) => ({
    result: completed(),
  }));
  const poll = vi.fn<TriggerRegistry["poll"]>();
  const list = vi.fn(() => [contribution]);
  const notify = vi.fn(async (_notice: SpiritNotification) => true);
  const release = vi.fn();
  const keepAlive = vi.fn(() => release);
  const changed = vi.fn();
  const scheduler = new AutomationScheduler({
    store,
    background: { start, keepAlive },
    triggers: { poll, list, registrationSignal: () => registration.signal },
    context: { signal: controller.signal, locale: "en-US", log: vi.fn() },
    changed,
    notify,
    pollTimeoutMs: options.pollTimeoutMs,
  });
  const tick = async (result: Omit<AutomationTriggerPollResult, "automationId">) => {
    poll.mockResolvedValueOnce({ results: [{ automationId: task.id, ...result }] });
    await scheduler.tick();
  };
  const saved = async () => (await store.get(task.id))!;
  onTestFinished(async () => {
    controller.abort();
    await scheduler.dispose();
    await rm(workspaceRoot, { recursive: true, force: true });
  });
  return {
    controller,
    registration,
    store,
    task,
    scheduler,
    start,
    poll,
    list,
    notify,
    keepAlive,
    release,
    changed,
    tick,
    saved,
  };
}

test("the first poll establishes a baseline and repeat deliveries do not hide later events", async () => {
  const f = await fixture();
  await f.tick({ checkpoint: { cursor: 0 }, events: [event(0)] });
  expect(f.start).not.toHaveBeenCalled();
  await f.tick({ events: [event(1)] });
  await expect.poll(async () => (await f.saved()).runs[0]?.status).toEqual("completed");
  await f.tick({ events: [event(1), event(2)] });
  await expect.poll(async () => (await f.saved()).runs[1]?.status).toEqual("completed");
  const saved = await f.saved();
  expect(saved.runs.map((run) => run.triggerEventId)).toEqual(["event-1", "event-2"]);
  expect(saved.definition.trigger).toMatchObject({ state: { cursor: 2 } });
  expect(f.start).toHaveBeenCalledTimes(2);
  expect(f.start.mock.calls[0][0]).toMatchObject({
    effort: "high",
    sessionKind: "automation",
    modelRef: f.task.modelRef,
    displayPrompt: f.task.overview,
    prompt: expect.stringContaining('Event: Update 1 {"item":1}'),
  });
  expect(f.notify).toHaveBeenLastCalledWith(
    expect.objectContaining({
      title: f.task.title,
      body: "Done",
      sessionId: saved.runs[1].sessionId,
    }),
  );
});

test("a blocked run stops its batch and consumes only its own event", async () => {
  const f = await fixture();
  await f.tick({ checkpoint: { cursor: 0 } });
  f.start.mockResolvedValueOnce({ result: Promise.resolve({ status: "blocked" }) });
  await f.tick({ events: [event(1), event(2)] });
  await expect.poll(async () => (await f.saved()).runs[0]?.status).toBe("blocked");
  expect((await f.saved()).definition.trigger).toMatchObject({ state: { cursor: 1 } });
  expect(f.start).toHaveBeenCalledOnce();
});

test("concurrent ticks share a poll and a paused task ignores late events", async () => {
  const f = await fixture();
  await f.tick({ checkpoint: { cursor: 0 } });
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  f.poll.mockImplementationOnce(async () => {
    entered.resolve();
    await gate.promise;
    return { results: [{ automationId: f.task.id, events: [event(1)] }] };
  });
  const ticks = [f.scheduler.tick(), f.scheduler.tick()];
  await entered.promise;
  await f.store.toggle(f.task.id, false);
  gate.resolve();
  await Promise.all(ticks);
  expect(f.poll).toHaveBeenCalledTimes(2);
  expect((await f.saved()).definition.trigger).toMatchObject({ state: { cursor: 0 } });
  expect(f.start).not.toHaveBeenCalled();
});

test("provider changes during a poll establish a fresh baseline without waiting a minute", async () => {
  const f = await fixture();
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  f.poll
    .mockImplementationOnce(async () => {
      entered.resolve();
      await gate.promise;
      return { results: [{ automationId: f.task.id, checkpoint: { cursor: 1 } }] };
    })
    .mockResolvedValueOnce({ results: [{ automationId: f.task.id, checkpoint: { cursor: 2 } }] });
  const initial = f.scheduler.tick();
  await entered.promise;
  const changes = [f.scheduler.tick(true), f.scheduler.tick(true)];
  gate.resolve();
  await Promise.all([initial, ...changes]);
  expect(f.poll).toHaveBeenCalledTimes(2);
  expect((await f.saved()).definition.trigger).toMatchObject({ state: { cursor: 2 } });
  expect(f.start).not.toHaveBeenCalled();
});

test("provider errors notify once while away and can notify again after recovery", async () => {
  const f = await fixture();
  f.list.mockReturnValue([]);
  f.notify.mockResolvedValueOnce(false);
  await f.scheduler.tick();
  await f.scheduler.tick();
  await f.scheduler.tick();
  expect(f.notify).toHaveBeenCalledTimes(2);
  expect(f.notify.mock.calls[0][0].page).toEqual({
    contributionId: "automations",
    route: f.task.id,
  });
  expect(f.changed).toHaveBeenCalledOnce();
  expect((await f.saved()).definition.triggerError).toMatch(/unavailable/);
  f.list.mockReturnValue([contribution]);
  await f.tick({ checkpoint: { cursor: 3 } });
  expect((await f.saved()).definition.triggerError).toBeUndefined();
  f.list.mockReturnValue([]);
  await f.scheduler.tick();
  expect(f.notify).toHaveBeenCalledTimes(3);
  expect((await f.saved()).definition.enabled).toBe(true);
});

test("a provider that resolves on timeout cannot commit a late checkpoint", async () => {
  const f = await fixture({ pollTimeoutMs: 10 });
  f.poll.mockImplementationOnce(
    ({ signal }) =>
      new Promise((resolve) => {
        signal.addEventListener(
          "abort",
          () => resolve({ results: [{ automationId: f.task.id, checkpoint: { cursor: 99 } }] }),
          { once: true },
        );
      }),
  );
  await f.scheduler.tick();
  const { definition } = await f.saved();
  expect(definition.triggerError).toMatch(/timed out/);
  expect(definition.trigger).toEqual(f.task.trigger);
});

test("removing a provider cancels its unfinished poll without recording an error", async () => {
  const f = await fixture();
  f.poll.mockImplementationOnce(async ({ signal }) => {
    f.registration.abort();
    signal.throwIfAborted();
    return { results: [] };
  });
  await f.scheduler.tick();
  expect((await f.saved()).definition).toEqual(f.task);
  expect(f.notify).not.toHaveBeenCalled();
});

test("recovery fails interrupted runs and keeps the daemon only while work is enabled", async () => {
  const f = await fixture({ time: true });
  const interrupted = await f.store.startRun(f.task, { kind: "manual" });
  await interrupted!.release();
  await f.scheduler.initialize();
  await f.scheduler.refresh();
  expect((await f.saved()).runs[0]).toMatchObject({
    status: "failed",
    completedAtUnixMs: expect.any(Number),
  });
  expect(f.keepAlive).toHaveBeenCalledOnce();
  await f.store.toggle(f.task.id, false);
  await f.scheduler.refresh();
  expect(f.release).toHaveBeenCalledOnce();
});

test("the active scheduler recovers a peer run abandoned between ticks", async () => {
  const f = await fixture({ time: true });
  await f.scheduler.tick();
  const peer = createHostAutomationStore(f.task.workspaceRoot);
  const reservation = await peer.startRun(f.task, { kind: "manual" });
  try {
    await f.scheduler.tick();
    expect((await f.saved()).runs[0]?.status).toBe("running");
  } finally {
    await reservation!.release();
  }
  await f.scheduler.tick();
  expect((await f.saved()).runs[0]?.status).toBe("failed");
  expect(f.changed).toHaveBeenCalledOnce();
  await f.scheduler.run(f.task);
  expect(f.start).toHaveBeenCalledOnce();
});

test("a provider change can take over scheduling after a peer adds the first task", async () => {
  const f = await fixture();
  await f.store.delete(f.task.id);
  await f.scheduler.initialize();
  expect(f.keepAlive).not.toHaveBeenCalled();
  const peer = createHostAutomationStore(f.task.workspaceRoot);
  const task = await peer.create(f.task);
  f.poll.mockResolvedValue({
    results: [{ automationId: task.id, checkpoint: { cursor: 1 } }],
  });

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await f.scheduler.tick(true);
    expect(f.poll).toHaveBeenCalledOnce();
    expect(await peer.tryAcquireSchedule()).toBeUndefined();
    vi.advanceTimersByTime(60_000);
    await vi.waitFor(() => expect(f.poll).toHaveBeenCalledTimes(2));
    expect(f.keepAlive).toHaveBeenCalledOnce();
  } finally {
    f.controller.abort();
    await f.scheduler.dispose();
    vi.useRealTimers();
  }
});

function holdRunCleanup(store: HostAutomationStore, after: "history write" | "lease removal") {
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const pause = () => {
    entered.resolve();
    return gate.promise;
  };
  if (after === "history write") {
    const update = store.updateRun.bind(store);
    vi.spyOn(store, "updateRun").mockImplementationOnce(async (...args) => {
      const saved = await update(...args);
      await pause();
      return saved;
    });
  } else {
    const start = store.startRun.bind(store);
    vi.spyOn(store, "startRun").mockImplementationOnce(async (...args) => {
      const reservation = await start(...args);
      if (!reservation) return undefined;
      return {
        ...reservation,
        async release() {
          await reservation.release();
          await pause();
        },
      };
    });
  }
  return { entered: entered.promise, resume: gate.resolve, fail: gate.reject };
}

test.each(["history write", "lease removal"] as const)(
  "a manual rerun waits for cleanup after the previous %s",
  async (after) => {
    const f = await fixture({ time: true });
    const cleanup = holdRunCleanup(f.store, after);
    const result = Promise.withResolvers<SpiritBackgroundSessionResult>();
    f.start.mockResolvedValueOnce({ result: result.promise });
    const first = await f.scheduler.run(f.task);
    try {
      await expect(f.scheduler.run(f.task)).rejects.toThrow(/already has an active run/);
      result.resolve(completed());
      await cleanup.entered;
      expect((await f.saved()).runs).toMatchObject([{ id: first.runId, status: "completed" }]);
      const rerun = f.scheduler.run(f.task);
      const duplicate = f.scheduler.run(f.task);
      cleanup.resume();
      const [second] = await Promise.all([
        rerun,
        expect(duplicate).rejects.toThrow(/already has an active run/),
      ]);
      await f.scheduler.dispose();
      expect((await f.saved()).runs).toMatchObject([
        { id: first.runId, status: "completed" },
        { id: second.runId, status: "completed" },
      ]);
      expect(second.runId).not.toBe(first.runId);
      expect(f.start).toHaveBeenCalledTimes(2);
    } finally {
      result.resolve(completed());
      cleanup.resume();
    }
  },
);

test("a waiting manual rerun cannot take a lease acquired by a peer during cleanup", async () => {
  const f = await fixture({ time: true });
  const cleanup = holdRunCleanup(f.store, "lease removal");
  await f.scheduler.run(f.task);
  await cleanup.entered;
  const rerun = expect(f.scheduler.run(f.task)).rejects.toThrow(/already has an active run/);
  const peer = createHostAutomationStore(f.task.workspaceRoot);
  const reservation = await peer.startRun(f.task, { kind: "manual" });
  try {
    cleanup.resume();
    await rerun;
    expect(f.start).toHaveBeenCalledOnce();
    expect((await f.saved()).runs).toMatchObject([
      { status: "completed" },
      { id: reservation!.run.id, status: "running" },
    ]);
  } finally {
    cleanup.resume();
    await reservation?.release();
  }
});

test("a manual rerun reports a cleanup failure and a later request can recover", async () => {
  const f = await fixture({ time: true });
  const cleanup = holdRunCleanup(f.store, "lease removal");
  await f.scheduler.run(f.task);
  await cleanup.entered;
  const rerun = f.scheduler.run(f.task);
  const error = new Error("Failed to close the lease");
  cleanup.fail(error);
  await expect(rerun).rejects.toBe(error);
  expect(f.start).toHaveBeenCalledOnce();
  await f.scheduler.run(f.task);
  expect(f.start).toHaveBeenCalledTimes(2);
});

test("shutdown prevents a manual rerun from starting after cleanup", async () => {
  const f = await fixture({ time: true });
  const cleanup = holdRunCleanup(f.store, "history write");
  await f.scheduler.run(f.task);
  await cleanup.entered;
  const rerun = f.scheduler.run(f.task);
  const shutdown = f.scheduler.dispose();
  cleanup.resume();
  await expect(rerun).rejects.toThrow(/already has an active run/);
  await shutdown;
  expect(f.start).toHaveBeenCalledOnce();
});

test("a paused task can run manually after a live peer exits without finishing", async () => {
  const f = await fixture({ time: true });
  const paused = await f.store.toggle(f.task.id, false);
  const peer = createHostAutomationStore(f.task.workspaceRoot);
  const reservation = await peer.startRun(paused, { kind: "manual" });
  try {
    await f.scheduler.initialize();
    expect(f.keepAlive).not.toHaveBeenCalled();
    await expect(f.scheduler.run(paused)).rejects.toThrow(/already has an active run/);
    expect((await f.saved()).runs[0]?.status).toBe("running");
  } finally {
    await reservation!.release();
  }

  const run = await f.scheduler.run(paused);
  await f.scheduler.dispose();
  const saved = await f.saved();
  expect(saved.definition.enabled).toBe(false);
  expect(saved.runs).toMatchObject([
    { status: "failed", completedAtUnixMs: expect.any(Number) },
    { status: "completed", id: run.runId },
  ]);
});

test("a peer cannot take over live work, but acquires the schedule after shutdown", async () => {
  const f = await fixture();
  await f.tick({ checkpoint: { cursor: 1 } });
  const peerControl = new AbortController();
  const peerPoll = vi.fn<TriggerRegistry["poll"]>().mockResolvedValue({
    results: [{ automationId: f.task.id, checkpoint: { cursor: 2 } }],
  });
  const peerRelease = vi.fn();
  const peer = new AutomationScheduler({
    store: createHostAutomationStore(f.task.workspaceRoot),
    background: { start: f.start, keepAlive: () => peerRelease },
    triggers: { list: f.list, poll: peerPoll, registrationSignal: () => f.registration.signal },
    context: { signal: peerControl.signal, locale: "en-US", log: vi.fn() },
    changed: f.changed,
    notify: f.notify,
  });
  try {
    await peer.initialize();
    await peer.tick();
    expect(peerPoll).not.toHaveBeenCalled();
    expect(peerRelease).toHaveBeenCalledOnce();
    f.controller.abort();
    await f.scheduler.dispose();
    await peer.tick();
    expect(peerPoll).toHaveBeenCalledOnce();
    expect((await f.saved()).definition.trigger).toMatchObject({ state: { cursor: 2 } });
  } finally {
    peerControl.abort();
    await peer.dispose();
  }
});

test("new and reconfigured event tasks have a baseline when the task API returns", async () => {
  const f = await fixture();
  const tasks = createTasks(
    f.store,
    {
      validate: async ({ config }) => ({ kind, config, label: "Activity" }),
    },
    f.scheduler,
    f.controller.signal,
    f.changed,
  );
  let cursor = 1;
  f.poll.mockImplementation(async ({ triggers }) => ({
    results: triggers.map(({ automationId }) => ({
      automationId,
      checkpoint: { cursor: cursor++ },
    })),
  }));
  const created = await tasks.api.create({
    ...f.task,
    title: "Follow changes",
    trigger: { kind, config: { scope: "recent" } },
  });
  expect(created.trigger).toMatchObject({ state: { cursor: 1 } });
  await tasks.api.toggle(created.id, false);
  await tasks.api.toggle(created.id, true);
  const updated = await tasks.api.update(created.id, {
    trigger: { kind, config: { scope: "all" } },
  });
  expect(updated.trigger).toMatchObject({ state: { cursor: 2 } });
  expect(f.poll).toHaveBeenCalledTimes(2);
  expect(f.start).not.toHaveBeenCalled();
});

test("a delayed notification neither blocks other polls nor suppresses a later error", async () => {
  const f = await fixture();
  const receipt = Promise.withResolvers<boolean>();
  f.list.mockReturnValue([]);
  f.notify.mockReturnValueOnce(receipt.promise);
  await f.scheduler.tick();
  await f.scheduler.tick();
  expect(f.notify).toHaveBeenCalledOnce();
  f.list.mockReturnValue([contribution]);
  await f.tick({ checkpoint: { cursor: 3 } });
  f.list.mockReturnValue([]);
  await f.scheduler.tick();
  receipt.resolve(false);
  await f.scheduler.tick();
  expect(f.notify).toHaveBeenCalledTimes(2);
});

test("deactivation drains an active run and suppresses notifications", async () => {
  const f = await fixture({ time: true });
  f.start.mockImplementationOnce(async ({ signal }) => ({
    result: new Promise<SpiritBackgroundSessionResult>((resolve) => {
      signal?.addEventListener("abort", () => resolve({ status: "failed", error: "Cancelled." }), {
        once: true,
      });
    }),
  }));
  await f.scheduler.run(f.task);
  f.controller.abort();
  await f.scheduler.dispose();
  expect((await f.saved()).runs[0].status).toBe("failed");
  expect(f.notify).not.toHaveBeenCalled();
});

test("nextTimeScheduleDueAtMs computes exact next hourly, daily, and weekly boundaries", () => {
  const base = new Date(2026, 5, 10, 10, 15, 30, 0).getTime(); // Wed June 10, 2026 10:15:30
  expect(nextTimeScheduleDueAtMs({ kind: "hourly" }, base, base)).toBe(
    new Date(2026, 5, 10, 11, 0, 0, 0).getTime(),
  );
  // Overdue schedule returns nowMs immediately.
  const twoHoursAgo = base - 2 * 3_600_000;
  expect(nextTimeScheduleDueAtMs({ kind: "hourly" }, twoHoursAgo, base)).toBe(base);

  // Daily schedule later today vs tomorrow.
  expect(nextTimeScheduleDueAtMs({ kind: "daily", hour: 18, minute: 30 }, base, base)).toBe(
    new Date(2026, 5, 10, 18, 30, 0, 0).getTime(),
  );
  expect(nextTimeScheduleDueAtMs({ kind: "daily", hour: 9, minute: 0 }, base, base)).toBe(
    new Date(2026, 5, 11, 9, 0, 0, 0).getTime(),
  );

  // Weekly schedule on Friday (5) vs earlier today (Wednesday = 3).
  expect(
    nextTimeScheduleDueAtMs({ kind: "weekly", weekday: 5, hour: 8, minute: 0 }, base, base),
  ).toBe(new Date(2026, 5, 12, 8, 0, 0, 0).getTime());
  expect(
    nextTimeScheduleDueAtMs({ kind: "weekly", weekday: 3, hour: 9, minute: 0 }, base, base),
  ).toBe(new Date(2026, 5, 17, 9, 0, 0, 0).getTime());
});

test("time-only schedules avoid idle 60s disk scans and reschedule on config updates", async () => {
  const startNow = new Date(2026, 5, 10, 10, 0, 0, 0);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: startNow });
  try {
    const f = await fixture({ time: true });
    await f.store.update(f.task.id, {
      trigger: { kind: "time", schedule: { kind: "daily", hour: 22, minute: 0 } },
    });
    const scanSpy = vi.spyOn(f.store, "scanSchedule");

    await f.scheduler.initialize();
    await f.scheduler.tick();
    scanSpy.mockClear();

    // Advance 6 hours before the 22:00 due time — zero disk scans should occur.
    await vi.advanceTimersByTimeAsync(6 * 3_600_000);
    expect(scanSpy).not.toHaveBeenCalled();
    expect(f.start).not.toHaveBeenCalled();

    // Update the schedule to 16:05 (5 minutes from simulated 16:00) and refresh.
    await f.store.update(f.task.id, {
      trigger: { kind: "time", schedule: { kind: "daily", hour: 16, minute: 5 } },
    });
    await f.scheduler.refresh();
    scanSpy.mockClear();

    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(scanSpy).not.toHaveBeenCalled();
    expect(f.start).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(f.start).toHaveBeenCalledOnce());
  } finally {
    vi.useRealTimers();
  }
});

test("long timer delays exceeding MAX_TIMER_DELAY_MS chunk safely without premature disk scans", async () => {
  const startNow = new Date(2026, 5, 10, 10, 0, 0, 0).getTime();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: startNow });
  try {
    const f = await fixture({ time: true });
    await f.store.update(f.task.id, {
      trigger: { kind: "time", schedule: { kind: "daily", hour: 22, minute: 0 } },
    });
    const scanSpy = vi.spyOn(f.store, "scanSchedule");
    await f.scheduler.initialize();
    await f.scheduler.tick();
    scanSpy.mockClear();

    // Force an internal target > MAX_TIMER_DELAY_MS away and verify intermediate wakeup does not scan.
    const longTarget = Date.now() + MAX_TIMER_DELAY_MS + 60_000;
    (f.scheduler as unknown as { armTimerFor(ms: number): void }).armTimerFor(longTarget);

    await vi.advanceTimersByTimeAsync(MAX_TIMER_DELAY_MS);
    expect(scanSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(scanSpy).toHaveBeenCalledOnce());
  } finally {
    vi.useRealTimers();
  }
});

test("transient scanSchedule error arms a recovery timer instead of halting the scheduler", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const f = await fixture();
    await f.tick({ checkpoint: { cursor: 1 } });

    const origScan = f.store.scanSchedule.bind(f.store);
    const scanSpy = vi
      .spyOn(f.store, "scanSchedule")
      .mockRejectedValueOnce(new Error("transient disk error"))
      .mockImplementation(origScan);

    // Trigger timer callback -> scanSchedule throws once -> recovery timer must re-arm.
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(scanSpy).toHaveBeenCalledTimes(1));

    f.poll.mockResolvedValueOnce({
      results: [{ automationId: f.task.id, checkpoint: { cursor: 2 } }],
    });
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(f.poll).toHaveBeenCalledTimes(2));
  } finally {
    vi.useRealTimers();
  }
});

test("checkDue does not clobber a newer refresh schedule with stale definitions", async () => {
  const startNow = new Date(2026, 5, 10, 10, 0, 0, 0);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: startNow });
  try {
    const f = await fixture();
    await f.tick({ checkpoint: { cursor: 0 } });

    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    f.poll.mockImplementationOnce(async () => {
      entered.resolve();
      await gate.promise;
      return { results: [{ automationId: f.task.id, checkpoint: { cursor: 1 } }] };
    });

    const inFlightTick = f.scheduler.tick();
    await entered.promise;

    // While checkDue is mid-poll, switch the automation to a time schedule due in 5 minutes and refresh.
    await f.store.update(f.task.id, {
      trigger: { kind: "time", schedule: { kind: "daily", hour: 10, minute: 5 } },
    });
    await f.scheduler.refresh();

    // Now finish the stale poll; it must not overwrite the 10:05 schedule with stale event polling.
    gate.resolve();
    await inFlightTick;

    const scanSpy = vi.spyOn(f.store, "scanSchedule");
    // Advancing 60s must NOT poll (we only have a 10:05 time schedule now).
    await vi.advanceTimersByTimeAsync(60_000);
    expect(scanSpy).not.toHaveBeenCalled();

    // Advancing the remaining 4 minutes fires the 10:05 time schedule.
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    await vi.waitFor(() => expect(f.start).toHaveBeenCalledOnce());
  } finally {
    vi.useRealTimers();
  }
});

test("standby peer keeps 60s takeover timer without keepAlive across refresh()", async () => {
  const startNow = new Date(2026, 5, 10, 10, 0, 0, 0);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: startNow });
  try {
    const f = await fixture({ time: true });
    await f.store.update(f.task.id, {
      trigger: { kind: "time", schedule: { kind: "daily", hour: 22, minute: 0 } },
    });
    await f.scheduler.tick();

    const peerControl = new AbortController();
    const peerRelease = vi.fn();
    const peerKeepAlive = vi.fn(() => peerRelease);
    const peer = new AutomationScheduler({
      store: createHostAutomationStore(f.task.workspaceRoot),
      background: { start: f.start, keepAlive: peerKeepAlive },
      triggers: { list: f.list, poll: f.poll, registrationSignal: () => f.registration.signal },
      context: { signal: peerControl.signal, locale: "en-US", log: vi.fn() },
      changed: f.changed,
      notify: f.notify,
    });
    try {
      await peer.tick(); // fails to acquire lease -> enters standby
      peerKeepAlive.mockClear();

      // refresh() on standby peer must not acquire keepAlive or push takeover timer out to 22:00.
      await peer.refresh();
      expect(peerKeepAlive).not.toHaveBeenCalled();

      // Release primary lease, then advance 60s — standby peer must take over promptly.
      f.controller.abort();
      await f.scheduler.dispose();
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.waitFor(() => expect(peerKeepAlive).toHaveBeenCalledOnce());
    } finally {
      peerControl.abort();
      await peer.dispose();
    }
  } finally {
    vi.useRealTimers();
  }
});
