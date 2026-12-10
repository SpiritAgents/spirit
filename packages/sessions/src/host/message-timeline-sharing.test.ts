import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { buildVisibleMessageSnapshots } from "./message-snapshots.js";
import { DesktopMessageTimeline } from "./message-timeline.js";

describe("DesktopMessageTimeline & buildVisibleMessageSnapshots structural sharing", () => {
  test("preserves exact object references for settled turns across streaming chunks", () => {
    let nextId = 1;
    const timeline = new DesktopMessageTimeline({
      allocateMessageId: () => nextId++,
    });

    const u1 = timeline.beginUserTurn("First question");
    timeline.beginAssistantSegment("initial");
    timeline.appendAssistantTextChunk("First answer");
    timeline.completeActiveAssistantSegment();
    timeline.markActiveTurnCompleted("2026-01-01T00:00:00.000Z");

    const u2 = timeline.beginUserTurn("Second question");
    timeline.beginAssistantSegment("initial");
    timeline.appendAssistantTextChunk("Streaming ");

    const rewindable = new Set<number>([u1.id, u2.id]);
    const raw1 = timeline.toMessages();
    const vis1 = buildVisibleMessageSnapshots({
      messages: raw1,
      rewindableMessageIds: rewindable,
    });
    const snap1 = timeline.snapshot();

    timeline.appendAssistantTextChunk("more tokens");

    const raw2 = timeline.toMessages();
    const vis2 = buildVisibleMessageSnapshots({
      messages: raw2,
      rewindableMessageIds: rewindable,
    });
    const snap2 = timeline.snapshot();

    // Turn 1 messages (user + assistant) must keep identical references
    assert.equal(raw2[0], raw1[0]);
    assert.equal(raw2[1], raw1[1]);
    assert.equal(vis2[0], vis1[0]);
    assert.equal(vis2[1], vis1[1]);
    assert.equal(snap2[0], snap1[0]);

    // Turn 2's streaming tail updated cleanly
    assert.equal(vis2.at(-1)?.content, "Streaming more tokens");
    assert.notEqual(snap2[1], snap1[1]);
  });
});
