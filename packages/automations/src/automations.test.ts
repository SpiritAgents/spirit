import assert from "node:assert/strict";
import { onTestFinished, test, vi } from "vitest";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  automationFilePath,
  createHostAutomationStore,
  type ValidatedAutomationCreateInput,
  mostRecentDueAt,
  normalizeAutomationTrigger,
  shouldFireNow,
} from "./automations.js";

async function createAutomation(overrides: Partial<ValidatedAutomationCreateInput> = {}) {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-automations-"));
  onTestFinished(() => rm(spiritDataDir, { recursive: true, force: true }));
  const store = createHostAutomationStore(spiritDataDir);
  const input: ValidatedAutomationCreateInput = {
    title: "Activity digest",
    overview: "Check for updates",
    trigger: { kind: "time", schedule: { kind: "hourly" } },
    workspaceRoot: spiritDataDir,
    modelRef: { providerId: "studio", name: "model-a" },
    approvalLevel: "default",
    ...overrides,
  };
  const created = await store.create(input);
  return { store, spiritDataDir, input, created };
}

test("store listings skip malformed files and reflect enablement and deletion", async () => {
  const { spiritDataDir, store, created } = await createAutomation({
    trigger: { kind: "time", schedule: { kind: "daily", hour: 20, minute: 0 } },
  });
  await writeFile(automationFilePath(spiritDataDir, "malformed"), "null");

  assert.deepEqual(
    (await store.scanSchedule()).definitions.map((item) => item.id),
    [created.id],
  );
  await store.update(created.id, { enabled: false, title: "Renamed" });
  assert.deepEqual((await store.scanSchedule()).definitions, []);
  const summaries = await store.listSummaries();
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0]?.title, "Renamed");
  assert.match(summaries[0]!.scheduleLabel, /20:00/);

  await store.delete(created.id);
  assert.deepEqual(await store.listSummaries(), []);
});

test("only running automation runs count as active", async () => {
  const { store, created } = await createAutomation({ approvalLevel: "bypass-approval" });
  const first = await store.startRun(created, { kind: "manual" });
  assert.ok(first);
  assert.deepEqual((await store.get(created.id))?.runs, [first.run]);
  assert.equal(await store.startRun(created, { kind: "manual" }), undefined);
  await store.updateRun(created.id, first.run.id, {
    status: "completed",
    completedAtUnixMs: Date.now(),
  });
  await first.release();
  const second = await store.startRun(created, { kind: "manual" });
  assert.ok(second);
  await store.updateRun(created.id, second.run.id, { status: "blocked" });
  await second.release();
  assert.deepEqual(
    (await store.get(created.id))?.runs.map((run) => run.status),
    ["completed", "blocked"],
  );
});

test("ids from a page cannot escape the automation store", async () => {
  const { store, spiritDataDir } = await createAutomation();
  const file = join(spiritDataDir, "config.json");
  await writeFile(file, "{}");
  await assert.rejects(store.delete("../config"), /Invalid automation ID/);
  assert.equal(await readFile(file, "utf8"), "{}");
});

test("daily schedules catch up missed runs once, including a wakeup after the due minute", () => {
  const schedule = { kind: "daily", hour: 8, minute: 30 } as const;
  const yesterday = Date.parse("2026-06-07T08:30:00");
  const due = Date.parse("2026-06-08T08:30:00");
  const wake = Date.parse("2026-06-08T09:12:00");

  assert.equal(mostRecentDueAt(schedule, due - 1), yesterday);
  assert.equal(mostRecentDueAt(schedule, wake), due);
  assert.equal(shouldFireNow(schedule, undefined, due), true);
  assert.equal(shouldFireNow(schedule, yesterday, due - 1), false);
  assert.equal(shouldFireNow(schedule, yesterday, due), true);
  assert.equal(shouldFireNow(schedule, due, due), false);
  assert.equal(shouldFireNow(schedule, due + 20_000, wake), false);
  assert.equal(shouldFireNow(schedule, yesterday, wake), true);
  assert.equal(shouldFireNow(schedule, wake, Date.parse("2026-06-08T18:00:00")), false);
});

test("hourly and weekly schedules catch up only the latest eligible slot", () => {
  const hourly = { kind: "hourly" } as const;
  const now = Date.parse("2026-06-08T10:07:00");
  const hour = Date.parse("2026-06-08T10:00:00");
  assert.equal(mostRecentDueAt(hourly, now), hour);
  assert.equal(shouldFireNow(hourly, hour - 1, now), true);
  assert.equal(shouldFireNow(hourly, hour, now), false);

  const weekly = { kind: "weekly", weekday: 1, hour: 9, minute: 0 } as const;
  const lastWeek = Date.parse("2026-06-01T09:00:00");
  const monday = Date.parse("2026-06-08T09:00:00");
  const tuesday = Date.parse("2026-06-09T09:00:00");
  assert.equal(mostRecentDueAt(weekly, monday - 1), lastWeek);
  assert.equal(mostRecentDueAt(weekly, tuesday), monday);
  assert.equal(shouldFireNow(weekly, lastWeek, now), true);
  assert.equal(shouldFireNow(weekly, now, tuesday), false);
});

test("daily and weekly due times use the target day's local clock across a DST gap", () => {
  vi.stubEnv("TZ", "America/New_York");
  try {
    const beforeGap = Date.parse("2026-03-08T01:45:00-05:00");
    const afterGap = Date.parse("2026-03-08T03:45:00-04:00");
    const daily = { kind: "daily" as const, hour: 2, minute: 30 };
    const weekly = { kind: "weekly" as const, weekday: 6 as const, hour: 2, minute: 30 };
    const saturday = Date.parse("2026-03-07T02:30:00-05:00");
    assert.equal(mostRecentDueAt(daily, beforeGap), saturday);
    assert.equal(mostRecentDueAt(weekly, afterGap), saturday);
    assert.equal(mostRecentDueAt(daily, afterGap), Date.parse("2026-03-08T03:30:00-04:00"));
  } finally {
    vi.unstubAllEnvs();
  }
});

test("concurrent ticks and a restart cannot consume one scheduled slot twice", async () => {
  const { spiritDataDir, store, created } = await createAutomation();
  const due = { kind: "schedule" as const, now: created.createdAtUnixMs + 3_600_000 };
  const reservations = await Promise.all(
    Array.from({ length: 10 }, () => store.startRun(created, due)),
  );
  assert.equal(reservations.filter(Boolean).length, 1);
  const loaded = createHostAutomationStore(spiritDataDir);
  const active = reservations.find(Boolean)!;
  await store.updateRun(created.id, active.run.id, { status: "completed" });
  await active.release();
  assert.equal(await loaded.startRun(created, due), undefined);
  assert.equal((await loaded.get(created.id))?.runs.length, 1);
});

const kind = "extension:personal/demo/activity";
const extensionTrigger = { kind, config: {}, label: "Spirit activity" } as const;

test("startup recovery skips a live owner and fails abandoned work after it exits", async () => {
  const { store, created, spiritDataDir } = await createAutomation();
  const peer = createHostAutomationStore(spiritDataDir);
  const reservation = await store.startRun(created, { kind: "manual" });
  assert.ok(reservation);
  try {
    assert.equal((await peer.scanSchedule()).recovered, false);
    assert.deepEqual((await peer.get(created.id))?.runs, [reservation.run]);
    assert.equal(await peer.startRun(created, { kind: "manual" }), undefined);
  } finally {
    await reservation.release();
  }
  assert.equal((await peer.scanSchedule()).recovered, true);
  assert.equal((await peer.get(created.id))?.runs[0]?.status, "failed");
});

test("an event task needs a provider event before it can reserve a session", async () => {
  const { store, created } = await createAutomation({ trigger: extensionTrigger });
  await assert.rejects(store.startRun(created, { kind: "manual" }), /requires an event/);
  assert.deepEqual((await store.get(created.id))?.runs, []);
});

test("only provider updates set trigger state and only config changes reset it", async () => {
  assert.equal(normalizeAutomationTrigger({ ...extensionTrigger, label: "" }), undefined);
  const trigger = {
    ...extensionTrigger,
    config: {
      repository: "spirit",
      options: { events: ["created"], nested: { first: 1, second: 2 } },
    },
    state: { injected: true },
  };
  const { store, created } = await createAutomation({ trigger });
  assert.equal((await store.listSummaries())[0]?.scheduleLabel, trigger.label);
  assert.equal("state" in created.trigger, false);

  const polled = await store.recordPoll(created, { checkpoint: { cursor: 4 } });
  assert.ok(polled);
  await store.recordPoll(polled.definition, { error: "temporary failure" });
  const renamed = await store.update(created.id, { title: "Renamed" });
  assert.equal(renamed.trigger.kind, kind);
  assert.deepEqual(renamed.trigger.state, { cursor: 4 });
  assert.equal(renamed.triggerError, "temporary failure");

  const reordered = await store.update(created.id, {
    trigger: {
      ...trigger,
      config: {
        options: { nested: { second: 2, first: 1 }, events: ["created"] },
        repository: "spirit",
      },
    },
  });
  assert.equal(reordered.trigger.kind, kind);
  assert.deepEqual(reordered.trigger.state, { cursor: 4 });

  const changed = await store.update(created.id, {
    trigger: { ...trigger, config: { cursor: 5 } },
  });
  assert.equal("state" in changed.trigger, false);
  assert.equal(changed.triggerError, undefined);
});

test("event consumption atomically stores the run and checkpoint and dedupes after reload", async () => {
  const { spiritDataDir, store, created } = await createAutomation({ trigger: extensionTrigger });
  const source = { kind: "event" as const, eventId: "event-1", checkpoint: { cursor: 1 } };
  const first = await store.startRun(created, source);
  assert.ok(first);
  assert.equal(first.run.triggerEventId, "event-1");
  const afterFirst = await store.get(created.id);
  assert.deepEqual(first.run, afterFirst?.runs[0]);
  assert.equal(afterFirst?.definition.trigger.kind, kind);
  assert.deepEqual(afterFirst.definition.trigger.state, { cursor: 1 });
  await store.updateRun(created.id, first.run.id, { status: "completed" });
  await first.release();
  const reloaded = createHostAutomationStore(spiritDataDir);
  assert.equal(await reloaded.startRun(afterFirst.definition, source), undefined);
  assert.equal((await reloaded.get(created.id))?.runs.length, 1);
});

test("a late provider response cannot overwrite a changed trigger or run a paused task", async () => {
  const { store, created } = await createAutomation({ trigger: extensionTrigger });
  const changed = await store.update(created.id, {
    trigger: { ...extensionTrigger, config: { key: "updated" } },
  });
  const source = { kind: "event" as const, eventId: "event-1", checkpoint: { cursor: 1 } };
  assert.equal(await store.recordPoll(created, source), undefined);
  assert.equal(await store.startRun(created, source), undefined);
  await store.toggle(changed.id, false);
  assert.equal(await store.startRun(changed, source), undefined);
  assert.equal((await store.get(created.id))?.runs.length, 0);
});

test("effort survives unrelated updates and resets when switching models without an effort", async () => {
  const { store, spiritDataDir, input, created } = await createAutomation({ effort: "high" });
  const reloaded = createHostAutomationStore(spiritDataDir);
  const readEffort = async () => (await reloaded.get(created.id))?.definition.effort;
  assert.equal(await readEffort(), "high");
  await reloaded.update(created.id, { title: "Renamed" });
  assert.equal(await readEffort(), "high");

  for (const effort of ["low", "default"] as const) {
    await reloaded.update(created.id, { effort });
    assert.equal(await readEffort(), effort);
  }
  await reloaded.update(created.id, { modelRef: { providerId: "studio", name: "model-b" } });
  assert.equal(await readEffort(), undefined);
  await reloaded.update(created.id, {
    modelRef: { providerId: "studio", name: "model-c" },
    effort: "xhigh",
  });
  assert.equal(await readEffort(), "xhigh");

  const invalid = { effort: "invalid" as never };
  await assert.rejects(() => store.create({ ...input, ...invalid }), /valid effort token/);
  await assert.rejects(() => store.update(created.id, invalid), /valid effort token/);
});

test("two concurrent toggles flip the persisted state twice without losing other edits", async () => {
  const { store, created } = await createAutomation();
  const [first, second] = await Promise.all([
    store.toggle(created.id),
    store.toggle(created.id),
    store.update(created.id, { title: "New title" }),
  ]);
  assert.equal(first.enabled, false);
  assert.equal(second.enabled, true);
  const saved = await store.get(created.id);
  assert.equal(saved?.definition.enabled, true);
  assert.equal(saved?.definition.title, "New title");
});

test("concurrent summary scans report latest run timestamps and recover abandoned runs without pruning history", async () => {
  const { spiritDataDir, store, created } = await createAutomation({
    trigger: extensionTrigger,
  });
  const second = await store.create({
    title: "Second digest",
    overview: "Also check updates",
    trigger: { kind: "time", schedule: { kind: "hourly" } },
    workspaceRoot: spiritDataDir,
    modelRef: { providerId: "studio", name: "model-a" },
    approvalLevel: "default",
  });

  const base = 1_700_000_000_000;
  const totalSeeded = 145;
  const seededRuns = Array.from({ length: totalSeeded }, (_, index) => ({
    id: `run-${index}`,
    automationId: created.id,
    sessionId: `sess-${index}`,
    status: index === 3 ? ("running" as const) : ("completed" as const),
    startedAtUnixMs: base + index * 1_000,
    ...(index === 3 ? {} : { completedAtUnixMs: base + index * 1_000 + 500 }),
    triggerEventId: `evt-${index}`,
  }));
  // Make an earlier index carry the highest timestamp to verify O(R) max scan regardless of order.
  seededRuns[10]!.startedAtUnixMs = base + 999_000;
  await writeFile(
    automationFilePath(spiritDataDir, created.id),
    JSON.stringify({ version: 1, definition: created, runs: seededRuns }, null, 2),
    "utf8",
  );

  const summariesBefore = await store.listSummaries();
  const createdSummaryBefore = summariesBefore.find((item) => item.id === created.id);
  assert.equal(createdSummaryBefore?.lastRunAtUnixMs, base + 999_000);
  assert.equal(summariesBefore.length, 2);

  // scanSchedule recovers the abandoned running run while preserving all historical runs.
  const scan = await store.scanSchedule();
  assert.equal(scan.recovered, true);
  assert.deepEqual(scan.definitions.map((def) => def.id).sort(), [created.id, second.id].sort());

  const afterRecovery = await store.get(created.id);
  assert.ok(afterRecovery);
  assert.equal(afterRecovery.runs.length, totalSeeded);
  assert.equal(
    afterRecovery.runs.some((run) => run.status === "running"),
    false,
  );
  assert.equal(afterRecovery.runs[3]?.status, "failed");

  const replayed = await store.startRun(afterRecovery.definition, {
    kind: "event",
    eventId: "evt-0",
    checkpoint: { cursor: 0 },
  });
  assert.equal(replayed, undefined);
});
