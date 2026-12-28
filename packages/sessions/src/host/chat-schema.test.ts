import assert from "node:assert/strict";
import { test } from "vitest";

import {
  ChatSessionSchemaError,
  normalizeTimelineSnapshotForPersistence,
  timelinePersistedSnapshotToMessages,
  validateTimelineSnapshot,
} from "./chat-schema.js";

function toolRow(toolCallId: string) {
  return {
    rowId: `row-${toolCallId}`,
    messageId: 1,
    turnId: 1,
    segmentId: 1,
    kind: "tool" as const,
    section: "tools" as const,
    createdOrder: 2,
    pending: false,
    tool: {
      toolCallId,
      toolName: "read_file",
      phase: "succeeded" as const,
      headline: "Read file",
      detailLines: [],
      argsExcerpt: "{}",
    },
  };
}

function thinkingRow(thinking: string) {
  return {
    rowId: "row-thinking",
    messageId: 2,
    turnId: 1,
    segmentId: 1,
    kind: "assistant-thinking" as const,
    section: "before-tools" as const,
    createdOrder: 1,
    pending: false,
    aux: { thinking },
  };
}

function textRow(content: string) {
  return {
    rowId: "row-text",
    messageId: 3,
    turnId: 1,
    segmentId: 1,
    kind: "assistant-text" as const,
    section: "after-tools" as const,
    createdOrder: 3,
    content,
    pending: false,
  };
}

function sampleTurn(rows: any[]) {
  return [
    {
      turnId: 1,
      createdOrder: 1,
      userRow: {
        rowId: "row-user",
        messageId: 1,
        turnId: 1,
        kind: "user" as const,
        createdOrder: 0,
        content: "hello",
        pending: false,
      },
      segments: [
        {
          segmentId: 1,
          turnId: 1,
          kind: "initial" as const,
          status: "completed" as const,
          createdOrder: 1,
          rows,
        },
      ],
    },
  ];
}

test("normalizeTimelineSnapshotForPersistence omits empty content for tool and thinking rows", () => {
  const normalized = normalizeTimelineSnapshotForPersistence(
    sampleTurn([
      thinkingRow("reasoning"),
      toolRow("call-1"),
      textRow("answer"),
      {
        rowId: "row-empty-text",
        messageId: 4,
        turnId: 1,
        segmentId: 1,
        kind: "assistant-text",
        section: "after-tools",
        createdOrder: 4,
        content: "",
        pending: false,
      },
    ]) as any,
  );

  const rows = normalized[0].segments[0].rows as any[];
  assert.equal(rows.length, 3);
  assert.equal(rows[0].kind, "assistant-thinking");
  assert.equal("content" in rows[0], false);
  assert.equal(rows[0].aux.thinking, "reasoning");
  assert.equal(rows[1].kind, "tool");
  assert.equal("content" in rows[1], false);
  assert.equal(rows[2].content, "answer");
});

test("validateTimelineSnapshot accepts an empty baseline but rejects malformed snapshots and empty turns", () => {
  assert.doesNotThrow(() => validateTimelineSnapshot([]));
  assert.throws(() => validateTimelineSnapshot({} as never), ChatSessionSchemaError);
  assert.throws(
    () => validateTimelineSnapshot([{ turnId: 1, createdOrder: 0, segments: [] }]),
    /has no persistable rows/,
  );
});

test("validateTimelineSnapshot rejects empty assistant-text and unexpected content on tool rows", () => {
  const valid = normalizeTimelineSnapshotForPersistence(
    sampleTurn([thinkingRow("reasoning"), toolRow("call-1"), textRow("answer")]) as any,
  );
  assert.doesNotThrow(() => validateTimelineSnapshot(valid));

  assert.throws(
    () =>
      validateTimelineSnapshot(
        sampleTurn([
          {
            rowId: "row-empty",
            messageId: 2,
            turnId: 1,
            segmentId: 1,
            kind: "assistant-text",
            section: "after-tools",
            createdOrder: 1,
            content: "",
            pending: false,
          },
        ]),
      ),
    ChatSessionSchemaError,
  );

  assert.throws(
    () =>
      validateTimelineSnapshot(
        sampleTurn([
          {
            ...toolRow("call-1"),
            content: "",
          },
        ]),
      ),
    ChatSessionSchemaError,
  );
});

test("timelineSnapshotToMessages round-trips normalized thinking and tool rows", () => {
  const normalized = normalizeTimelineSnapshotForPersistence(
    sampleTurn([thinkingRow("reasoning"), toolRow("call-1"), textRow("answer")]) as any,
  );
  const messages = timelinePersistedSnapshotToMessages(normalized);
  assert.equal(messages.length, 4);
  assert.equal(messages[1].content, "");
  assert.equal(messages[1].aux?.thinking, "reasoning");
  assert.equal(messages[2].tool?.toolCallId, "call-1");
  assert.equal(messages[3].content, "answer");
});

test("stored timelines keep the sender of a message from another thread", () => {
  const turn = sampleTurn([textRow("answer")]) as any;
  const sender = { kind: "thread", threadId: "thread-2", title: "Install guide" };
  turn[0].userRow.sender = sender;
  const normalized = normalizeTimelineSnapshotForPersistence(turn);
  validateTimelineSnapshot(normalized);
  assert.deepEqual(timelinePersistedSnapshotToMessages(normalized)[0].sender, sender);
});
