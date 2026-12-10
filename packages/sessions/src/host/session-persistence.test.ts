import { describe, expect, it, vi } from "vitest";

import { createEmptySessionBundle } from "./session-bundle.js";
import {
  createPersistedSessionState,
  markTimelinesPersisted,
  pushChangedTimelines,
  type TimelinePushTarget,
} from "./session-persistence.js";

function createPushTarget(initialSequence = 1): {
  target: TimelinePushTarget;
  pushes: Array<Parameters<TimelinePushTarget["pushDesktopTimeline"]>[0]>;
  failLastPush: () => void;
  setSequence: (seq: number) => void;
} {
  let sequence = initialSequence;
  const pushes: Array<Parameters<TimelinePushTarget["pushDesktopTimeline"]>[0]> = [];
  let lastOnFailure: (() => void) | undefined;
  const target: TimelinePushTarget = {
    isBusy: () => false,
    needsProjection: () => false,
    presentationSequence: () => sequence,
    pushDesktopTimeline: (update, onFailure) => {
      pushes.push(update);
      lastOnFailure = onFailure;
    },
  };
  return {
    target,
    pushes,
    failLastPush: () => {
      lastOnFailure?.();
    },
    setSequence: (seq) => {
      sequence = seq;
    },
  };
}

describe("session-persistence incremental turn fingerprinting", () => {
  it("avoids re-stringifying unchanged turns on incremental append", () => {
    const persisted = createPersistedSessionState();
    const { target, pushes, setSequence } = createPushTarget(1);
    const settledTurns = Array.from({ length: 40 }, (_, index) => ({
      turnId: index + 1,
      segments: [
        { rows: [{ kind: "assistant-text", content: `turn-${index}:${"x".repeat(2000)}` }] },
      ],
    }));

    pushChangedTimelines(persisted, target, { timeline: settledTurns });
    expect(pushes).toHaveLength(1);
    expect(pushes[0]?.turns).toHaveLength(40);

    // No-op push when neither turns nor sequence changed.
    const noOpSpy = vi.spyOn(JSON, "stringify");
    try {
      pushChangedTimelines(persisted, target, { timeline: settledTurns });
      expect(noOpSpy).not.toHaveBeenCalled();
    } finally {
      noOpSpy.mockRestore();
    }
    expect(pushes).toHaveLength(1);

    // Append 1 new turn: only the new turn should be JSON-stringified.
    setSequence(2);
    const appended = {
      turnId: 41,
      segments: [{ rows: [{ kind: "assistant-text", content: "new-turn" }] }],
    };
    const appendSpy = vi.spyOn(JSON, "stringify");
    try {
      pushChangedTimelines(persisted, target, { timeline: [...settledTurns, appended] });
      expect(appendSpy).toHaveBeenCalledTimes(1);
      expect(appendSpy).toHaveBeenCalledWith(appended);
    } finally {
      appendSpy.mockRestore();
    }
    expect(pushes).toHaveLength(2);
    expect(pushes[1]).toEqual({
      turnCount: 41,
      turns: [{ position: 40, turn: appended }],
    });
  });

  it("detects in-place mutations on cached turn objects and handles rewind and failure resets", () => {
    const persisted = createPersistedSessionState();
    const { target, pushes, failLastPush, setSequence } = createPushTarget(1);
    const turn0 = {
      turnId: 1,
      segments: [{ rows: [{ kind: "assistant-text", content: "initial-0" }] }],
    };
    const turn1 = {
      turnId: 2,
      segments: [{ rows: [{ kind: "assistant-text", content: "initial-1" }] }],
    };

    pushChangedTimelines(persisted, target, { timeline: [turn0, turn1] });
    expect(pushes).toHaveLength(1);

    // In-place mutation of nested string inside turn0 must be detected and pushed.
    turn0.segments[0]!.rows[0]!.content = "mutated-0";
    setSequence(2);
    pushChangedTimelines(persisted, target, { timeline: [turn0, turn1] });
    expect(pushes).toHaveLength(2);
    expect(pushes[1]).toEqual({
      turnCount: 2,
      turns: [{ position: 0, turn: turn0 }],
    });

    // Rewind / truncation sends the smaller turnCount with no rewritten turns.
    setSequence(3);
    pushChangedTimelines(persisted, target, { timeline: [turn0] });
    expect(pushes).toHaveLength(3);
    expect(pushes[2]).toEqual({
      turnCount: 1,
      turns: [],
    });

    // Failed push resets persisted fingerprints so the next push sends every turn again.
    failLastPush();
    pushChangedTimelines(persisted, target, { timeline: [turn0] });
    expect(pushes).toHaveLength(4);
    expect(pushes[3]).toEqual({
      turnCount: 1,
      turns: [{ position: 0, turn: turn0 }],
    });
  });

  it("handles subagent timeline updates and removals cleanly", () => {
    const persisted = createPersistedSessionState();
    const { target, pushes, setSequence } = createPushTarget(1);
    const mainTurn = { turnId: 1, text: "main" };
    const subTurnA = { turnId: 1, text: "sub-a" };
    const subTurnB = { turnId: 1, text: "sub-b" };

    pushChangedTimelines(persisted, target, {
      timeline: [mainTurn],
      subagentTimelines: { "sub-1": [subTurnA], "sub-2": [subTurnB] },
    });
    expect(pushes).toHaveLength(1);
    expect(Object.keys(pushes[0]?.subagentTimelines ?? {})).toEqual(["sub-1", "sub-2"]);

    // Removing sub-2 emits retainSubagentTimelines without re-sending unchanged turns.
    setSequence(2);
    pushChangedTimelines(persisted, target, {
      timeline: [mainTurn],
      subagentTimelines: { "sub-1": [subTurnA] },
    });
    expect(pushes).toHaveLength(2);
    expect(pushes[1]).toEqual({
      turnCount: 1,
      turns: [],
      retainSubagentTimelines: ["sub-1"],
    });
  });

  it("reuses normalized turn snapshots across markTimelinesPersisted calls on unchanged turns", () => {
    const bundle = createEmptySessionBundle("/workspace");
    bundle.messageTimeline.beginUserTurn("hello");
    bundle.messageTimeline.materializeCompletedAssistantText("world");

    markTimelinesPersisted(bundle, 1);
    expect(bundle.persisted.timeline).toHaveLength(1);
    expect(bundle.persisted.presentationSequence).toBe(1);

    // Calling markTimelinesPersisted again without mutating the timeline hits the per-turn cache.
    const noOpSpy = vi.spyOn(JSON, "stringify");
    try {
      markTimelinesPersisted(bundle, 1);
      expect(noOpSpy).not.toHaveBeenCalled();
    } finally {
      noOpSpy.mockRestore();
    }

    // Adding a second turn only stringifies the newly added turn, reusing turn 0's cached snapshot & hash.
    bundle.messageTimeline.beginUserTurn("second");
    bundle.messageTimeline.materializeCompletedAssistantText("reply");
    const appendSpy = vi.spyOn(JSON, "stringify");
    try {
      markTimelinesPersisted(bundle, 2);
      expect(bundle.persisted.timeline).toHaveLength(2);
      expect(appendSpy).toHaveBeenCalledTimes(1);
    } finally {
      appendSpy.mockRestore();
    }
  });
});
