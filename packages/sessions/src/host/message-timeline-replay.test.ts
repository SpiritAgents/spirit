import assert from "node:assert/strict";
import { describe, test } from "vitest";

import type { ConversationMessageSnapshot, ToolBlockSnapshot } from "@spiritagent/api/types";

import { DesktopMessageTimeline } from "./message-timeline.js";

function createTimelineAllocator(start = 1) {
  let nextId = start;
  const reserved: number[] = [];
  return {
    allocateMessageId: () => nextId++,
    reserveMessageId: (messageId: number) => {
      reserved.push(messageId);
      if (nextId <= messageId) {
        nextId = messageId + 1;
      }
    },
    reserved,
    peekNextId: () => nextId,
  };
}

function makeTool(
  toolCallId: string,
  phase: ToolBlockSnapshot["phase"],
  extra: Partial<ToolBlockSnapshot> = {},
): ToolBlockSnapshot {
  return {
    toolCallId,
    toolName: "read_file",
    phase,
    headline: `${phase} ${toolCallId}`,
    detailLines: [`detail-${toolCallId}`],
    argsExcerpt: `{"id":"${toolCallId}"}`,
    ...extra,
  };
}

describe("DesktopMessageTimeline event-sequence and snapshot replay", () => {
  test("replays multi-turn event sequences via snapshot with identical ordering, IDs, and continued mutations", () => {
    const originalAlloc = createTimelineAllocator();
    const original = new DesktopMessageTimeline(originalAlloc);

    // Turn 1: pre-tool thinking, tool call, inline approval guidance, post-tool answer, completion
    original.beginUserTurn("Inspect workspace", {
      localFileAttachments: [
        {
          path: "/workspace/screenshot.png",
          name: "screenshot.png",
          isImage: true,
        },
      ],
    });
    original.beginAssistantSegment("initial");
    original.finalizeThinkingSegment("Plan to read config first.");
    original.insertAssistantPrefix("Checking configuration.");
    original.upsertToolMessage("call-1", makeTool("call-1", "running"));
    original.insertApprovalGuidanceUserReply("Only read package.json", "call-1");
    original.upsertToolMessage("call-1", makeTool("call-1", "succeeded"));
    original.appendAssistantTextChunk("Configuration looks good.");
    original.completeActiveAssistantSegment();
    original.markActiveTurnCompleted("2026-04-01T10:00:00.000Z");

    // Turn 2: streaming with nested Code Mode child tool and active pending assistant text
    original.beginUserTurn("Run check");
    original.beginAssistantSegment("initial");
    original.upsertToolMessage(
      "exec-1",
      makeTool("exec-1", "running", { toolName: "execute", headline: "Running code" }),
    );
    original.upsertToolMessage(
      "child-1",
      makeTool("child-1", "succeeded", {
        parentToolCallId: "exec-1",
        headline: "Read child",
      }),
    );
    original.upsertToolMessage(
      "exec-1",
      makeTool("exec-1", "succeeded", { toolName: "execute", headline: "Ran code" }),
    );
    original.appendAssistantTextChunk("Halfway ");

    const snapBeforeContinue = original.snapshot();
    const messagesBeforeContinue = original.toMessages();

    // Replay from snapshot into a fresh timeline
    const replayedAlloc = createTimelineAllocator();
    const replayed = DesktopMessageTimeline.fromSnapshot(snapBeforeContinue, replayedAlloc);

    assert.deepEqual(replayed.toMessages(), messagesBeforeContinue);
    assert.deepEqual(replayed.snapshot(), snapBeforeContinue);
    assert.equal(replayedAlloc.peekNextId(), originalAlloc.peekNextId());
    assert.ok(replayedAlloc.reserved.length >= messagesBeforeContinue.length);

    // Apply identical subsequent mutations to both timelines
    for (const timeline of [original, replayed]) {
      timeline.appendAssistantTextChunk("done.");
      timeline.completeActiveAssistantSegment();
      timeline.markActiveTurnCompleted("2026-04-01T10:01:00.000Z");
      timeline.beginUserTurn("Follow-up");
      timeline.beginAssistantSegment("initial");
      timeline.materializeCompletedAssistantText("Follow-up reply");
      timeline.markLatestRenderableAssistantRowContinuableInActiveTurn();
    }

    assert.deepEqual(replayed.toMessages(), original.toMessages());
    assert.deepEqual(replayed.snapshot(), original.snapshot());
  });

  test("hydrates messages with multi-segment section splits, inline user replies, and finalized segment status", () => {
    const sourceMessages: ConversationMessageSnapshot[] = [
      {
        id: 10,
        role: "user",
        content: "Fix the failing check",
        pending: false,
      },
      {
        id: 11,
        role: "assistant",
        content: "",
        aux: { thinking: "Inspecting logs first." },
        pending: false,
      },
      {
        id: 12,
        role: "assistant",
        content: "",
        tool: makeTool("t-1", "succeeded"),
        pending: false,
      },
      {
        id: 13,
        role: "assistant",
        content: "Found the cause.",
        pending: false,
      },
      {
        id: 14,
        role: "assistant",
        content: "",
        aux: { compaction: "Compacted earlier messages." },
        pending: false,
      },
      {
        id: 15,
        role: "assistant",
        content: "",
        tool: makeTool("t-2", "succeeded"),
        pending: false,
      },
      {
        id: 16,
        role: "user",
        content: "Keep the change minimal",
        pending: false,
      },
      {
        id: 17,
        role: "assistant",
        content: "Applied minimal fix.",
        pending: false,
        turnCompletedAt: "2026-04-01T12:00:00.000Z",
        canContinue: true,
      },
    ];

    const alloc = createTimelineAllocator();
    const hydrated = DesktopMessageTimeline.fromMessages(sourceMessages, alloc);

    assert.equal(alloc.peekNextId(), 18);

    const reprojected = hydrated.toMessages();
    assert.deepEqual(
      reprojected.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        toolId: m.tool?.toolCallId,
        thinking: m.aux?.thinking,
        compaction: m.aux?.compaction,
        canContinue: m.canContinue,
        turnCompletedAt: m.turnCompletedAt,
      })),
      [
        {
          id: 10,
          role: "user",
          content: "Fix the failing check",
          toolId: undefined,
          thinking: undefined,
          compaction: undefined,
          canContinue: undefined,
          turnCompletedAt: undefined,
        },
        {
          id: 11,
          role: "assistant",
          content: "",
          toolId: undefined,
          thinking: "Inspecting logs first.",
          compaction: undefined,
          canContinue: undefined,
          turnCompletedAt: "2026-04-01T12:00:00.000Z",
        },
        {
          id: 12,
          role: "assistant",
          content: "",
          toolId: "t-1",
          thinking: undefined,
          compaction: undefined,
          canContinue: undefined,
          turnCompletedAt: "2026-04-01T12:00:00.000Z",
        },
        {
          id: 13,
          role: "assistant",
          content: "Found the cause.",
          toolId: undefined,
          thinking: undefined,
          compaction: undefined,
          canContinue: undefined,
          turnCompletedAt: "2026-04-01T12:00:00.000Z",
        },
        {
          id: 14,
          role: "assistant",
          content: "",
          toolId: undefined,
          thinking: undefined,
          compaction: "Compacted earlier messages.",
          canContinue: undefined,
          turnCompletedAt: "2026-04-01T12:00:00.000Z",
        },
        {
          id: 15,
          role: "assistant",
          content: "",
          toolId: "t-2",
          thinking: undefined,
          compaction: undefined,
          canContinue: undefined,
          turnCompletedAt: "2026-04-01T12:00:00.000Z",
        },
        {
          id: 16,
          role: "user",
          content: "Keep the change minimal",
          toolId: undefined,
          thinking: undefined,
          compaction: undefined,
          canContinue: undefined,
          turnCompletedAt: undefined,
        },
        {
          id: 17,
          role: "assistant",
          content: "Applied minimal fix.",
          toolId: undefined,
          thinking: undefined,
          compaction: undefined,
          canContinue: true,
          turnCompletedAt: "2026-04-01T12:00:00.000Z",
        },
      ],
    );

    const snapshot = hydrated.snapshot();
    assert.equal(snapshot.length, 1);
    assert.equal(snapshot[0]!.segments.length, 2);
    assert.equal(snapshot[0]!.segments[0]!.status, "completed");
    assert.equal(snapshot[0]!.segments[1]!.status, "completed");

    // Round-tripping the hydrated snapshot yields an identical projection
    const fromHydratedSnap = DesktopMessageTimeline.fromSnapshot(
      snapshot,
      createTimelineAllocator(),
    );
    assert.deepEqual(fromHydratedSnap.toMessages(), reprojected);
    assert.deepEqual(fromHydratedSnap.snapshot(), snapshot);
  });

  test("preserves pending status on hydrated streaming segments and resumes appending cleanly", () => {
    const timeline = DesktopMessageTimeline.fromMessages(
      [
        { id: 1, role: "user", content: "Stream me", pending: false },
        { id: 2, role: "assistant", content: "Part 1", pending: true },
      ],
      createTimelineAllocator(),
    );

    const snap = timeline.snapshot();
    assert.equal(snap[0]!.segments[0]!.status, "streaming");

    timeline.appendAssistantTextChunk(" + Part 2");
    assert.equal(timeline.toMessages()[1]?.content, "Part 1 + Part 2");
    assert.equal(timeline.toMessages()[1]?.pending, true);
  });

  test("preserves per-turn cache sharing and shields internal cache from caller array mutation", () => {
    const timeline = new DesktopMessageTimeline(createTimelineAllocator());

    timeline.beginUserTurn("Turn 1");
    timeline.beginAssistantSegment("initial");
    timeline.appendAssistantTextChunk("Answer 1");
    timeline.completeActiveAssistantSegment();
    timeline.markActiveTurnCompleted("2026-04-01T10:00:00.000Z");

    timeline.beginUserTurn("Turn 2");
    timeline.beginAssistantSegment("initial");
    timeline.appendAssistantTextChunk("Answer 2");
    timeline.completeActiveAssistantSegment();
    timeline.markLatestRenderableAssistantRowContinuableInActiveTurn();

    const revBefore = timeline.revision();
    const firstMessages = timeline.toMessages();
    const firstSnapshot = timeline.snapshot();

    // Mutating the caller's returned array must not corrupt cached projection
    firstMessages.pop();
    const secondMessages = timeline.toMessages();
    assert.equal(timeline.revision(), revBefore);
    assert.equal(secondMessages.length, 4);
    assert.equal(secondMessages[0], firstMessages[0]);
    assert.equal(secondMessages[1], firstMessages[1]);

    // Clearing continuation markers invalidates only Turn 2 (which had canContinue), not Turn 1
    timeline.clearContinuationMarkers();
    assert.equal(timeline.revision(), revBefore + 1);
    const afterClearMessages = timeline.toMessages();
    const afterClearSnapshot = timeline.snapshot();
    assert.equal(afterClearMessages[0], firstMessages[0]);
    assert.equal(afterClearMessages[1], firstMessages[1]);
    assert.equal(afterClearSnapshot[0], firstSnapshot[0]);
    assert.notEqual(afterClearSnapshot[1], firstSnapshot[1]);
    assert.equal(afterClearMessages[3]?.canContinue, undefined);

    // Calling clearContinuationMarkers when no markers exist is a no-op on revision and caches
    const revAfterClear = timeline.revision();
    timeline.clearContinuationMarkers();
    assert.equal(timeline.revision(), revAfterClear);
    assert.equal(timeline.snapshot()[1], afterClearSnapshot[1]);
  });

  test("preserves insertion order when after-tools assistant text precedes a subsequent tool call", () => {
    const timeline = new DesktopMessageTimeline(createTimelineAllocator());
    timeline.beginUserTurn("Multi-step");
    timeline.beginAssistantSegment("initial");
    timeline.removePendingAssistantText();
    timeline.upsertToolMessage("call-a", makeTool("call-a", "succeeded"));
    timeline.appendAssistantTextChunk("Intermediate summary.");
    timeline.upsertToolMessage("call-b", makeTool("call-b", "succeeded"));
    timeline.appendAssistantTextChunk(" Final summary.");
    timeline.completeActiveAssistantSegment();

    const messages = timeline.toMessages();
    assert.deepEqual(
      messages.map((m) => m.tool?.toolCallId ?? m.content),
      ["Multi-step", "call-a", "Intermediate summary.", "call-b", " Final summary."],
    );

    const replayed = DesktopMessageTimeline.fromSnapshot(
      timeline.snapshot(),
      createTimelineAllocator(),
    );
    assert.deepEqual(replayed.toMessages(), messages);
  });

  test("preserves options this-binding when reserveMessageId is invoked during fromSnapshot", () => {
    const timeline = new DesktopMessageTimeline(createTimelineAllocator());
    timeline.beginUserTurn("Snapshot options binding");
    timeline.beginAssistantSegment("initial");
    timeline.materializeCompletedAssistantText("Done");

    const options = {
      nextId: 1,
      reserved: [] as number[],
      allocateMessageId() {
        return this.nextId++;
      },
      reserveMessageId(messageId: number) {
        this.reserved.push(messageId);
        if (this.nextId <= messageId) {
          this.nextId = messageId + 1;
        }
      },
    };

    const replayed = DesktopMessageTimeline.fromSnapshot(timeline.snapshot(), options);
    assert.deepEqual(options.reserved, [1, 2]);
    assert.equal(options.nextId, 3);
    assert.deepEqual(replayed.toMessages(), timeline.toMessages());
  });
});
