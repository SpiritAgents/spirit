import assert from "node:assert/strict";
import { test } from "vitest";

import {
  ChatSessionSchemaError,
  normalizeTimelineSnapshotForPersistence,
  timelinePersistedSnapshotToMessages,
  validateTimelineSnapshotV2,
} from "../../../../packages/sessions/dist/host/chat-schema.js";

function toolRow(toolCallId) {
  return {
    rowId: `row-${toolCallId}`,
    messageId: 1,
    turnId: 1,
    segmentId: 1,
    kind: "tool",
    section: "tools",
    createdOrder: 2,
    pending: false,
    tool: {
      toolCallId,
      toolName: "read_file",
      phase: "succeeded",
      headline: "Read file",
      detailLines: [],
      argsExcerpt: "{}",
    },
  };
}

function thinkingRow(thinking) {
  return {
    rowId: "row-thinking",
    messageId: 2,
    turnId: 1,
    segmentId: 1,
    kind: "assistant-thinking",
    section: "before-tools",
    createdOrder: 1,
    pending: false,
    aux: { thinking },
  };
}

function textRow(content) {
  return {
    rowId: "row-text",
    messageId: 3,
    turnId: 1,
    segmentId: 1,
    kind: "assistant-text",
    section: "after-tools",
    createdOrder: 3,
    content,
    pending: false,
  };
}

function sampleTurn(rows) {
  return [
    {
      turnId: 1,
      createdOrder: 1,
      userRow: {
        rowId: "row-user",
        messageId: 1,
        turnId: 1,
        kind: "user",
        createdOrder: 0,
        content: "hello",
        pending: false,
      },
      segments: [
        {
          segmentId: 1,
          turnId: 1,
          kind: "initial",
          status: "completed",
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
    ]),
  );

  const rows = normalized[0].segments[0].rows;
  assert.equal(rows.length, 3);
  assert.equal(rows[0].kind, "assistant-thinking");
  assert.equal("content" in rows[0], false);
  assert.equal(rows[0].aux.thinking, "reasoning");
  assert.equal(rows[1].kind, "tool");
  assert.equal("content" in rows[1], false);
  assert.equal(rows[2].content, "answer");
});

test("validateTimelineSnapshotV2 rejects empty assistant-text and legacy content on tool rows", () => {
  const valid = normalizeTimelineSnapshotForPersistence(
    sampleTurn([thinkingRow("reasoning"), toolRow("call-1"), textRow("answer")]),
  );
  assert.doesNotThrow(() => validateTimelineSnapshotV2(valid));

  assert.throws(
    () =>
      validateTimelineSnapshotV2(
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
      validateTimelineSnapshotV2(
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
    sampleTurn([thinkingRow("reasoning"), toolRow("call-1"), textRow("answer")]),
  );
  const messages = timelinePersistedSnapshotToMessages(normalized);
  assert.equal(messages.length, 4);
  assert.equal(messages[1].content, "");
  assert.equal(messages[1].aux?.thinking, "reasoning");
  assert.equal(messages[2].tool?.toolCallId, "call-1");
  assert.equal(messages[3].content, "answer");
});

test("user row chipNavigateMeta survives persist hydrate and message projection", () => {
  const chipNavigateMeta = [
    { kind: "workspaceFile", sourceTabId: "tab-files-1" },
    {
      kind: "messageQuote",
      quoteSessionId: "/tmp/chats/chat-1.json",
      quoteMessageId: 7,
      quoteOrigin: "side-chat",
    },
  ];
  const persisted = normalizeTimelineSnapshotForPersistence([
    {
      turnId: 1,
      createdOrder: 1,
      userRow: {
        rowId: "row-user",
        messageId: 1,
        turnId: 1,
        kind: "user",
        createdOrder: 0,
        content: "see file",
        pending: false,
        chipNavigateMeta,
      },
      segments: [],
    },
  ]);
  assert.deepEqual(persisted[0].userRow.chipNavigateMeta, chipNavigateMeta);

  const messages = timelinePersistedSnapshotToMessages(persisted);
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0].chipNavigateMeta, chipNavigateMeta);
});

test("turn completedAt survives persist hydrate and omits legacy undefined turns", () => {
  const completedAt = "2026-06-28T12:34:56.000Z";
  const persisted = normalizeTimelineSnapshotForPersistence([
    {
      turnId: 1,
      createdOrder: 1,
      completedAt,
      userRow: {
        rowId: "row-1",
        messageId: 1,
        turnId: 1,
        kind: "user",
        createdOrder: 0,
        content: "first",
        pending: false,
      },
      segments: [
        {
          segmentId: 1,
          turnId: 1,
          kind: "initial",
          status: "completed",
          createdOrder: 1,
          rows: [
            {
              rowId: "row-2",
              messageId: 2,
              turnId: 1,
              segmentId: 1,
              kind: "assistant-text",
              section: "before-tools",
              createdOrder: 2,
              content: "done",
              pending: false,
            },
          ],
        },
      ],
    },
    {
      turnId: 2,
      createdOrder: 3,
      userRow: {
        rowId: "row-3",
        messageId: 3,
        turnId: 2,
        kind: "user",
        createdOrder: 3,
        content: "legacy",
        pending: false,
      },
      segments: [
        {
          segmentId: 2,
          turnId: 2,
          kind: "initial",
          status: "completed",
          createdOrder: 4,
          rows: [
            {
              rowId: "row-4",
              messageId: 4,
              turnId: 2,
              segmentId: 2,
              kind: "assistant-text",
              section: "before-tools",
              createdOrder: 5,
              content: "legacy reply",
              pending: false,
            },
          ],
        },
      ],
    },
  ]);

  validateTimelineSnapshotV2(persisted);
  assert.equal(persisted[0].completedAt, completedAt);
  assert.equal("completedAt" in persisted[1], false);

  const messages = timelinePersistedSnapshotToMessages(persisted);
  assert.equal(messages[0].turnCompletedAt, undefined);
  assert.equal(messages[1].turnCompletedAt, completedAt);
  assert.equal(messages[3].turnCompletedAt, undefined);
});
