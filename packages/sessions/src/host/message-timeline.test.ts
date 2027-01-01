import assert from "node:assert/strict";
import { onTestFinished, test, vi } from "vitest";

import type { ConversationMessageSnapshot, ToolBlockSnapshot } from "@spiritagent/api/types";

import {
  normalizeTimelineSnapshotForPersistence,
  timelinePersistedSnapshotToMessages,
  validateTimelineSnapshot,
} from "./chat-schema.js";
import { buildVisibleMessageSnapshots } from "./message-snapshots.js";
import { DesktopMessageTimeline } from "./message-timeline.js";

function allocator() {
  let nextId = 1;
  return {
    allocateMessageId: () => nextId++,
    reserveMessageId(id: number) {
      nextId = Math.max(nextId, id + 1);
    },
  };
}

function createTimeline() {
  return new DesktopMessageTimeline(allocator());
}

function toolBlock(
  toolCallId: string,
  phase: ToolBlockSnapshot["phase"] = "running",
  toolName = "read_file",
): ToolBlockSnapshot {
  return {
    toolCallId,
    toolName,
    phase,
    headline: toolName,
    detailLines: [],
  };
}

function rowToken(message: ConversationMessageSnapshot) {
  if (message.role === "user") return `user:${message.content}`;
  if (message.tool) return `tool:${message.tool.toolCallId}:${message.tool.phase}`;
  if (message.aux?.thinking) return `thinking:${message.aux.thinking}`;
  if (message.aux?.compaction) return `compaction:${message.aux.compaction}`;
  return `${message.pending ? "pending" : "assistant"}:${message.content}`;
}

function visibleRowTokens(messages: ConversationMessageSnapshot[]) {
  return buildVisibleMessageSnapshots({
    messages,
    rewindableMessageIds: new Set(),
  }).map(rowToken);
}

test("late-finalized pre-tool thinking stays above tool preview inserted mid-stream", () => {
  const timeline = createTimeline();
  timeline.beginUserTurn("read again silently");
  timeline.beginAssistantSegment("initial");
  timeline.updatePendingAssistantAux("thinking", "Plan to read the full file without speaking.");
  timeline.upsertToolMessage("read-1", toolBlock("read-1", "preview"));
  timeline.finalizeThinkingSegment("Plan to read the full file without speaking.", "after-stream");
  timeline.updatePendingAssistantAux("thinking", "Finished reading the file.");
  timeline.finalizeThinkingSegment("Finished reading the file.", "after-stream");
  timeline.appendAssistantTextChunk("Finished reading.");
  timeline.completeActiveAssistantSegment();

  const expected = [
    "user:read again silently",
    "thinking:Plan to read the full file without speaking.",
    "tool:read-1:preview",
    "thinking:Finished reading the file.",
    "assistant:Finished reading.",
  ];
  assert.deepEqual(visibleRowTokens(timeline.toMessages()), expected);

  timeline.appendBackgroundCompaction("Read the file");
  assert.deepEqual(visibleRowTokens(timeline.toMessages()), [
    ...expected,
    "compaction:Read the file",
  ]);
});

test("ensureAfterToolsThinkingPlaceholderRow seeds pending row after terminal provider tools", () => {
  const timeline = createTimeline();
  timeline.beginUserTurn("search latest release");
  timeline.beginAssistantSegment("initial");
  timeline.finalizeThinkingSegment("Need web search for current release versions.");
  timeline.upsertToolMessage("web-1", toolBlock("web-1", "succeeded", "web_search"));
  timeline.removePendingAssistantText();
  timeline.ensureAfterToolsThinkingPlaceholderRow();

  const messages = timeline.toMessages();
  assert.deepEqual(
    buildVisibleMessageSnapshots({
      messages,
      livePendingAux: { kind: "thinking", statusText: "| Thinking…" },
      rewindableMessageIds: new Set(),
    }).map(rowToken),
    [
      "user:search latest release",
      "thinking:Need web search for current release versions.",
      "tool:web-1:succeeded",
      "pending:",
    ],
  );
});

test("post-tool thinking aux routes to after-tools row when before-tools body already exists", () => {
  const timeline = createTimeline();
  timeline.beginUserTurn("search again");
  timeline.beginAssistantSegment("initial");
  timeline.updatePendingAssistantAux("thinking", "OK, let me try the fixed search.");
  timeline.appendAssistantTextChunk("OK, let me try the fixed search.");
  timeline.finalizeThinkingSegment("OK, let me try the fixed search.", "before-next-tool");
  timeline.upsertToolMessage("web-1", toolBlock("web-1", "succeeded", "web_search"));
  timeline.updatePendingAssistantAux("thinking", "Search is fixed; summarizing results.");
  timeline.appendAssistantTextChunk("Here is the summary.");
  timeline.finalizeThinkingSegment("Search is fixed; summarizing results.", "after-stream");
  timeline.completeActiveAssistantSegment();

  const messages = timeline.toMessages();
  assert.deepEqual(visibleRowTokens(messages), [
    "user:search again",
    "thinking:OK, let me try the fixed search.",
    "assistant:OK, let me try the fixed search.",
    "tool:web-1:succeeded",
    "thinking:Search is fixed; summarizing results.",
    "assistant:Here is the summary.",
  ]);
});

test("first answer text chunk settles in-flight post-tool thinking without duplicate rows", () => {
  const timeline = createTimeline();
  timeline.beginUserTurn("search release notes");
  timeline.beginAssistantSegment("initial");
  timeline.finalizeThinkingSegment("Need web search first.");
  timeline.upsertToolMessage("web-1", toolBlock("web-1", "succeeded", "web_search"));
  timeline.upsertToolMessage("fetch-1", toolBlock("fetch-1", "succeeded", "web_fetch"));
  timeline.updatePendingAssistantAux("thinking", "Fetched page content; can summarize now.");
  timeline.appendAssistantTextChunk("The release is at V4.");
  timeline.finalizeThinkingSegment("Fetched page content; can summarize now.", "after-stream");
  timeline.completeActiveAssistantSegment();

  const tokens = visibleRowTokens(timeline.toMessages());
  assert.deepEqual(tokens, [
    "user:search release notes",
    "thinking:Need web search first.",
    "tool:web-1:succeeded",
    "tool:fetch-1:succeeded",
    "thinking:Fetched page content; can summarize now.",
    "assistant:The release is at V4.",
  ]);
});

test("fallback tool keys are scoped to the active segment", () => {
  const timeline = createTimeline();
  timeline.beginUserTurn("first turn");
  timeline.beginAssistantSegment("initial");
  timeline.upsertToolMessage("pending:read_file", toolBlock("pending:read_file"));
  timeline.removePendingAssistantText();

  timeline.beginUserTurn("second turn");
  timeline.beginAssistantSegment("initial");
  timeline.upsertToolMessage("pending:read_file", toolBlock("pending:read_file", "succeeded"));
  timeline.removePendingAssistantText();

  assert.deepEqual(timeline.toMessages().map(rowToken), [
    "user:first turn",
    "tool:pending:read_file:running",
    "user:second turn",
    "tool:pending:read_file:succeeded",
  ]);
});

test("built-in tool round-trip keeps interleaved body-tool-body order in one segment", () => {
  const timeline = createTimeline();
  timeline.beginUserTurn("find in page");
  timeline.beginAssistantSegment("initial");
  timeline.appendAssistantTextChunk("Fine, let us give it a try!");
  timeline.upsertToolMessage("find-1", toolBlock("find-1", "failed", "web_search"));
  timeline.appendAssistantTextChunk("It failed, trying again:");
  timeline.upsertToolMessage("find-2", toolBlock("find-2", "succeeded", "web_search"));
  timeline.appendAssistantTextChunk("The second call succeeded.");
  timeline.completeActiveAssistantSegment();

  assert.deepEqual(timeline.toMessages().map(rowToken), [
    "user:find in page",
    "assistant:Fine, let us give it a try!",
    "tool:find-1:failed",
    "assistant:It failed, trying again:",
    "tool:find-2:succeeded",
    "assistant:The second call succeeded.",
  ]);
});

test("materializeCompletedAssistantText does not duplicate before-tools preamble after web search", () => {
  const timeline = createTimeline();
  timeline.beginUserTurn("Did the Acme team also write DemoKit?");
  timeline.beginAssistantSegment("initial");
  timeline.appendAssistantTextChunk("Let me search to confirm who owns these projects.");
  timeline.upsertToolMessage("search-1", toolBlock("search-1", "succeeded", "web_search"));
  timeline.appendAssistantTextChunk("Right, all three are Acme (the Toolkit team) projects.");
  timeline.completeActiveAssistantSegment();
  timeline.materializeCompletedAssistantText(
    "Let me search to confirm who owns these projects.Right, all three are Acme (the Toolkit team) projects.",
  );

  assert.deepEqual(timeline.toMessages().map(rowToken), [
    "user:Did the Acme team also write DemoKit?",
    "assistant:Let me search to confirm who owns these projects.",
    "tool:search-1:succeeded",
    "assistant:Right, all three are Acme (the Toolkit team) projects.",
  ]);
});

test("finalized thinking does not remain duplicated below tool rows", () => {
  const timeline = createTimeline();
  timeline.beginUserTurn("read README.md");
  timeline.beginAssistantSegment("initial");
  timeline.upsertToolMessage("call-1", toolBlock("call-1", "succeeded"));
  timeline.updatePendingAssistantAux("thinking", "Need to inspect README.md first.");
  timeline.finalizeThinkingSegment("Need to inspect README.md first.");
  timeline.appendAssistantTextChunk("I checked README.md.");
  timeline.completeActiveAssistantSegment();

  assert.deepEqual(visibleRowTokens(timeline.toMessages()), [
    "user:read README.md",
    "thinking:Need to inspect README.md first.",
    "tool:call-1:succeeded",
    "assistant:I checked README.md.",
  ]);
});

test("restores thinking around a tool from flat messages with out-of-order IDs", () => {
  const timeline = DesktopMessageTimeline.fromMessages(
    [
      {
        id: 1,
        role: "user",
        content: "read README.md",
        pending: false,
      },
      {
        id: 4,
        role: "assistant",
        content: "",
        aux: { thinking: "Need to inspect README.md first." },
        pending: false,
      },
      {
        id: 3,
        role: "assistant",
        content: "",
        tool: toolBlock("call-1", "succeeded"),
        pending: false,
      },
      {
        id: 6,
        role: "assistant",
        content: "",
        aux: { thinking: "I have read README.md and can summarize it." },
        pending: false,
      },
      {
        id: 5,
        role: "assistant",
        content: "README.md content (lines 1-11): Spirit is an open-source AI Agent.",
        pending: false,
      },
    ],
    allocator(),
  );

  assert.deepEqual(timeline.toMessages().map(rowToken), [
    "user:read README.md",
    "thinking:Need to inspect README.md first.",
    "tool:call-1:succeeded",
    "thinking:I have read README.md and can summarize it.",
    "assistant:README.md content (lines 1-11): Spirit is an open-source AI Agent.",
  ]);
});

test("clears continuation markers across restored turns without rebuilding untouched turns", () => {
  const timeline = createTimeline();
  for (const prompt of ["First", "Second", "Third"]) {
    timeline.beginUserTurn(prompt);
    timeline.beginAssistantSegment();
    timeline.appendAssistantTextChunk("Reply");
    timeline.completeActiveAssistantSegment();
  }

  const snapshot = timeline.snapshot();
  snapshot[0].userRow!.canContinue = true;
  snapshot[2].segments[0].rows[0].canContinue = true;
  const restored = DesktopMessageTimeline.fromSnapshot(snapshot, allocator());
  const previous = restored.snapshot();
  const messages = restored.toMessages();
  const revision = restored.revision();
  assert.deepEqual(
    messages.filter((row) => row.canContinue).map((row) => row.id),
    [1, 6],
  );

  restored.beginUserTurn("Next");
  assert.equal(restored.revision(), revision + 2);
  assert.equal(
    restored.toMessages().some((message) => message.canContinue),
    false,
  );
  assert.equal(restored.snapshot()[1], previous[1]);
  assert.equal(restored.snapshot()[0].userRow?.canContinue, undefined);
  assert.equal(restored.snapshot()[2].segments[0].rows[0].canContinue, undefined);
  assert.equal(previous[0].userRow?.canContinue, true);
  assert.equal(previous[2].segments[0].rows[0].canContinue, true);
});

test("clears a marker from flat history and a marker reassigned to an older reply", () => {
  const timeline = DesktopMessageTimeline.fromMessages(
    [
      { id: 1, role: "user", content: "Read", pending: false },
      { id: 2, role: "assistant", content: "First", pending: false },
      { id: 3, role: "assistant", content: "Second", pending: false, canContinue: true },
    ],
    allocator(),
  );
  assert.equal(timeline.markRowContinuable(2), true);
  assert.equal(timeline.latestContinuableAssistantMessage()?.id, 2);
  timeline.beginUserTurn("Next");
  assert.equal(timeline.latestContinuableAssistantMessage(), undefined);
});

test("restores continuation segments from a snapshot", () => {
  const timeline = createTimeline();
  timeline.beginUserTurn("read README.md");
  timeline.beginAssistantSegment("initial");
  timeline.finalizeThinkingSegment("Need to inspect README.md first.");
  timeline.upsertToolMessage("call-1", toolBlock("call-1", "succeeded"));
  timeline.removePendingAssistantText();
  timeline.beginAssistantSegment("continuation");
  timeline.finalizeThinkingSegment("I have read README.md and can summarize it.");
  timeline.materializeCompletedAssistantText(
    "README.md content (lines 1-11): Spirit is an open-source AI Agent.",
  );

  const restored = DesktopMessageTimeline.fromSnapshot(timeline.snapshot(), allocator());
  assert.equal(restored.snapshot()[0].segments.length, 2);

  assert.deepEqual(restored.toMessages().map(rowToken), [
    "user:read README.md",
    "thinking:Need to inspect README.md first.",
    "tool:call-1:succeeded",
    "thinking:I have read README.md and can summarize it.",
    "assistant:README.md content (lines 1-11): Spirit is an open-source AI Agent.",
  ]);
});

test("hydrated messages can open a continuation segment without reordering restored rows", () => {
  const timeline = DesktopMessageTimeline.fromMessages(
    [
      {
        id: 1,
        role: "user",
        content: "inspect this file",
        pending: false,
      },
      {
        id: 2,
        role: "assistant",
        content: "",
        aux: { thinking: "restored reasoning" },
        pending: false,
      },
      {
        id: 3,
        role: "assistant",
        content: "",
        tool: toolBlock("call-1", "succeeded"),
        pending: false,
        canContinue: true,
      },
    ],
    allocator(),
  );

  assert.equal(timeline.latestContinuableAssistantMessage()?.id, 3);

  timeline.beginAssistantSegment("continuation");
  timeline.finalizeThinkingSegment("continued reasoning");
  timeline.upsertToolMessage("call-2", toolBlock("call-2", "running"));
  timeline.removePendingAssistantText();

  assert.deepEqual(timeline.toMessages().map(rowToken), [
    "user:inspect this file",
    "thinking:restored reasoning",
    "tool:call-1:succeeded",
    "thinking:continued reasoning",
    "tool:call-2:running",
  ]);
});

test("user local file attachments survive timeline round trip", () => {
  const timeline = createTimeline();
  timeline.beginUserTurn("how is this image?", {
    localFileAttachments: [{ path: "/tmp/photo.png", name: "photo.png", isImage: true }],
  });
  timeline.beginAssistantSegment("initial");
  timeline.appendAssistantTextChunk("Looks good.");
  timeline.completeActiveAssistantSegment();

  const messages = timeline.toMessages();
  const rebuilt = DesktopMessageTimeline.fromMessages(messages, allocator());
  assert.deepEqual(rebuilt.toMessages()[0].localFileAttachments, [
    { path: "/tmp/photo.png", name: "photo.png", isImage: true },
  ]);
});

test("interrupted deferred thinking finalizes to one row without duplicate pending aux", () => {
  const timeline = createTimeline();
  const thinking = 'The user just sent "A" — random typing.';
  timeline.beginUserTurn("A");
  timeline.beginAssistantSegment("initial");
  timeline.updatePendingAssistantAux("thinking", thinking);
  // abortConversation: drain remove-pending-assistant before abortActiveAssistantSegment.
  timeline.removePendingAssistantText();
  timeline.finalizeThinkingSegment(thinking, "after-stream");
  timeline.abortActiveAssistantSegment();

  const messages = timeline.toMessages();
  assert.deepEqual(messages.map(rowToken), ["user:A", `thinking:${thinking}`]);
  assert.equal(messages[1].pending, false);
});

test("approval guidance user reply stays after pending tool within the same turn", () => {
  const timeline = createTimeline();
  timeline.beginUserTurn("run a command");
  timeline.beginAssistantSegment("initial");
  timeline.finalizeThinkingSegment("Need to ask which command.");
  timeline.upsertToolMessage("ask-1", toolBlock("ask-1", "succeeded", "ask_questions"));
  timeline.finalizeThinkingSegment("Running echo nb.");
  timeline.upsertToolMessage("shell-1", toolBlock("shell-1", "pending-approval", "shell"));

  timeline.insertApprovalGuidanceUserReply("switch to echo nihao", "shell-1");
  const restored = DesktopMessageTimeline.fromMessages(timeline.toMessages(), allocator());
  assert.equal(restored.snapshot().length, 1);
  assert.deepEqual(
    visibleRowTokens(restored.toMessages()),
    visibleRowTokens(timeline.toMessages()),
  );

  timeline.upsertToolMessage("shell-1", toolBlock("shell-1", "failed", "shell"));
  timeline.finalizeThinkingSegment("Retry with echo nihao.");
  timeline.upsertToolMessage("shell-2", toolBlock("shell-2", "succeeded", "shell"));
  timeline.appendAssistantTextChunk("done");
  timeline.completeActiveAssistantSegment();

  const tokens = visibleRowTokens(timeline.toMessages());
  assert.equal(timeline.snapshot().length, 1);
  assert.equal(tokens.filter((token) => token.startsWith("tool:ask-1")).length, 1);
  assert.equal(tokens.filter((token) => token.startsWith("tool:shell-1")).length, 1);
  assert.ok(tokens.indexOf("user:switch to echo nihao") > tokens.indexOf("tool:shell-1:failed"));
  assert.ok(tokens.indexOf("tool:shell-2:succeeded") > tokens.indexOf("user:switch to echo nihao"));
  assert.equal(tokens.at(-1), "assistant:done");
});

test("markActiveTurnCompleted projects turnCompletedAt onto assistant rows and clears on continuation", () => {
  const timeline = createTimeline();
  timeline.beginUserTurn("hello");
  timeline.beginAssistantSegment("initial");
  timeline.appendAssistantTextChunk("partial");
  timeline.abortActiveAssistantSegment();
  timeline.markActiveTurnCompleted("2026-06-28T12:00:00.000Z", "stopped");

  assert.equal(timeline.snapshot()[0].completedAt, "2026-06-28T12:00:00.000Z");
  assert.equal(timeline.toMessages()[0].turnCompletedAt, undefined);
  assert.equal(timeline.toMessages()[1].turnCompletedAt, "2026-06-28T12:00:00.000Z");

  const fromMessages = DesktopMessageTimeline.fromMessages(timeline.toMessages(), allocator());
  assert.equal(fromMessages.toMessages()[1].turnOutcome, "stopped");
  assert.equal(fromMessages.snapshot()[0].completedAt, "2026-06-28T12:00:00.000Z");
  assert.equal(fromMessages.toMessages()[1].turnCompletedAt, "2026-06-28T12:00:00.000Z");

  timeline.beginAssistantSegment("continuation");
  assert.equal(timeline.snapshot()[0].completedAt, undefined);
  assert.equal(timeline.toMessages()[1].turnCompletedAt, undefined);
  assert.equal(timeline.toMessages()[1].turnOutcome, undefined);

  timeline.appendAssistantTextChunk(" finished");
  timeline.completeActiveAssistantSegment();
  timeline.markActiveTurnCompleted("2026-06-28T12:05:00.000Z", "completed");
  assert.deepEqual(
    timeline.toMessages().map((row) => row.turnOutcome),
    [undefined, "completed", "completed"],
  );
  assert.equal(timeline.toMessages()[1].turnCompletedAt, "2026-06-28T12:05:00.000Z");
});

test("a late background summary follows the final answer without reopening its turn", () => {
  const timeline = createTimeline();
  timeline.beginUserTurn("Check");
  timeline.beginAssistantSegment("initial");
  timeline.upsertToolMessage("read-1", toolBlock("read-1", "succeeded"));
  timeline.removePendingAssistantText();
  timeline.appendAssistantTextChunk("Done");
  timeline.completeActiveAssistantSegment();
  timeline.appendBackgroundCompaction("Checked files");
  const expected = [
    "user:Check",
    "tool:read-1:succeeded",
    "assistant:Done",
    "compaction:Checked files",
  ];
  assert.deepEqual(timeline.toMessages().map(rowToken), expected);
  const persisted = normalizeTimelineSnapshotForPersistence(timeline.snapshot());
  assert.deepEqual(timelinePersistedSnapshotToMessages(persisted).map(rowToken), expected);
  timeline.beginUserTurn("Next");
  timeline.beginAssistantSegment("initial");
  timeline.appendAssistantTextChunk("Updated");
  timeline.completeActiveAssistantSegment();
  assert.deepEqual(timeline.toMessages().slice(-2).map(rowToken), [
    "user:Next",
    "assistant:Updated",
  ]);
});

test("flat rebuild keeps earlier unknown and completed boundaries out of the active response", () => {
  const end = "2026-06-28T12:05:00.000Z";
  const timeline = DesktopMessageTimeline.fromMessages(
    [
      { id: 1, role: "user", content: "First", pending: false },
      { id: 2, role: "assistant", content: "Legacy", pending: false },
      { id: 3, role: "user", content: "Second", pending: false, startedAtMs: 10 },
      {
        id: 4,
        role: "assistant",
        content: "Partial",
        pending: false,
        turnCompletedAt: end,
        turnOutcome: "stopped",
      },
      { id: 5, role: "user", content: "Third", pending: false, startedAtMs: 20 },
    ],
    allocator(),
  );
  assert.equal(timeline.snapshot().at(-1)?.outcome, undefined);
  timeline.beginAssistantSegment();
  timeline.materializeCompletedAssistantText("Done");
  timeline.markActiveTurnCompleted("2026-06-28T12:06:00.000Z", "completed");
  const messages = timelinePersistedSnapshotToMessages(
    normalizeTimelineSnapshotForPersistence(timeline.snapshot()),
  );
  assert.equal(messages.find((row) => row.id === 2)?.turnCompletedAt, undefined);
  assert.equal(messages.find((row) => row.id === 4)?.turnOutcome, "stopped");
  assert.equal(messages.find((row) => row.content === "Done")?.turnOutcome, "completed");
});

function persistedMessages(timeline: DesktopMessageTimeline) {
  const snapshot = normalizeTimelineSnapshotForPersistence(timeline.snapshot());
  validateTimelineSnapshot(snapshot);
  return timelinePersistedSnapshotToMessages(snapshot);
}

test("delivered thread messages split output in order but share the response and checkpoint", () => {
  const timeline = createTimeline();
  timeline.beginUserTurn("Start");
  timeline.beginAssistantSegment();
  timeline.upsertToolMessage("first", toolBlock("first", "succeeded"));
  timeline.appendAssistantTextChunk("Progress");
  const sender = { kind: "thread", threadId: "peer", title: "Related task" } as const;
  const localFileAttachments = [{ path: "/work/notes.txt", name: "notes.txt", isImage: false }];
  const delivered = timeline.insertInTurnUserMessage("Additional context", {
    messageId: 30,
    sender,
    localFileAttachments,
  });
  assert.equal(delivered.id, 30);
  assert.deepEqual(delivered.sender, sender);
  assert.deepEqual(delivered.localFileAttachments, localFileAttachments);
  assert.ok(delivered.startedAtMs !== undefined);
  timeline.insertInTurnUserMessage("More context", { messageId: 25, sender });
  timeline.upsertToolMessage("second", toolBlock("second", "succeeded"));
  timeline.appendAssistantTextChunk("Done");
  assert.ok(timeline.toMessages().every((row) => !row.turnOutcome));
  timeline.completeActiveAssistantSegment();
  const end = "2026-06-28T12:01:00.000Z";
  timeline.markActiveTurnCompleted(end, "completed");
  const rows = timeline.toMessages();
  assert.equal(timeline.persistableTurnCount(), 1);
  assert.deepEqual(rows.map(rowToken), [
    "user:Start",
    "tool:first:succeeded",
    "assistant:Progress",
    "user:Additional context",
    "user:More context",
    "tool:second:succeeded",
    "assistant:Done",
  ]);
  for (const row of rows.filter((row) => row.role === "assistant")) {
    assert.equal(row.turnCompletedAt, end);
    assert.equal(row.turnOutcome, "completed");
  }
  assert.deepEqual(persistedMessages(timeline), rows);
  const flat = DesktopMessageTimeline.fromMessages(rows, allocator());
  assert.deepEqual(flat.toMessages(), rows);
  flat.beginAssistantSegment("continuation");
  assert.ok(flat.toMessages().every((row) => !row.turnOutcome));
});

test("flat replay keeps each request after the preceding tool and final answer", () => {
  const timeline = createTimeline();
  for (const i of [1, 2]) {
    timeline.beginUserTurn("Request " + i);
    timeline.beginAssistantSegment();
    const id = "tool-" + i;
    timeline.upsertToolMessage(id, toolBlock(id, "succeeded"));
    timeline.removePendingAssistantText();
    timeline.appendAssistantTextChunk("Answer " + i);
    timeline.completeActiveAssistantSegment();
    timeline.markActiveTurnCompleted(new Date(i * 1000).toISOString(), "completed");
  }
  const rows = timeline.toMessages();
  const rebuilt = DesktopMessageTimeline.fromMessages(rows, allocator());
  assert.deepEqual(rebuilt.toMessages(), rows);
  assert.deepEqual(persistedMessages(rebuilt), rows);
  rebuilt.beginAssistantSegment("continuation");
  assert.deepEqual(
    rebuilt
      .toMessages()
      .filter((row) => row.tool)
      .map((row) => row.turnOutcome),
    ["completed", undefined],
  );
});

test("clearing a partial body before overflow compaction restarts timing at retry text", () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  onTestFinished(() => clock.mockRestore());
  const timeline = createTimeline();
  timeline.beginUserTurn("Check");
  timeline.beginAssistantSegment();
  const partial = timeline.appendAssistantTextChunk("Discard this");
  assert.equal(partial.startedAtMs, 1000);
  assert.equal(timeline.replaceAssistantText("  ").startedAtMs, undefined);
  clock.mockReturnValue(2000);
  timeline.updatePendingAssistantAux("compacting", "Shortened context");
  timeline.finalizeCompactionSegment("Shortened context");
  clock.mockReturnValue(3000);
  const retry = timeline.appendAssistantTextChunk("Retry");
  assert.equal(retry.id, partial.id);
  assert.equal(retry.startedAtMs, 3000);
  clock.mockReturnValue(4000);
  assert.equal(timeline.replaceAssistantText("Retried").startedAtMs, 3000);
  timeline.completeActiveAssistantSegment();
  timeline.markActiveTurnCompleted(undefined, "completed");
  assert.deepEqual(
    persistedMessages(timeline).map((row) => row.turnOutcome),
    [undefined, "completed", "completed"],
  );
});

test.each(["removed", "empty", "pending"])(
  "Stop before first output survives a %s assistant placeholder",
  (placeholder) => {
    const timeline = createTimeline();
    timeline.beginUserTurn("Start");
    timeline.beginAssistantSegment();
    timeline.upsertToolMessage("read", toolBlock("read", "succeeded"));
    timeline.removePendingAssistantText();
    timeline.abortActiveAssistantSegment();
    timeline.markActiveTurnCompleted("2026-06-28T12:00:00.000Z", "interrupted");
    timeline.beginUserTurn("Next");
    timeline.beginAssistantSegment();
    if (placeholder === "removed") timeline.removePendingAssistantText();
    if (placeholder !== "pending") timeline.abortActiveAssistantSegment();
    const end = "2026-06-28T12:00:01.000Z";
    timeline.markActiveTurnCompleted(end, "stopped");
    const visible = buildVisibleMessageSnapshots({
      messages: timeline.toMessages(),
      rewindableMessageIds: new Set(),
    });
    assert.deepEqual(
      visible.map((row) => row.turnOutcome),
      [undefined, "interrupted", "stopped"],
    );
    assert.equal(visible.at(-1)?.turnCompletedAt, end);
    const rows = persistedMessages(timeline);
    assert.deepEqual(rows, visible);
    const flat = DesktopMessageTimeline.fromMessages(rows, allocator());
    assert.deepEqual(flat.toMessages(), rows);
    flat.beginUserTurn("Another request");
    flat.markActiveTurnCompleted("2026-06-28T12:00:03.000Z", "failed");
    const again = DesktopMessageTimeline.fromMessages(flat.toMessages(), allocator());
    assert.deepEqual(persistedMessages(again).slice(0, 3), rows);
  },
);

test.each(["stopped", "failed"] as const)(
  "manual compaction ending as %s leaves prior work completed",
  (outcome) => {
    const timeline = createTimeline();
    timeline.preserveCompletedResponse();
    assert.deepEqual(timeline.snapshot(), []);
    timeline.beginUserTurn("Inspect");
    timeline.beginAssistantSegment();
    timeline.upsertToolMessage("inspect", toolBlock("inspect", "succeeded"));
    timeline.removePendingAssistantText();
    timeline.materializeCompletedAssistantText("Report");
    timeline.markActiveTurnCompleted("2026-06-28T12:00:00.000Z", "completed");
    const original = timeline.toMessages();
    const cached = timeline.snapshot();
    timeline.preserveCompletedResponse();
    assert.equal(timeline.snapshot()[0]?.completedAt, undefined);
    assert.equal(cached[0]?.outcome, "completed");
    assert.deepEqual(timeline.toMessages(), original);
    timeline.beginAssistantSegment();
    if (outcome === "failed")
      timeline.materializeTurnErrorFailureMessage("Failed", { turnError: true });
    else timeline.abortActiveAssistantSegment();
    timeline.markActiveTurnCompleted("2026-06-28T12:01:00.000Z", outcome);
    assert.deepEqual(timeline.toMessages().slice(0, original.length), original);
    assert.deepEqual(persistedMessages(timeline).slice(0, original.length), original);
  },
);

test("restoring a displaced pre-tool body recovers its late-finalized opening thought", () => {
  const timeline = createTimeline();
  timeline.beginUserTurn("Check the file");
  timeline.beginAssistantSegment();
  timeline.appendAssistantTextChunk("Checking.");
  timeline.upsertToolMessage("read", toolBlock("read", "succeeded"));
  timeline.appendAssistantTextChunk("Done.");
  timeline.finalizeThinkingSegment("Plan", "after-stream");
  timeline.completeActiveAssistantSegment();
  const stored = normalizeTimelineSnapshotForPersistence(timeline.snapshot());
  const rows = stored[0]!.segments[0]!.rows;
  // The tool was inserted in front of an earlier body still carrying deferred reasoning.
  [rows[0], rows[1]] = [rows[1]!, rows[0]!];
  assert.deepEqual(visibleRowTokens(timelinePersistedSnapshotToMessages(stored)), [
    "user:Check the file",
    "thinking:Plan",
    "assistant:Checking.",
    "tool:read:succeeded",
    "assistant:Done.",
  ]);
});

test("multi-round harness turn keeps chronological thinking and text without duplicating earlier segments", () => {
  const timeline = createTimeline();
  timeline.beginUserTurn("run build and tests");
  timeline.beginAssistantSegment("initial");
  timeline.updatePendingAssistantAux("thinking", "Plan the checks.");
  timeline.appendAssistantTextChunk("Starting checks.");
  timeline.finalizeThinkingSegment("Plan the checks.", "before-next-tool");

  // Round 1: tool starts, progress text streams while running, tool completes, then wakeup thinking streams.
  timeline.upsertToolMessage("bg-1", toolBlock("bg-1", "running", "shell"));
  timeline.appendAssistantTextChunk("Building in isolated worktree.");
  timeline.upsertToolMessage("bg-1", toolBlock("bg-1", "succeeded", "shell"));
  timeline.ensureAfterToolsThinkingPlaceholderRow();
  timeline.updatePendingAssistantAux("thinking", "Build passed, run full tests next.");
  // Thinking must stay after the already-emitted progress text, never attached onto it.
  const midTurnMessages = timeline.toMessages();
  assert.equal(midTurnMessages[4].content, "Building in isolated worktree.");
  assert.equal(midTurnMessages[4].aux?.thinking, undefined);
  assert.equal(midTurnMessages[5].aux?.thinking, "Build passed, run full tests next.");

  // Round 2: thinking finalizes before next tool, tool 2 runs and streams progress text.
  timeline.finalizeThinkingSegment("Build passed, run full tests next.", "before-next-tool");
  timeline.upsertToolMessage("bg-2", toolBlock("bg-2", "running", "shell"));
  timeline.appendAssistantTextChunk("Running full test suite.");
  timeline.upsertToolMessage("bg-2", toolBlock("bg-2", "succeeded", "shell"));
  timeline.ensureAfterToolsThinkingPlaceholderRow();

  // Final wakeup: thinking finalizes before final answer (no tool between progress text and final answer).
  timeline.updatePendingAssistantAux("thinking", "All checks passed, summarize.");
  timeline.finalizeThinkingSegment("All checks passed, summarize.", "after-stream");
  timeline.appendAssistantTextChunk("Everything is fixed and verified.");
  timeline.completeActiveAssistantSegment();
  timeline.materializeCompletedAssistantText(
    "Starting checks.Building in isolated worktree.Running full test suite.Everything is fixed and verified.",
  );

  const expected = [
    "user:run build and tests",
    "thinking:Plan the checks.",
    "assistant:Starting checks.",
    "tool:bg-1:succeeded",
    "assistant:Building in isolated worktree.",
    "thinking:Build passed, run full tests next.",
    "tool:bg-2:succeeded",
    "assistant:Running full test suite.",
    "thinking:All checks passed, summarize.",
    "assistant:Everything is fixed and verified.",
  ];
  assert.deepEqual(visibleRowTokens(timeline.toMessages()), expected);

  const restored = DesktopMessageTimeline.fromSnapshot(timeline.snapshot(), allocator());
  assert.deepEqual(visibleRowTokens(restored.toMessages()), expected);
});

test("post-tool text without thinking stays unsplit and non-concatenated final answers are not truncated", () => {
  const noThinking = createTimeline();
  noThinking.beginUserTurn("run");
  noThinking.beginAssistantSegment("initial");
  noThinking.upsertToolMessage("bg-1", toolBlock("bg-1", "running", "shell"));
  noThinking.appendAssistantTextChunk("Building.");
  noThinking.upsertToolMessage("bg-1", toolBlock("bg-1", "succeeded", "shell"));
  noThinking.ensureAfterToolsThinkingPlaceholderRow();
  noThinking.appendAssistantTextChunk(" Done.");
  noThinking.completeActiveAssistantSegment();
  noThinking.materializeCompletedAssistantText("Building. Done.");
  assert.deepEqual(visibleRowTokens(noThinking.toMessages()), [
    "user:run",
    "tool:bg-1:succeeded",
    "assistant:Building. Done.",
  ]);

  const samePrefix = createTimeline();
  samePrefix.beginUserTurn("check");
  samePrefix.beginAssistantSegment("initial");
  samePrefix.upsertToolMessage("t-1", toolBlock("t-1", "succeeded", "shell"));
  samePrefix.appendAssistantTextChunk("All checks passed.");
  samePrefix.upsertToolMessage("t-2", toolBlock("t-2", "succeeded", "shell"));
  samePrefix.appendAssistantTextChunk("All checks passed. Ready.");
  samePrefix.completeActiveAssistantSegment();
  samePrefix.materializeCompletedAssistantText("All checks passed. Ready.");
  assert.deepEqual(visibleRowTokens(samePrefix.toMessages()), [
    "user:check",
    "tool:t-1:succeeded",
    "assistant:All checks passed.",
    "tool:t-2:succeeded",
    "assistant:All checks passed. Ready.",
  ]);
});
