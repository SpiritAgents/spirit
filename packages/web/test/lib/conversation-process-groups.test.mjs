import assert from "node:assert/strict";
import { test } from "vitest";

import {
  buildConversationRenderItems,
  findRenderIndexForMessageId,
  isMessageHiddenByProcessGroup,
  isProcessEligibleMetaMessage,
} from "../../src/lib/conversation-process-groups.ts";
import { emptyProcessToolCounts } from "../../src/lib/process-tool-category.ts";

const scopeKey = "main";

test("isProcessEligibleMetaMessage accepts tools and standalone thinking", () => {
  assert.equal(
    isProcessEligibleMetaMessage({
      id: 1,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "read_file", phase: "succeeded", headline: "Viewed", detailLines: [] },
    }),
    true,
  );
  assert.equal(
    isProcessEligibleMetaMessage({
      id: 2,
      role: "assistant",
      content: "",
      pending: false,
      aux: { thinking: "plan" },
    }),
    true,
  );
  assert.equal(
    isProcessEligibleMetaMessage({
      id: 8,
      role: "assistant",
      content: "",
      pending: false,
      aux: { compaction: "compacted context" },
    }),
    false,
  );
  assert.equal(
    isProcessEligibleMetaMessage({
      id: 3,
      role: "assistant",
      content: "answer",
      pending: false,
    }),
    false,
  );
  assert.equal(
    isProcessEligibleMetaMessage({
      id: 4,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "finish_task", phase: "succeeded", headline: "x", detailLines: [] },
    }),
    false,
  );
  assert.equal(
    isProcessEligibleMetaMessage({
      id: 5,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "todo_write", phase: "succeeded", headline: "Write TODO", detailLines: [] },
    }),
    false,
  );
  assert.equal(
    isProcessEligibleMetaMessage({
      id: 6,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "todo_list", phase: "succeeded", headline: "List TODO", detailLines: [] },
    }),
    true,
  );
});

test("buildConversationRenderItems keeps unsealed meta rows exposed at turn end", () => {
  const messages = [
    { id: 1, role: "user", content: "hi", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: true,
      aux: { thinking: "plan" },
    },
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: true,
      tool: { toolName: "read_file", phase: "running", headline: "Viewing", detailLines: [] },
    },
  ];
  const items = buildConversationRenderItems(messages, scopeKey);
  assert.deepEqual(
    items.map((item) => item.kind),
    ["message", "message", "message"],
  );
});

test("buildConversationRenderItems seals meta run before assistant body text", () => {
  const messages = [
    { id: 1, role: "user", content: "hi", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: false,
      aux: { thinking: "plan" },
    },
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "read_file", phase: "succeeded", headline: "Viewed", detailLines: [] },
    },
    {
      id: 4,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "edit_file", phase: "succeeded", headline: "Edited", detailLines: [] },
    },
    { id: 5, role: "assistant", content: "Here is the answer.", pending: false },
  ];
  const items = buildConversationRenderItems(messages, scopeKey);
  assert.deepEqual(
    items.map((item) => item.kind),
    ["message", "process-group", "message"],
  );
  const group = items[1];
  assert.equal(group.kind, "process-group");
  if (group.kind !== "process-group") {
    return;
  }
  assert.deepEqual(group.messageIndices, [1, 2, 3]);
  assert.equal(group.toolCounts.explore, 1);
  assert.equal(group.toolCounts.edit, 1);
  assert.equal(isMessageHiddenByProcessGroup(items, 2), true);
  assert.equal(isMessageHiddenByProcessGroup(items, 5), false);
});

test("buildConversationRenderItems supports body then tools then body in one turn", () => {
  const messages = [
    { id: 1, role: "user", content: "hi", pending: false },
    { id: 2, role: "assistant", content: "First answer.", pending: false },
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "glob", phase: "succeeded", headline: "Matched", detailLines: [] },
    },
    {
      id: 4,
      role: "assistant",
      content: "",
      pending: false,
      aux: { compaction: "compacted context" },
    },
    { id: 5, role: "assistant", content: "Second answer.", pending: false },
  ];
  const items = buildConversationRenderItems(messages, scopeKey);
  assert.deepEqual(
    items.map((item) => item.kind),
    ["message", "message", "process-group", "message", "message"],
  );
  const group = items[2];
  assert.equal(group.kind, "process-group");
  if (group.kind !== "process-group") {
    return;
  }
  assert.deepEqual(group.messageIndices, [2]);
  assert.deepEqual(group.toolCounts, { ...emptyProcessToolCounts(), explore: 1 });
  assert.equal(isMessageHiddenByProcessGroup(items, 2), true);
  assert.equal(isMessageHiddenByProcessGroup(items, 3), false);
});

test("buildConversationRenderItems keeps compaction as standalone message", () => {
  const messages = [
    { id: 1, role: "user", content: "hi", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: false,
      aux: { compaction: "## Context compacted\n\n- summary" },
    },
    { id: 3, role: "assistant", content: "Continued.", pending: false },
  ];
  const items = buildConversationRenderItems(messages, scopeKey);
  assert.deepEqual(
    items.map((item) => item.kind),
    ["message", "message", "message"],
  );
  assert.equal(isMessageHiddenByProcessGroup(items, 1), false);
});

test("buildConversationRenderItems uses scope key in group id", () => {
  const messages = [
    { id: 1, role: "user", content: "hi", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "grep", phase: "succeeded", headline: "Search", detailLines: [] },
    },
    { id: 3, role: "assistant", content: "done", pending: false },
  ];
  const mainItems = buildConversationRenderItems(messages, "main");
  const subagentItems = buildConversationRenderItems(messages, "subagent:abc");
  const mainGroup = mainItems[1];
  const subagentGroup = subagentItems[1];
  assert.equal(mainGroup.kind, "process-group");
  assert.equal(subagentGroup.kind, "process-group");
  if (mainGroup.kind !== "process-group" || subagentGroup.kind !== "process-group") {
    return;
  }
  assert.equal(mainGroup.groupId, "main:process:1");
  assert.notEqual(mainGroup.groupId, subagentGroup.groupId);
});

test("buildConversationRenderItems keeps sealed thinking-only rows as messages", () => {
  const messages = [
    { id: 1, role: "user", content: "hi", pending: false },
    { id: 2, role: "assistant", content: "", pending: false, aux: { thinking: "plan" } },
    { id: 3, role: "assistant", content: "First answer.", pending: false },
    {
      id: 4,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "read_file", phase: "succeeded", headline: "Viewed", detailLines: [] },
    },
    { id: 5, role: "assistant", content: "Second answer.", pending: false },
  ];
  const items = buildConversationRenderItems(messages, scopeKey);
  assert.deepEqual(
    items.map((item) => item.kind),
    ["message", "message", "message", "process-group", "message"],
  );
  assert.equal(isMessageHiddenByProcessGroup(items, 1), false);
  const group = items[3];
  assert.equal(group.kind, "process-group");
  if (group.kind !== "process-group") {
    return;
  }
  assert.deepEqual(group.messageIndices, [3]);
});

test("buildConversationRenderItems assigns unique group ids within one turn", () => {
  const messages = [
    { id: 1, role: "user", content: "hi", pending: false },
    { id: 2, role: "assistant", content: "", pending: false, aux: { thinking: "plan" } },
    { id: 3, role: "assistant", content: "First.", pending: false },
    {
      id: 4,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "read_file", phase: "succeeded", headline: "Viewed", detailLines: [] },
    },
    { id: 5, role: "assistant", content: "", pending: false, aux: { thinking: "more" } },
    { id: 6, role: "assistant", content: "Second.", pending: false },
  ];
  const items = buildConversationRenderItems(messages, scopeKey);
  const groups = items.filter((item) => item.kind === "process-group");
  assert.equal(groups.length, 1);
  if (groups[0]?.kind !== "process-group") {
    return;
  }
  assert.equal(groups[0].groupId, "main:process:3");
  assert.deepEqual(groups[0].messageIndices, [3, 4]);
});

test("buildConversationRenderItems keeps continue thinking before its following body", () => {
  const messages = [
    { id: 1, role: "user", content: "a", pending: false },
    { id: 2, role: "assistant", content: "", pending: false, aux: { thinking: "first plan" } },
    { id: 3, role: "assistant", content: "First answer.", pending: false },
    { id: 4, role: "assistant", content: "", pending: false, aux: { thinking: "continue plan" } },
    { id: 5, role: "assistant", content: "Continued answer.", pending: false },
  ];
  const items = buildConversationRenderItems(messages, scopeKey);
  assert.deepEqual(
    items.map((item) => item.kind),
    ["message", "message", "message", "message", "message"],
  );
  assert.equal(isMessageHiddenByProcessGroup(items, 3), false);
});

test("buildConversationRenderItems merges post-body thinking into the next tool process group", () => {
  const messages = [
    { id: 1, role: "user", content: "hi", pending: false },
    { id: 2, role: "assistant", content: "", pending: false, aux: { thinking: "open" } },
    { id: 3, role: "assistant", content: "Body one.", pending: false },
    { id: 4, role: "assistant", content: "", pending: false, aux: { thinking: "a" } },
    { id: 5, role: "assistant", content: "", pending: false, aux: { thinking: "b" } },
    {
      id: 6,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "read_file", phase: "succeeded", headline: "Viewed", detailLines: [] },
    },
    { id: 7, role: "assistant", content: "Body two.", pending: false },
  ];
  const items = buildConversationRenderItems(messages, scopeKey);
  assert.deepEqual(
    items.map((item) => item.kind),
    ["message", "message", "message", "process-group", "message"],
  );
  assert.equal(isMessageHiddenByProcessGroup(items, 3), true);
  assert.equal(isMessageHiddenByProcessGroup(items, 4), true);
  const group = items[3];
  assert.equal(group.kind, "process-group");
  if (group.kind !== "process-group") {
    return;
  }
  assert.deepEqual(group.messageIndices, [3, 4, 5]);
});

test("buildConversationRenderItems keeps multi-thinking process group before body after continue", () => {
  const messages = [
    { id: 1, role: "user", content: "nih", pending: false },
    { id: 2, role: "assistant", content: "", pending: false, aux: { thinking: "first thought" } },
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: false,
      aux: { thinking: "continued thought" },
    },
    { id: 4, role: "assistant", content: "Hello!", pending: false },
  ];
  const items = buildConversationRenderItems(messages, scopeKey);
  assert.deepEqual(
    items.map((item) => item.kind),
    ["message", "process-group", "message"],
  );
  const group = items[1];
  assert.equal(group.kind, "process-group");
  if (group.kind !== "process-group") {
    return;
  }
  assert.deepEqual(group.messageIndices, [1, 2]);
  assert.equal(isMessageHiddenByProcessGroup(items, 1), true);
  assert.equal(isMessageHiddenByProcessGroup(items, 4), false);
});

test("buildConversationRenderItems keeps todo_write outside process groups", () => {
  const messages = [
    { id: 1, role: "user", content: "hi", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: false,
      aux: { thinking: "plan" },
    },
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "read_file", phase: "succeeded", headline: "Viewed", detailLines: [] },
    },
    {
      id: 4,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "todo_write", phase: "succeeded", headline: "Write TODO", detailLines: [] },
    },
    {
      id: 5,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "edit_file", phase: "succeeded", headline: "Edited", detailLines: [] },
    },
    {
      id: 6,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "todo_list", phase: "succeeded", headline: "List TODO", detailLines: [] },
    },
    { id: 7, role: "assistant", content: "Done.", pending: false },
  ];
  const items = buildConversationRenderItems(messages, scopeKey);
  assert.deepEqual(
    items.map((item) => item.kind),
    ["message", "process-group", "message", "process-group", "message"],
  );
  assert.equal(isMessageHiddenByProcessGroup(items, 3), false);
  assert.equal(isMessageHiddenByProcessGroup(items, 5), true);
  const firstGroup = items[1];
  const secondGroup = items[3];
  assert.equal(firstGroup.kind, "process-group");
  assert.equal(secondGroup.kind, "process-group");
  if (firstGroup.kind !== "process-group" || secondGroup.kind !== "process-group") {
    return;
  }
  assert.deepEqual(firstGroup.messageIndices, [1, 2]);
  assert.equal(firstGroup.toolCounts.explore, 1);
  assert.deepEqual(secondGroup.messageIndices, [4, 5]);
  assert.equal(secondGroup.toolCounts.edit, 1);
  assert.equal(secondGroup.toolCounts.explore, 1);
});

test("subagent tool cards stay outside process groups and run counts", () => {
  const messages = [
    { id: 1, role: "user", content: "Delegate and edit", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "read_file", phase: "succeeded", headline: "Viewed", detailLines: [] },
    },
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: false,
      tool: {
        toolName: "subagent",
        phase: "succeeded",
        headline: "Subagent done",
        detailLines: [],
      },
    },
    {
      id: 4,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "edit_file", phase: "succeeded", headline: "Edited", detailLines: [] },
    },
    { id: 5, role: "assistant", content: "Done.", pending: false },
  ];

  const items = buildConversationRenderItems(messages, scopeKey);

  assert.deepEqual(
    items.map((item) => item.kind),
    ["message", "process-group", "message", "process-group", "message"],
  );
  const readGroup = items[1];
  const editGroup = items[3];
  assert.equal(readGroup.kind, "process-group");
  assert.equal(editGroup.kind, "process-group");
  if (readGroup.kind !== "process-group" || editGroup.kind !== "process-group") {
    return;
  }
  assert.deepEqual(readGroup.messageIndices, [1]);
  assert.equal(readGroup.toolCounts.explore, 1);
  assert.equal(readGroup.toolCounts.other, 0);
  assert.deepEqual(editGroup.messageIndices, [3]);
  assert.equal(editGroup.toolCounts.edit, 1);
  assert.equal(editGroup.toolCounts.other, 0);
  assert.equal(isMessageHiddenByProcessGroup(items, 2), false);
});

test("background task notifications stay outside process groups and run counts", () => {
  const messages = [
    { id: 1, role: "user", content: "Run in the background", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "shell", phase: "succeeded", headline: "Ran", detailLines: [] },
    },
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: false,
      tool: {
        toolName: "shell",
        phase: "succeeded",
        headline: "Shell Completed",
        detailLines: [],
        taskNotification: { eventId: "task_1:completed", origin: "background-task" },
      },
    },
    { id: 4, role: "assistant", content: "The command finished.", pending: false },
  ];
  const items = buildConversationRenderItems(messages, scopeKey);

  assert.deepEqual(
    items.map((item) => item.kind),
    ["message", "process-group", "message", "message"],
  );
  const group = items[1];
  assert.equal(group.kind, "process-group");
  if (group.kind !== "process-group") {
    return;
  }
  assert.deepEqual(group.messageIndices, [1]);
  assert.equal(group.toolCounts.run, 1);
  assert.equal(isMessageHiddenByProcessGroup(items, 2), false);
});

test("findRenderIndexForMessageId maps grouped tools to the process-group row", () => {
  const messages = [
    { id: 1, role: "user", content: "go", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "read_file", toolCallId: "c1" },
    },
    { id: 3, role: "assistant", content: "Done.", pending: false },
  ];
  const items = buildConversationRenderItems(messages, scopeKey);
  assert.deepEqual(findRenderIndexForMessageId(messages, items, 1), { renderIndex: 0 });
  const grouped = findRenderIndexForMessageId(messages, items, 2);
  assert.equal(grouped?.renderIndex, 1);
  assert.equal(typeof grouped?.processGroupId, "string");
  assert.equal(findRenderIndexForMessageId(messages, items, 99), null);
});

test("aux-only runs before a standalone tool row stay ahead of it", () => {
  const messages = [
    { id: 1, role: "user", content: "Do it", pending: false },
    { id: 2, role: "assistant", content: "Sure.", pending: false },
    { id: 3, role: "assistant", content: "", pending: false, aux: { thinking: "first" } },
    {
      id: 4,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "subagent", phase: "succeeded", headline: "Subagent", detailLines: [] },
    },
    { id: 5, role: "assistant", content: "", pending: false, aux: { thinking: "second" } },
    {
      id: 6,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "read_file", phase: "succeeded", headline: "Read", detailLines: [] },
    },
    { id: 7, role: "assistant", content: "Done.", pending: false },
  ];

  const items = buildConversationRenderItems(messages, scopeKey);

  assert.deepEqual(
    items.map((item) =>
      item.kind === "message" ? item.messageIndex : `group:${item.messageIndices.join(",")}`,
    ),
    [0, 1, 2, 3, "group:4,5", 6],
  );
});

function toolMessage(id, tool) {
  return {
    id,
    role: "assistant",
    content: "",
    pending: false,
    tool: { phase: "succeeded", headline: tool.toolName, detailLines: [], ...tool },
  };
}

test("execute renders standalone and its inner calls leave the top-level stream", () => {
  const messages = [
    { id: 1, role: "user", content: "Look around", pending: false },
    { id: 2, role: "assistant", content: "", pending: false, aux: { thinking: "plan" } },
    toolMessage(3, { toolName: "execute", toolCallId: "exec-1" }),
    toolMessage(4, { toolName: "read_file", toolCallId: "exec-1#cm1", parentToolCallId: "exec-1" }),
    toolMessage(5, { toolName: "grep", toolCallId: "exec-1#cm2", parentToolCallId: "exec-1" }),
    { id: 6, role: "assistant", content: "Found it.", pending: false },
  ];

  const items = buildConversationRenderItems(messages, scopeKey);

  assert.deepEqual(
    items.map((item) => (item.kind === "message" ? item.messageIndex : item.kind)),
    [0, 1, 2, 5],
  );
});

test("aux-only runs before a standalone execute are flushed in chronological order", () => {
  const messages = [
    { id: 1, role: "user", content: "Do it", pending: false },
    { id: 2, role: "assistant", content: "Sure.", pending: false },
    { id: 3, role: "assistant", content: "", pending: false, aux: { thinking: "first" } },
    toolMessage(4, { toolName: "execute", toolCallId: "exec-1" }),
    toolMessage(5, { toolName: "edit_file", toolCallId: "exec-1#cm1", parentToolCallId: "exec-1" }),
    { id: 6, role: "assistant", content: "", pending: false, aux: { thinking: "second" } },
    toolMessage(7, { toolName: "execute", toolCallId: "exec-2" }),
    { id: 8, role: "assistant", content: "Done.", pending: false },
  ];

  const items = buildConversationRenderItems(messages, scopeKey);

  assert.deepEqual(
    items.map((item) =>
      item.kind === "message" ? item.messageIndex : `group:${item.messageIndices.join(",")}`,
    ),
    [0, 1, 2, 3, 5, 6, 7],
  );
});

test("a thought between standalone execute groups renders as its own Thinking row", () => {
  const messages = [
    { id: 1, role: "user", content: "Tour the project", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "I will look around.",
      pending: false,
      aux: { thinking: "plan" },
    },
    toolMessage(3, { toolName: "execute", toolCallId: "exec-1" }),
    toolMessage(4, { toolName: "read_file", toolCallId: "exec-1#cm1", parentToolCallId: "exec-1" }),
    { id: 5, role: "assistant", content: "", pending: false, aux: { thinking: "dig deeper" } },
    toolMessage(6, { toolName: "execute", toolCallId: "exec-2" }),
    toolMessage(7, { toolName: "grep", toolCallId: "exec-2#cm1", parentToolCallId: "exec-2" }),
    { id: 8, role: "assistant", content: "Here is the summary.", pending: false },
  ];

  const items = buildConversationRenderItems(messages, scopeKey);

  assert.deepEqual(
    items.map((item) =>
      item.kind === "message" ? item.messageIndex : `group:${item.messageIndices.join(",")}`,
    ),
    [0, 1, 2, 4, 5, 7],
  );
});
