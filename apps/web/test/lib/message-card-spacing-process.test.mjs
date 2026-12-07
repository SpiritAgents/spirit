import assert from "node:assert/strict";
import { test } from "vitest";

import {
  conversationRenderItemGapBeforePx,
  shouldTightenAfterPreviousMetaMessage,
  shouldTightenAfterPreviousRenderItem,
  shouldTightenBodyAfterPreviousMeta,
} from "../../src/lib/message-card-spacing.ts";
import { conversationRenderItemGapBeforePxAt } from "../../src/lib/conversation-virtual-row-size.ts";

test("process groups tighten both gray cards and body text", () => {
  const messages = [
    { id: 1, role: "user", content: "hi", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "read_file", phase: "succeeded", headline: "Viewed", detailLines: [] },
    },
    { id: 3, role: "assistant", content: "Answer", pending: false },
  ];
  const previousItem = {
    kind: "process-group",
    groupId: "main:process:2",
    messageIndices: [1],
    toolCounts: {
      explore: 1,
      view: 0,
      create: 0,
      edit: 0,
      delete: 0,
      ask: 0,
      diagnose: 0,
      generate: 0,
      run: 0,
      delegate: 0,
      other: 0,
    },
  };
  assert.equal(shouldTightenAfterPreviousRenderItem(previousItem, messages[2], messages), false);
  assert.equal(shouldTightenBodyAfterPreviousMeta(previousItem, messages[2], messages), true);

  const thought = {
    id: 4,
    role: "assistant",
    content: "",
    pending: false,
    aux: { thinking: "Checking the result." },
  };
  assert.equal(shouldTightenAfterPreviousRenderItem(previousItem, thought, messages), true);
  assert.equal(shouldTightenBodyAfterPreviousMeta(previousItem, thought, messages), false);
});

test("shouldTightenAfterPreviousMetaMessage packs continued Thought rows", () => {
  const messages = [
    { id: 1, role: "user", content: "nih", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: false,
      aux: { thinking: "Interrupted reasoning." },
    },
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: true,
      aux: { thinking: "Continued reasoning." },
    },
  ];

  assert.equal(shouldTightenAfterPreviousMetaMessage(messages[1], messages[2]), true);

  const currentWithBody = {
    ...messages[2],
    content: "Hello",
  };
  assert.equal(shouldTightenAfterPreviousMetaMessage(messages[1], currentWithBody), false);
});

test("shouldTightenAfterPreviousMetaMessage packs tool-turn Thought→Thinking", () => {
  const messages = [
    { id: 1, role: "user", content: "hi", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "read_file", phase: "running", headline: "read", detailLines: [] },
    },
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: false,
      aux: { thinking: "Planning which lines to read." },
    },
    {
      id: 4,
      role: "assistant",
      content: "",
      pending: true,
      aux: { thinking: "Reading the rest of the file now." },
    },
  ];

  assert.equal(shouldTightenAfterPreviousMetaMessage(messages[2], messages[3]), true);
});

test("gray card spacing includes tools, notifications, and finish_task notices", () => {
  const messages = [
    {
      id: 1,
      role: "assistant",
      content: "",
      pending: false,
      aux: { thinking: "Planning." },
    },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "read_file", phase: "succeeded", headline: "Read", detailLines: [] },
    },
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: false,
      tool: {
        toolName: "shell",
        phase: "succeeded",
        headline: "Ran",
        detailLines: [],
        taskNotification: { restored: false },
      },
    },
    {
      id: 4,
      role: "assistant",
      content: "",
      pending: false,
      aux: { finishTaskNotice: "Task complete." },
    },
    {
      id: 5,
      role: "assistant",
      content: "",
      pending: false,
      aux: { compaction: "Compacted." },
    },
    { id: 6, role: "assistant", content: "Answer", pending: false },
  ];
  const items = messages.map((_, messageIndex) => ({ kind: "message", messageIndex }));

  assert.deepEqual(
    items.map((_, index) => conversationRenderItemGapBeforePxAt(index, items, messages)),
    [0, 12, 12, 12, 12, 12],
  );
});

test("conversationRenderItemGapBeforePx maps virtual row spacing", () => {
  assert.equal(
    conversationRenderItemGapBeforePx({
      isFirst: true,
      tightenAfterPreviousMeta: false,
      tightenBodyAfterPreviousMeta: false,
      tightenMetaAfterPreviousBody: false,
    }),
    0,
  );
  assert.equal(
    conversationRenderItemGapBeforePx({
      isFirst: false,
      tightenAfterPreviousMeta: false,
      tightenBodyAfterPreviousMeta: false,
      tightenMetaAfterPreviousBody: false,
    }),
    24,
  );
  assert.equal(
    conversationRenderItemGapBeforePx({
      isFirst: false,
      tightenAfterPreviousMeta: true,
      tightenBodyAfterPreviousMeta: false,
      tightenMetaAfterPreviousBody: false,
    }),
    12,
  );
  assert.equal(
    conversationRenderItemGapBeforePx({
      isFirst: false,
      tightenAfterPreviousMeta: false,
      tightenBodyAfterPreviousMeta: true,
      tightenMetaAfterPreviousBody: false,
    }),
    12,
  );
});

test("standalone tool rows keep the tool rhythm before body text and the live Thinking placeholder", () => {
  const messages = [
    { id: 1, role: "user", content: "hi", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "subagent", phase: "succeeded", headline: "Subagent", detailLines: [] },
    },
    { id: 3, role: "assistant", content: "", pending: true },
  ];
  const items = messages.map((_, messageIndex) => ({ kind: "message", messageIndex }));
  assert.deepEqual(
    items.map((_, index) => conversationRenderItemGapBeforePxAt(index, items, messages)),
    [0, 24, 12],
  );

  const answered = [
    ...messages.slice(0, 2),
    { id: 3, role: "assistant", content: "Done", pending: false },
  ];
  assert.deepEqual(
    items.map((_, index) => conversationRenderItemGapBeforePxAt(index, items, answered)),
    [0, 24, 12],
  );
});

test("body text after body text or a user message keeps the normal gap", () => {
  const messages = [
    { id: 1, role: "user", content: "hi", pending: false },
    { id: 2, role: "assistant", content: "First", pending: false },
    { id: 3, role: "assistant", content: "Second", pending: false },
  ];
  const items = messages.map((_, messageIndex) => ({ kind: "message", messageIndex }));
  assert.deepEqual(
    items.map((_, index) => conversationRenderItemGapBeforePxAt(index, items, messages)),
    [0, 24, 24],
  );
});

test("gray meta rows after assistant body text keep the compact rhythm", () => {
  const messages = [
    { id: 1, role: "user", content: "hi", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "I will look around.",
      pending: false,
      aux: { thinking: "plan" },
    },
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "subagent", phase: "succeeded", headline: "Subagent", detailLines: [] },
    },
    { id: 4, role: "assistant", content: "Halfway there.", pending: false },
    { id: 5, role: "assistant", content: "", pending: false, aux: { thinking: "next step" } },
    { id: 6, role: "user", content: "thanks", pending: false },
  ];
  const items = messages.map((_, messageIndex) => ({ kind: "message", messageIndex }));
  assert.deepEqual(
    items.map((_, index) => conversationRenderItemGapBeforePxAt(index, items, messages)),
    [0, 24, 12, 12, 12, 24],
  );
});

test("conversationRenderItemGapBeforePx tightens gray meta after body text", () => {
  assert.equal(
    conversationRenderItemGapBeforePx({
      isFirst: false,
      tightenAfterPreviousMeta: false,
      tightenBodyAfterPreviousMeta: false,
      tightenMetaAfterPreviousBody: true,
    }),
    12,
  );
});
