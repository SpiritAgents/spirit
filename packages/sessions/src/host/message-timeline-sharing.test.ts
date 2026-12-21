import assert from "node:assert/strict";
import { describe, test } from "vitest";

import type { ToolBlockSnapshot } from "@spiritagent/api/types";
import { normalizeTimelineSnapshotForPersistence } from "./chat-schema.js";
import { buildVisibleMessageSnapshots } from "./message-snapshots.js";
import { DesktopMessageTimeline } from "./message-timeline.js";

function makeTool(
  toolCallId: string,
  phase: ToolBlockSnapshot["phase"],
  overrides: Partial<ToolBlockSnapshot> = {},
): ToolBlockSnapshot {
  return {
    toolCallId,
    toolName: "read_file",
    phase,
    headline: phase === "succeeded" ? "Read file" : "Reading file",
    detailLines: [],
    ...overrides,
  };
}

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

  test("preserves settled-turn caches across all single-turn lifecycle mutators", () => {
    let nextId = 1;
    const timeline = new DesktopMessageTimeline({
      allocateMessageId: () => nextId++,
    });

    timeline.beginUserTurn("Settled turn");
    timeline.beginAssistantSegment("initial");
    timeline.appendAssistantTextChunk("Settled answer");
    timeline.completeActiveAssistantSegment();
    timeline.markActiveTurnCompleted("2026-01-01T00:00:00.000Z");

    const baselineMsgs = timeline.toMessages();
    const baselineSnap = timeline.snapshot();

    timeline.beginUserTurn("Active turn");
    timeline.beginAssistantSegment("initial");
    timeline.insertAssistantPrefix("Preamble");
    timeline.finalizeThinkingSegment("Thinking step", "before-next-tool");
    timeline.finalizeCompactionSegment("Compacted summary");
    timeline.upsertToolMessage("call-a", makeTool("call-a", "running"));
    timeline.upsertToolMessage("call-a", makeTool("call-a", "succeeded"));
    timeline.ensureAfterToolsThinkingPlaceholderRow();
    timeline.removePendingAssistantText();
    timeline.upsertTurnErrorRetryMessage({ attempt: 1, maxAttempts: 3 });
    timeline.removeTurnErrorRetryMessage();
    timeline.upsertTurnErrorRetryMessage({ attempt: 2, maxAttempts: 3 });
    timeline.materializeTurnErrorFailureMessage("Transient failure", { turnError: true });
    timeline.beginAssistantSegment("continuation");
    timeline.appendAssistantTextChunk("Recovered answer");
    timeline.materializeCompletedAssistantText("Recovered answer");
    timeline.completeActiveAssistantSegment();
    timeline.beginAssistantSegment("continuation");
    timeline.abortActiveAssistantSegment();
    timeline.upsertToolMessage("call-temp", makeTool("call-temp", "running"));
    assert.equal(timeline.removeToolMessage("call-temp"), true);

    const afterMsgs = timeline.toMessages();
    const afterSnap = timeline.snapshot();

    assert.equal(afterMsgs[0], baselineMsgs[0]);
    assert.equal(afterMsgs[1], baselineMsgs[1]);
    assert.equal(afterSnap[0], baselineSnap[0]);
  });

  test("toolRowByCallId maintains exact parity across upsert, cross-turn reuse, remove, and snapshot hydration", () => {
    let nextId = 1;
    const timeline = new DesktopMessageTimeline({
      allocateMessageId: () => nextId++,
    });

    // Turn 1: one succeeded tool and one still-running tool
    timeline.beginUserTurn("Turn 1");
    timeline.beginAssistantSegment("initial");
    timeline.upsertToolMessage(
      "call-done",
      makeTool("call-done", "succeeded", { outputExcerpt: "v1" }),
    );
    timeline.upsertToolMessage(
      "call-bg",
      makeTool("call-bg", "running", { outputExcerpt: "bg-1" }),
    );
    timeline.upsertToolMessage("pending:local", makeTool("pending:local", "preview"));
    assert.equal(timeline.toolPhase("call-done"), "succeeded");
    assert.equal(timeline.toolPhase("call-bg"), "running");
    assert.equal(timeline.toolPhase("pending:local"), "preview");

    // Turn 2: non-terminal tool from Turn 1 can be reused across turns, terminal tool cannot
    timeline.beginUserTurn("Turn 2");
    timeline.beginAssistantSegment("initial");
    assert.equal(timeline.toolPhase("call-done"), undefined);
    assert.equal(timeline.findToolSnapshot("call-done"), undefined);
    assert.equal(timeline.toolPhase("call-bg"), "running");
    assert.equal(timeline.toolPhase("pending:local"), undefined);

    // Upserting call-done in Turn 2 creates a new row in Turn 2 without clobbering Turn 1
    timeline.upsertToolMessage(
      "call-done",
      makeTool("call-done", "running", { outputExcerpt: "v2" }),
    );
    assert.equal(timeline.toolPhase("call-done"), "running");
    assert.equal(timeline.findToolSnapshot("call-done")?.outputExcerpt, "v2");

    // Upserting call-bg updates Turn 1's row in place
    timeline.upsertToolMessage(
      "call-bg",
      makeTool("call-bg", "succeeded", { outputExcerpt: "bg-done" }),
    );
    assert.equal(timeline.toMessages().filter((m) => m.tool?.toolCallId === "call-bg").length, 1);

    // Removing call-done removes Turn 1's row first (forward order), keeping Turn 2's row indexed
    assert.equal(timeline.removeToolMessage("call-done"), true);
    assert.equal(timeline.toolPhase("call-done"), "running");
    assert.equal(timeline.findToolSnapshot("call-done")?.outputExcerpt, "v2");

    // Removing call-done a second time removes Turn 2's row and clears the index
    assert.equal(timeline.removeToolMessage("call-done"), true);
    assert.equal(timeline.toolPhase("call-done"), undefined);
    assert.equal(timeline.removeToolMessage("call-done"), false);

    // Snapshot round-trip rebuilds toolRowByCallId
    timeline.upsertToolMessage(
      "call-hydrated",
      makeTool("call-hydrated", "running", { outputExcerpt: "live" }),
    );
    const restored = DesktopMessageTimeline.fromSnapshot(timeline.snapshot(), {
      allocateMessageId: () => nextId++,
    });
    assert.equal(restored.toolPhase("call-hydrated"), "running");
    restored.upsertToolMessage(
      "call-hydrated",
      makeTool("call-hydrated", "succeeded", { outputExcerpt: "done" }),
    );
    assert.equal(restored.toolPhase("call-hydrated"), "succeeded");
    assert.equal(
      restored.toMessages().filter((m) => m.tool?.toolCallId === "call-hydrated").length,
      1,
    );
  });

  test("persistableTurnCount matches normalizeTimelineSnapshotForPersistence().length across edge cases", () => {
    let nextId = 1;
    const timeline = new DesktopMessageTimeline({
      allocateMessageId: () => nextId++,
    });

    const assertEquivalent = (label: string) => {
      assert.equal(
        timeline.persistableTurnCount(),
        normalizeTimelineSnapshotForPersistence(timeline.snapshot()).length,
        label,
      );
    };

    assertEquivalent("empty timeline");

    // Turn 1: whitespace-only user turn with empty pending assistant row -> not persistable
    timeline.beginUserTurn("   ");
    timeline.beginAssistantSegment("initial");
    assertEquivalent("whitespace user + empty pending assistant");

    // Adding a turnErrorRetry row alone is still not persistable
    timeline.upsertTurnErrorRetryMessage({ attempt: 1, maxAttempts: 3 });
    assertEquivalent("retry-only row");

    // Turn 2: attachment-only user turn -> persistable
    timeline.beginUserTurn("", {
      localFileAttachments: [{ path: "/repo/a.png", name: "a.png", isImage: true }],
    });
    assertEquivalent("attachment-only user turn");

    // Turn 3: whitespace user turn with thinking row -> persistable
    timeline.beginUserTurn(" ");
    timeline.finalizeThinkingSegment("Reasoning only");
    assertEquivalent("thinking-only turn");

    // Turn 4: whitespace user turn with tool row -> persistable
    timeline.beginUserTurn("");
    timeline.upsertToolMessage("call-1", makeTool("call-1", "succeeded"));
    assertEquivalent("tool-only turn");

    // Removing the tool leaves Turn 4 empty again -> count drops by 1
    timeline.removeToolMessage("call-1");
    assertEquivalent("after removing sole tool");

    // Turn 5: normal user + assistant turn
    timeline.beginUserTurn("Hello");
    timeline.beginAssistantSegment("initial");
    timeline.appendAssistantTextChunk("World");
    timeline.completeActiveAssistantSegment();
    assertEquivalent("normal turn");
  });
});
