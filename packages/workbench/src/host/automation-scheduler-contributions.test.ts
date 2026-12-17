import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, test, vi } from "vitest";

import type { JsonObject } from "@spiritagent/agent-core";
import { createHostAutomationStore } from "@spiritagent/automations";
import type { RegisteredAutomationTriggerContribution } from "@spiritagent/automations/trigger-provider";
import { runWithSpiritDataDir, type DesktopConfigFile } from "@spiritagent/sessions/host/storage";

import {
  tickAutomationScheduler,
  type AutomationSchedulerServiceContext,
} from "./automation-scheduler-service.js";

const KIND = "extension:personal/demo/activity";
const CONTRIBUTION: RegisteredAutomationTriggerContribution = {
  kind: KIND,
  extensionId: "personal/demo",
  contributionId: "activity",
  id: "activity",
  name: "Activity",
  description: "Demo activity",
  icon: { type: "spirit", name: "globe" },
  inputSchema: { type: "object" },
};

async function createSchedulerFixture(state?: JsonObject) {
  const dataDir = await mkdtemp(join(tmpdir(), "spirit-scheduler-"));
  onTestFinished(() => rm(dataDir, { recursive: true, force: true }));
  const store = createHostAutomationStore(dataDir);
  const created = await store.create({
    title: "Demo",
    overview: "Run demo",
    trigger: { kind: KIND, config: {}, label: "Demo activity" },
    workspaceRoot: dataDir,
    modelRef: { providerId: "test", name: "local" },
    approvalLevel: "default",
  });
  if (state) await store.updateAutomationTriggerState(created.id, state);
  const tick = (ctx: AutomationSchedulerServiceContext) =>
    runWithSpiritDataDir(dataDir, () => tickAutomationScheduler(ctx));
  function context(
    overrides: Partial<AutomationSchedulerServiceContext> = {},
  ): AutomationSchedulerServiceContext {
    const running = new Set<string>();
    return {
      initialized: () => true,
      config: () => ({}) as DesktopConfigFile,
      runningAutomationIds: () => running,
      markAutomationRunning(id, value) {
        if (value) running.add(id);
        else running.delete(id);
      },
      onAutomationUpdated() {},
      notifySessionListUpdated() {},
      listAutomationTriggerContributions: async () => [CONTRIBUTION],
      pollAutomationTrigger: async () => ({ results: [] }),
      runAutomationOnce: async ({ definition, triggerEvent }) => {
        const run = {
          id: `run-${Date.now()}-${Math.random()}`,
          automationId: definition.id,
          sessionId: join(dataDir, `${definition.id}.json`),
          status: "completed" as const,
          startedAtUnixMs: Date.now(),
        };
        if (!triggerEvent) {
          return store.addRun(definition.id, run);
        }
        const consumed = await store.consumeAutomationTriggerEvent(definition.id, run, {
          eventId: triggerEvent.id,
          checkpoint: triggerEvent.checkpoint,
        });
        return consumed.created ? consumed.run : undefined;
      },
      ...overrides,
    };
  }

  return { context, store, created, tick };
}

test("baseline, event consumption, and duplicate delivery are idempotent", async () => {
  const { context, store, created, tick } = await createSchedulerFixture();
  const poll = vi
    .fn()
    .mockResolvedValueOnce({
      results: [{ automationId: created.id, checkpoint: { cursor: 0 } }],
    })
    .mockResolvedValue({
      results: [
        {
          automationId: created.id,
          events: [{ id: "event-1", summary: "Event created", checkpoint: { cursor: 1 } }],
        },
      ],
    });
  const runAutomationOnce = vi.fn(context().runAutomationOnce!);
  const ctx = context({ pollAutomationTrigger: poll, runAutomationOnce });

  await tick(ctx);
  assert.equal(runAutomationOnce.mock.calls.length, 0);
  const baselineRecord = await store.get(created.id);
  assert.ok(baselineRecord);
  assert.deepEqual((baselineRecord.definition.trigger as { state?: JsonObject }).state, {
    cursor: 0,
  });

  await tick(ctx);
  assert.equal(runAutomationOnce.mock.calls.length, 1);
  assert.equal((await store.get(created.id))?.runs.length, 1);

  await tick(ctx);
  assert.equal(runAutomationOnce.mock.calls.length, 2);
  assert.equal((await store.get(created.id))?.runs.length, 1);
});

test("a blocked run consumes only its own event and stops the batch", async () => {
  const { context, store, created, tick } = await createSchedulerFixture({ cursor: 0 });
  const ctx = context({
    pollAutomationTrigger: async () => ({
      results: [
        {
          automationId: created.id,
          events: [
            { id: "event-1", summary: "First", checkpoint: { cursor: 1 } },
            { id: "event-2", summary: "Second", checkpoint: { cursor: 2 } },
          ],
        },
      ],
    }),
    runAutomationOnce: async ({ definition, triggerEvent }) => {
      const run = {
        id: "run-blocked",
        automationId: definition.id,
        sessionId: join(definition.workspaceRoot, "blocked.json"),
        status: "blocked" as const,
        startedAtUnixMs: 1,
      };
      const consumed = await store.consumeAutomationTriggerEvent(definition.id, run, {
        eventId: triggerEvent!.id,
        checkpoint: triggerEvent!.checkpoint,
      });
      return consumed.run;
    },
  });
  await tick(ctx);
  const record = await store.get(created.id);
  assert.ok(record);
  assert.equal(record.runs.length, 1);
  assert.equal(record.runs[0]?.triggerEventId, "event-1");
  assert.deepEqual((record.definition.trigger as { state?: JsonObject }).state, { cursor: 1 });
});

test("missing providers pause with a generic error instead of deleting the automation", async () => {
  const { context, store, created, tick } = await createSchedulerFixture();
  const ctx = context({ listAutomationTriggerContributions: async () => [] });
  await tick(ctx);
  const record = await store.get(created.id);
  assert.match(record?.definition.triggerError ?? "", /provider is unavailable/);
  assert.equal(record?.definition.enabled, true);
  assert.equal(record?.runs.length, 0);
});

test.each(["rejects", "resolves"])(
  "a timeout wins when the provider %s on abort",
  async (outcome) => {
    const { context, store, created, tick } = await createSchedulerFixture({ cursor: 0 });
    const ctx = context({
      automationTriggerPollTimeoutMs: 5,
      pollAutomationTrigger: ({ signal }) =>
        new Promise((resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              if (outcome === "rejects") reject(new Error("aborted"));
              else resolve({ results: [{ automationId: created.id, error: "provider aborted" }] });
            },
            { once: true },
          );
        }),
    });
    await tick(ctx);
    assert.match((await store.get(created.id))?.definition.triggerError ?? "", /timed out/);
  },
);

test("concurrent ticks share the same single-flight run", async () => {
  const { context, created, tick } = await createSchedulerFixture({ cursor: 0 });
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const poll = vi.fn(async () => {
    await pending;
    return { results: [{ automationId: created.id, checkpoint: { cursor: 0 } }] };
  });
  const ctx = context({ pollAutomationTrigger: poll });
  const first = tick(ctx);
  const second = tick(ctx);
  assert.equal(first, second);
  release();
  await Promise.all([first, second]);
  assert.equal(poll.mock.calls.length, 1);
});

test("aborting an in-flight provider stops without recording a failure", async () => {
  const { context, store, created, tick } = await createSchedulerFixture({ cursor: 0 });
  let active!: AbortController;
  let started!: () => void;
  const pollStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const ctx = context({
    trackAutomationTriggerPoll: (_ownerId, controller) => {
      active = controller;
      return () => {};
    },
    pollAutomationTrigger: ({ signal }) => {
      started();
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    },
  });
  const pending = tick(ctx);
  await pollStarted;
  active.abort();
  await pending;
  assert.equal((await store.get(created.id))?.definition.triggerError, undefined);
});
