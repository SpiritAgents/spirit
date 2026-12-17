import assert from "node:assert/strict";
import { onTestFinished, test, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  automationFilePath,
  createHostAutomationStore,
  type HostAutomationCreateInput,
  mostRecentDueAt,
  normalizeAutomationTrigger,
  shouldFireNow,
} from "./automations.js";

async function createAutomation(overrides: Partial<HostAutomationCreateInput> = {}) {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-automations-"));
  onTestFinished(() => rm(spiritDataDir, { recursive: true, force: true }));
  const store = createHostAutomationStore(spiritDataDir);
  const input: HostAutomationCreateInput = {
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
    (await store.listEnabledDefinitions()).map((item) => item.id),
    [created.id],
  );
  await store.update(created.id, { enabled: false, title: "Renamed" });
  assert.deepEqual(await store.listEnabledDefinitions(), []);
  const summaries = await store.listSummaries();
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0]?.title, "Renamed");
  assert.match(summaries[0]!.scheduleLabel, /20:00/);

  await store.delete(created.id);
  assert.deepEqual(await store.listSummaries(), []);
});

test("only running automation runs count as active", async () => {
  const { store, created } = await createAutomation({ approvalLevel: "bypass-approval" });
  const run = await store.addRun(created.id, {
    id: "run-1",
    automationId: created.id,
    sessionId: "/tmp/session.json",
    status: "running",
    startedAtUnixMs: Date.now(),
  });
  assert.equal((await store.getActiveRun(created.id))?.id, run.id);

  await store.updateRun(created.id, run.id, {
    status: "completed",
    completedAtUnixMs: Date.now(),
  });
  assert.equal(await store.getActiveRun(created.id), undefined);

  await store.addRun(created.id, {
    id: "run-2",
    automationId: created.id,
    sessionId: "/tmp/session-2.json",
    status: "blocked",
    startedAtUnixMs: Date.now(),
  });
  assert.equal(await store.getActiveRun(created.id), undefined);

  const loaded = await store.get(created.id);
  assert.equal(loaded?.runs[0]?.status, "completed");
  assert.equal(loaded?.runs[1]?.status, "blocked");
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

test("concurrent run additions all survive reload", async () => {
  const { spiritDataDir, store, created } = await createAutomation();
  const ids = Array.from({ length: 10 }, (_, index) => "run-" + index);
  await Promise.all(
    ids.map((id) =>
      store.addRun(created.id, {
        id,
        automationId: created.id,
        sessionId: join(spiritDataDir, id + ".json"),
        status: "completed",
        startedAtUnixMs: Date.now(),
      }),
    ),
  );

  const loaded = await createHostAutomationStore(spiritDataDir).get(created.id);
  assert.deepEqual(loaded?.runs.map((run) => run.id).sort(), ids);
});

const kind = "extension:personal/demo/activity";
const extensionTrigger = { kind, config: {}, label: "Spirit activity" } as const;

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

  await store.updateAutomationTriggerState(created.id, { cursor: 4 });
  await store.setTriggerError(created.id, "temporary failure");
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
  const input = {
    id: "run-1",
    automationId: created.id,
    sessionId: "/tmp/run-1.json",
    status: "running" as const,
    startedAtUnixMs: 1,
  };
  const first = await store.consumeAutomationTriggerEvent(created.id, input, {
    eventId: "event-1",
    checkpoint: { cursor: 1 },
  });
  assert.equal(first.created, true);
  assert.equal(first.run.triggerEventId, "event-1");
  const afterFirst = await store.get(created.id);
  assert.deepEqual(first.run, afterFirst?.runs[0]);
  assert.equal(afterFirst?.definition.trigger.kind, kind);
  assert.deepEqual(afterFirst.definition.trigger.state, { cursor: 1 });

  const duplicate = await store.consumeAutomationTriggerEvent(
    created.id,
    { ...input, id: "run-duplicate" },
    { eventId: "event-1", checkpoint: { cursor: 1 } },
  );
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.run.id, "run-1");

  const second = await store.consumeAutomationTriggerEvent(
    created.id,
    { ...input, id: "run-2" },
    { eventId: "event-2", checkpoint: { cursor: 2 } },
  );
  assert.equal(second.created, true);

  const reloaded = createHostAutomationStore(spiritDataDir);
  const duplicateAfterReload = await reloaded.consumeAutomationTriggerEvent(
    created.id,
    { ...input, id: "run-3" },
    { eventId: "event-2", checkpoint: { cursor: 2 } },
  );
  assert.equal(duplicateAfterReload.created, false);
  assert.equal(duplicateAfterReload.run.id, "run-2");
  assert.equal((await reloaded.get(created.id))?.runs.length, 2);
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
