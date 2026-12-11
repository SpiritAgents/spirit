import assert from "node:assert/strict";
import { test } from "vitest";

import {
  createPersistedSessionState,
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

  // Nothing changed: nothing is sent.
  pushChangedTimelines(persisted, runtime, { timeline });
  assert.equal(runtime.pushes.length, 1);

  // The last turn changed and a turn was added: the first turn is not sent again.
  const next = [timeline[0], turn("two, edited"), turn("three")];
  pushChangedTimelines(persisted, runtime, { timeline: next });
  assert.deepEqual(runtime.pushes[1], {
    turnCount: 3,
    turns: [
      { position: 1, turn: next[1] },
      { position: 2, turn: next[2] },
    ],
  });

  // A shorter timeline is a push without turns; the daemon drops the rest by turn count.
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

  // Only the subagent timeline that changed is sent.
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
