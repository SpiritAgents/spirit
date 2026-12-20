import assert from "node:assert/strict";
import { test, vi } from "vitest";

import { createEmptySessionBundle } from "./session-bundle.js";
import {
  createPersistedSessionState,
  markTimelinesPersisted,
  persistDesktopSessionBundle,
  pushChangedTimelines,
  type TimelinePushTarget,
} from "./session-persistence.js";

function createRuntime() {
  const runtime = {
    busy: false,
    projecting: false,
    sequence: 0,
    pushes: [] as Array<Parameters<TimelinePushTarget["pushDesktopTimeline"]>[0]>,
    failLastPush: undefined as (() => void) | undefined,
    isBusy: () => runtime.busy,
    needsProjection: () => runtime.projecting,
    presentationSequence: () => runtime.sequence,
    pushDesktopTimeline(
      update: Parameters<TimelinePushTarget["pushDesktopTimeline"]>[0],
      onFailure?: () => void,
    ) {
      runtime.pushes.push(update);
      runtime.failLastPush = onFailure;
    },
  };
  return runtime;
}

const turn = (text: string) => ({ userRow: { content: text }, segments: [] });

test("pushChangedTimelines sends every turn once, then only what changed", () => {
  const persisted = createPersistedSessionState();
  persisted.timeline = undefined;
  const runtime = createRuntime();
  const timeline = [turn("one"), turn("two")];

  pushChangedTimelines(persisted, runtime, { timeline });
  assert.deepEqual(runtime.pushes, [
    {
      turnCount: 2,
      turns: [
        { position: 0, turn: timeline[0] },
        { position: 1, turn: timeline[1] },
      ],
    },
  ]);

  pushChangedTimelines(persisted, runtime, { timeline });
  assert.equal(runtime.pushes.length, 1);

  timeline[1]!.userRow.content = "two, edited";
  const next = [...timeline, turn("three")];
  const serialized = vi.spyOn(JSON, "stringify");
  try {
    pushChangedTimelines(persisted, runtime, { timeline: next });
    assert.ok(!serialized.mock.calls.some(([value]) => value === timeline[0]));
  } finally {
    serialized.mockRestore();
  }
  assert.deepEqual(runtime.pushes[1], {
    turnCount: 3,
    turns: [
      { position: 1, turn: next[1] },
      { position: 2, turn: next[2] },
    ],
  });

  pushChangedTimelines(persisted, runtime, { timeline: next.slice(0, 1) });
  assert.deepEqual(runtime.pushes[2], { turnCount: 1, turns: [] });
});

test("pushChangedTimelines waits until the session is settled", () => {
  const persisted = createPersistedSessionState();
  const runtime = createRuntime();
  const timeline = [turn("running")];

  runtime.busy = true;
  pushChangedTimelines(persisted, runtime, { timeline });
  runtime.busy = false;
  runtime.projecting = true;
  pushChangedTimelines(persisted, runtime, { timeline });
  assert.deepEqual(runtime.pushes, []);

  runtime.projecting = false;
  pushChangedTimelines(persisted, runtime, { timeline });
  assert.equal(runtime.pushes.length, 1);
});

test("pushChangedTimelines acknowledges journal entries even when no turn changed", () => {
  const persisted = createPersistedSessionState();
  const runtime = createRuntime();
  const timeline = [turn("one")];
  pushChangedTimelines(persisted, runtime, { timeline });

  runtime.sequence = 4;
  pushChangedTimelines(persisted, runtime, { timeline });
  assert.deepEqual(runtime.pushes[1], { turnCount: 1, turns: [] });
  pushChangedTimelines(persisted, runtime, { timeline });
  assert.equal(runtime.pushes.length, 2);
});

test("pushChangedTimelines sends every turn again after a failed push", () => {
  const persisted = createPersistedSessionState();
  const runtime = createRuntime();
  const timeline = [turn("one"), turn("two")];
  pushChangedTimelines(persisted, runtime, { timeline });
  runtime.failLastPush?.();

  pushChangedTimelines(persisted, runtime, { timeline });
  assert.deepEqual(
    runtime.pushes[1].turns.map((entry) => entry.position),
    [0, 1],
  );
});

test("pushChangedTimelines sends changed subagent timelines and drops removed ones", () => {
  const persisted = createPersistedSessionState();
  const runtime = createRuntime();
  const timeline = [turn("parent")];
  const child = [turn("child")];
  const other = [turn("other")];

  pushChangedTimelines(persisted, runtime, {
    timeline,
    subagentTimelines: { child, other },
  });
  assert.deepEqual(runtime.pushes[0].subagentTimelines, {
    child: { turnCount: 1, turns: [{ position: 0, turn: child[0] }] },
    other: { turnCount: 1, turns: [{ position: 0, turn: other[0] }] },
  });
  assert.equal("retainSubagentTimelines" in runtime.pushes[0], false);

  const grown = [...child, turn("child again")];
  pushChangedTimelines(persisted, runtime, {
    timeline,
    subagentTimelines: { child: grown, other },
  });
  assert.deepEqual(runtime.pushes[1], {
    turnCount: 1,
    turns: [],
    subagentTimelines: { child: { turnCount: 2, turns: [{ position: 1, turn: grown[1] }] } },
  });

  pushChangedTimelines(persisted, runtime, { timeline, subagentTimelines: { child: grown } });
  assert.deepEqual(runtime.pushes[2], {
    turnCount: 1,
    turns: [],
    retainSubagentTimelines: ["child"],
  });
  pushChangedTimelines(persisted, runtime, { timeline, subagentTimelines: { child: grown } });
  assert.equal(runtime.pushes.length, 3);
});

test("markTimelinesPersisted reuses normalized snapshots for unchanged turns", () => {
  const bundle = createEmptySessionBundle("/workspace");
  bundle.messageTimeline.beginUserTurn("hello");
  bundle.messageTimeline.materializeCompletedAssistantText("world");
  markTimelinesPersisted(bundle, 1);
  assert.equal(bundle.persisted.presentationSequence, 1);

  bundle.messageTimeline.beginUserTurn("second");
  bundle.messageTimeline.materializeCompletedAssistantText("reply");
  const serialized = vi.spyOn(JSON, "stringify");
  try {
    markTimelinesPersisted(bundle, 2);
    assert.equal(serialized.mock.calls.length, 1);
    serialized.mockClear();
    markTimelinesPersisted(bundle, 2);
    assert.equal(serialized.mock.calls.length, 0);
  } finally {
    serialized.mockRestore();
  }
  assert.equal(bundle.persisted.timeline?.length, 2);
});

test("persistDesktopSessionBundle skips timeline normalization while runtime is busy or projecting", async () => {
  const bundle = createEmptySessionBundle("/workspace");
  bundle.storedInDaemon = true;
  bundle.messageTimeline.beginUserTurn("hello");
  bundle.messageTimeline.materializeCompletedAssistantText("world");
  markTimelinesPersisted(bundle, 0);

  bundle.messageTimeline.beginUserTurn("streaming");
  const runtime = createRuntime();
  runtime.busy = true;
  runtime.sequence = 2;

  const snapshotSpy = vi.spyOn(bundle.messageTimeline, "snapshot");
  try {
    await persistDesktopSessionBundle(bundle, runtime);
    runtime.busy = false;
    runtime.projecting = true;
    await persistDesktopSessionBundle(bundle, runtime);
    assert.equal(snapshotSpy.mock.calls.length, 0);
    assert.equal(runtime.pushes.length, 0);

    runtime.projecting = false;
    await persistDesktopSessionBundle(bundle, runtime);
    assert.equal(snapshotSpy.mock.calls.length, 1);
    assert.equal(runtime.pushes.length, 1);

    // A subsequent idle persist with no timeline/sequence change skips snapshot & push completely.
    snapshotSpy.mockClear();
    await persistDesktopSessionBundle(bundle, runtime);
    assert.equal(snapshotSpy.mock.calls.length, 0);
    assert.equal(runtime.pushes.length, 1);
  } finally {
    snapshotSpy.mockRestore();
  }
});

test("pushChangedTimelines caches >4096-node turns and detects deep in-place mutations", () => {
  const persisted = createPersistedSessionState();
  persisted.timeline = undefined;
  const runtime = createRuntime();
  const largeTurn = {
    userRow: { content: "big" },
    rows: Array.from({ length: 5_000 }, (_, index) => ({ id: index, label: `r-${index}` })),
  };
  const timeline = [largeTurn];

  pushChangedTimelines(persisted, runtime, { timeline });
  assert.equal(runtime.pushes.length, 1);

  const stringifySpy = vi.spyOn(JSON, "stringify");
  try {
    pushChangedTimelines(persisted, runtime, { timeline });
    assert.equal(stringifySpy.mock.calls.length, 0);
    assert.equal(runtime.pushes.length, 1);
  } finally {
    stringifySpy.mockRestore();
  }

  largeTurn.rows[4_999]!.label = "mutated";
  pushChangedTimelines(persisted, runtime, { timeline });
  assert.equal(runtime.pushes.length, 2);
  assert.equal(runtime.pushes[1]?.turns.length, 1);
  assert.equal(runtime.pushes[1]?.turns[0]?.position, 0);
});
