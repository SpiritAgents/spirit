import assert from "node:assert/strict";
import { test } from "vitest";

import {
  buildConversationRenderItems,
  findRenderIndexForMessageId,
  isMessageHiddenByProcessGroup,
  isProcessEligibleMetaMessage,
} from "../../src/lib/conversation-process-groups.ts";
import { collectExecuteChildTools } from "../../src/lib/execute-tool-group.ts";
import { emptyProcessToolCounts } from "../../src/lib/process-tool-category.ts";
import { estimateConversationRenderItemHeight } from "../../src/lib/conversation-virtual-row-size.ts";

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
      tool: { toolName: "todo_write", phase: "succeeded", headline: "x", detailLines: [] },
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

test("live function tools group in timeline order from the first preview through body text", () => {
  const start = [
    { id: 1, role: "user", content: "Explore", pending: false },
    { id: 2, role: "assistant", content: "", pending: true, aux: { thinking: "plan" } },
  ];
  const initial = buildConversationRenderItems(start, scopeKey, { isBusy: true });
  assert.deepEqual(initial[1], { kind: "message", messageIndex: 1 });

  const beforeTools = [start[0], { ...start[1], pending: false }];
  const preview = buildConversationRenderItems(
    [...beforeTools, toolMessage(3, { toolName: "web_search", phase: "preview" })],
    scopeKey,
  );
  assert.equal(preview[1].kind, "process-group");
  assert.equal(preview[1].running, true);
  assert.deepEqual(preview[1].messageIndices, [1, 2]);

  const functions = [
    ...beforeTools,
    toolMessage(3, { toolName: "web_search" }),
    toolMessage(4, { toolName: "lookup", phase: "running" }),
  ];
  const items = buildConversationRenderItems(functions, scopeKey);
  assert.equal(items.length, 2);
  assert.equal(items[1].groupId, preview[1].groupId);
  assert.deepEqual(items[1].messageIndices, [1, 2, 3]);
  assert.equal(items[1].toolCounts.explore, 1);
  assert.equal(items[1].toolCounts.other, 1);

  const mixed = [
    ...functions.slice(0, -1),
    toolMessage(4, { toolName: "lookup" }),
    toolMessage(5, { toolName: "execute", toolCallId: "exec" }),
    toolMessage(6, { toolName: "shell", parentToolCallId: "exec" }),
    toolMessage(7, { toolName: "web_search" }),
  ];
  const waiting = buildConversationRenderItems(mixed, scopeKey, { isBusy: true });
  assert.equal(waiting[1].groupId, preview[1].groupId);
  assert.deepEqual(waiting[1].messageIndices, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(waiting[1].elidedMessageIndices, [4]);
  assert.equal(waiting[1].awaitingModel, true);
  assert.equal(waiting[1].running, undefined);

  const answered = buildConversationRenderItems(
    [...mixed, { id: 8, role: "assistant", content: "Here", pending: true }],
    scopeKey,
    { isBusy: true },
  );
  assert.equal(answered[1].groupId, preview[1].groupId);
  assert.equal(answered[1].sealed, true);
  assert.equal(answered[1].awaitingModel, undefined);
  assert.deepEqual(answered[2], { kind: "message", messageIndex: 7 });
});

test("only the active tail group waits for model output across queued prompts and standalone cards", () => {
  const tools = [
    toolMessage(1, { toolName: "read_file" }),
    toolMessage(2, { toolName: "subagent" }),
    toolMessage(3, { toolName: "edit_file" }),
  ];
  const queued = { id: 4, role: "user", content: "Next", pending: false, queued: true };
  const live = buildConversationRenderItems([...tools, queued], scopeKey, { isBusy: true });
  assert.equal(live[0].awaitingModel, undefined);
  assert.equal(live[2].awaitingModel, true);
  assert.equal(buildConversationRenderItems(tools, scopeKey)[2].awaitingModel, undefined);

  const compacting = buildConversationRenderItems(
    [...tools, { id: 5, role: "assistant", content: "", pending: true }],
    scopeKey,
    { isBusy: true, pendingAuxKind: "compacting" },
  );
  assert.equal(compacting[2].awaitingModel, undefined);
  assert.deepEqual(compacting[3], { kind: "message", messageIndex: 3 });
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

test("generated media stays outside every group, whichever execute produced it", () => {
  const settled = { phase: "succeeded" };
  const running = { phase: "running" };
  const background = { phase: "succeeded", backgroundTask: { id: "bg-1", status: "running" } };
  const layout = (first, second) =>
    buildConversationRenderItems(
      [
        { id: 1, role: "user", content: "Illustrate", pending: false },
        toolMessage(2, { toolName: "read_file" }),
        toolMessage(3, { toolName: "tool_call", artifact: "image" }),
        toolMessage(4, { toolName: "execute", toolCallId: "a", ...first }),
        toolMessage(5, { toolName: "tool_call", artifact: "image", parentToolCallId: "a" }),
        toolMessage(6, { toolName: "execute", toolCallId: "b", ...second }),
        toolMessage(7, { toolName: "grep", parentToolCallId: "b" }),
        toolMessage(8, { toolName: "tool_call", artifact: "video", parentToolCallId: "b" }),
      ],
      scopeKey,
    ).map((item) =>
      item.kind === "message" ? item.messageIndex : `group:${item.messageIndices.join(",")}`,
    );

  assert.deepEqual(layout(settled, settled), [0, "group:1", 2, 4, "group:5,6", 7]);
  assert.deepEqual(layout(settled, background), [0, "group:1", 2, 4, 5, 7]);
  assert.deepEqual(layout(running, running), [0, "group:1", 2, 3, 4, 5, 7]);
});

test("replayed MCP arguments determine the initial media frame size across orientations and result counts", () => {
  const estimate = (artifact, argsExcerpt, paths = []) => {
    const messages = [
      toolMessage(1, { toolName: "tool_call", artifact, argsExcerpt, imagePaths: paths }),
    ];
    return estimateConversationRenderItemHeight(
      0,
      buildConversationRenderItems(messages, scopeKey),
      messages,
    );
  };
  const target = (options) =>
    JSON.stringify({
      provider: "mcp",
      server: "studio",
      tool: "render",
      arguments: options,
    });
  const square = estimate("image", target({}));
  const wide = estimate("image", target({ size: "1536x1024" }));
  const tall = estimate("video", target({ aspect_ratio: "2:3" }));
  assert.ok(wide < square && square < tall);
  assert.equal(estimate("image", "{"), square);
  assert.equal(estimate("image", target({ size: "1024x0" })), square);
  assert.equal(estimate("image", target({}), ["/a.png", "/a.png"]), square);
  assert.ok(estimate("image", target({}), ["/a.png", "/b.png"]) < square);
});

test("a standalone execute does not list the media it surfaces in the stream", () => {
  const messages = [
    toolMessage(1, { toolName: "execute", toolCallId: "a", backgroundTask: { id: "bg-1" } }),
    toolMessage(2, { toolName: "read_file", parentToolCallId: "a" }),
    toolMessage(3, { toolName: "tool_call", artifact: "video", parentToolCallId: "a" }),
  ];
  assert.deepEqual(
    collectExecuteChildTools(messages)
      .get("a")
      .map((tool) => tool.toolName),
    ["read_file"],
  );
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

test("foreground execute unwraps into the sealed process group with preceding thought", () => {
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
    [0, "process-group", 5],
  );
  const group = items[1];
  assert.equal(group.kind, "process-group");
  if (group.kind !== "process-group") {
    return;
  }
  assert.deepEqual(group.messageIndices, [1, 2, 3, 4]);
  assert.deepEqual(group.elidedMessageIndices, [2]);
  assert.equal(group.toolCounts.explore, 2);
  assert.equal(group.toolCounts.other, 0);
  assert.equal(group.sealed, true);
});

test("adjacent foreground executes and interleaved thoughts merge into one process group", () => {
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
    [0, 1, "group:2,3,4,5,6", 7],
  );
  const group = items[2];
  assert.equal(group.kind, "process-group");
  if (group.kind !== "process-group") {
    return;
  }
  assert.deepEqual(group.elidedMessageIndices, [2, 5]);
  assert.equal(group.toolCounts.explore, 2);
  assert.equal(group.toolCounts.other, 0);
});

test("live foreground executes retain streaming reasoning in the same group", () => {
  const messages = [
    { id: 1, role: "user", content: "Explore", pending: false },
    { id: 2, role: "assistant", content: "", pending: false, aux: { thinking: "step 1" } },
    toolMessage(3, { toolName: "execute", toolCallId: "exec-1", phase: "succeeded" }),
    toolMessage(4, { toolName: "read_file", toolCallId: "exec-1#cm1", parentToolCallId: "exec-1" }),
    toolMessage(5, { toolName: "execute", toolCallId: "exec-2", phase: "running" }),
    toolMessage(6, {
      toolName: "grep",
      toolCallId: "exec-2#cm1",
      parentToolCallId: "exec-2",
      phase: "running",
    }),
  ];

  const liveItems = buildConversationRenderItems(messages, scopeKey);
  assert.deepEqual(
    liveItems.map((item) => (item.kind === "message" ? item.messageIndex : item.kind)),
    [0, "process-group"],
  );
  const liveGroup = liveItems[1];
  assert.equal(liveGroup.kind, "process-group");
  if (liveGroup.kind !== "process-group") {
    return;
  }
  assert.equal(liveGroup.sealed, false);
  assert.equal(liveGroup.running, true);
  assert.equal(liveGroup.activeExecuteToolCallId, "exec-2");
  assert.equal(liveGroup.toolCounts.explore, 2);

  const thinkingNext = [
    ...messages.slice(0, 4),
    toolMessage(5, { toolName: "execute", toolCallId: "exec-2", phase: "succeeded" }),
    toolMessage(6, {
      toolName: "grep",
      toolCallId: "exec-2#cm1",
      parentToolCallId: "exec-2",
      phase: "succeeded",
    }),
    {
      id: 7,
      role: "assistant",
      content: "",
      pending: true,
      aux: { thinking: "synthesizing results" },
    },
  ];
  const withPendingThinking = buildConversationRenderItems(thinkingNext, scopeKey);
  assert.deepEqual(
    withPendingThinking.map((item) => (item.kind === "message" ? item.messageIndex : item.kind)),
    [0, "process-group"],
  );
  assert.equal(withPendingThinking[1].groupId, liveGroup.groupId);
  assert.deepEqual(withPendingThinking[1].messageIndices, [1, 2, 3, 4, 5, 6]);
  assert.equal(withPendingThinking[1].awaitingModel, true);
  assert.equal(withPendingThinking[1].activeExecuteToolCallId, undefined);
});

test("backgrounded execute stays standalone, splits foreground groups, and absorbs later inner calls", () => {
  const bgTask = {
    taskId: "bg-1",
    kind: "execute",
    status: "running",
    input: "while (true) {}",
    startedAtUnixMs: 1,
  };
  const messages = [
    { id: 1, role: "user", content: "Run and watch", pending: false },
    toolMessage(2, { toolName: "execute", toolCallId: "exec-1" }),
    toolMessage(3, { toolName: "read_file", toolCallId: "exec-1#cm1", parentToolCallId: "exec-1" }),
    toolMessage(4, {
      toolName: "execute",
      toolCallId: "exec-bg",
      phase: "succeeded",
      backgroundTask: bgTask,
    }),
    toolMessage(5, {
      toolName: "shell",
      toolCallId: "exec-bg#cm1",
      parentToolCallId: "exec-bg",
    }),
    toolMessage(6, { toolName: "execute", toolCallId: "exec-2" }),
    toolMessage(7, { toolName: "grep", toolCallId: "exec-2#cm1", parentToolCallId: "exec-2" }),
    // Async loop tool emitted by exec-bg in the middle of exec-2 must not split exec-2's group.
    toolMessage(8, {
      toolName: "shell",
      toolCallId: "exec-bg#cm2",
      parentToolCallId: "exec-bg",
    }),
    toolMessage(9, { toolName: "edit_file", toolCallId: "exec-2#cm2", parentToolCallId: "exec-2" }),
    { id: 10, role: "assistant", content: "Started watcher and updated file.", pending: false },
  ];

  const items = buildConversationRenderItems(messages, scopeKey);

  assert.deepEqual(
    items.map((item) =>
      item.kind === "message" ? item.messageIndex : `group:${item.messageIndices.join(",")}`,
    ),
    [0, "group:1,2", 3, "group:5,6,8", 9],
  );
});

test("concurrently running foreground executes stay standalone until at most one remains running", () => {
  const messages = [
    { id: 1, role: "user", content: "Parallel", pending: false },
    toolMessage(2, { toolName: "execute", toolCallId: "exec-a", phase: "running" }),
    toolMessage(3, { toolName: "execute", toolCallId: "exec-b", phase: "running" }),
    toolMessage(4, {
      toolName: "read_file",
      toolCallId: "exec-a#cm1",
      parentToolCallId: "exec-a",
    }),
    toolMessage(5, {
      toolName: "grep",
      toolCallId: "exec-b#cm1",
      parentToolCallId: "exec-b",
    }),
  ];

  const bothRunning = buildConversationRenderItems(messages, scopeKey);
  assert.deepEqual(
    bothRunning.map((item) => (item.kind === "message" ? item.messageIndex : item.kind)),
    [0, 1, 2],
  );

  // Once exec-a finishes in the foreground, only exec-b is running so both merge cleanly.
  const oneRunning = messages.map((message) =>
    message.id === 2 ? { ...message, tool: { ...message.tool, phase: "succeeded" } } : message,
  );
  const merged = buildConversationRenderItems(oneRunning, scopeKey);
  assert.deepEqual(
    merged.map((item) => (item.kind === "message" ? item.messageIndex : item.kind)),
    [0, "process-group"],
  );
  const group = merged[1];
  assert.equal(group.kind, "process-group");
  if (group.kind === "process-group") {
    assert.equal(group.activeExecuteToolCallId, "exec-b");
    assert.equal(group.toolCounts.explore, 2);
  }
});

test("unwrapped foreground execute surfaces inner subagent and mcpApp inline and splits groups", () => {
  const messages = [
    { id: 1, role: "user", content: "Delegate", pending: false },
    toolMessage(2, { toolName: "execute", toolCallId: "exec-1", phase: "running" }),
    toolMessage(3, { toolName: "read_file", toolCallId: "exec-1#cm1", parentToolCallId: "exec-1" }),
    toolMessage(4, { toolName: "subagent", toolCallId: "exec-1#cm2", parentToolCallId: "exec-1" }),
    toolMessage(5, {
      toolName: "edit_file",
      toolCallId: "exec-1#cm3",
      parentToolCallId: "exec-1",
      phase: "running",
    }),
  ];

  const items = buildConversationRenderItems(messages, scopeKey);

  assert.deepEqual(
    items.map((item) =>
      item.kind === "message" ? item.messageIndex : `group:${item.messageIndices.join(",")}`,
    ),
    [0, "group:1,2", 3, "group:4"],
  );
  const leadingGroup = items[1];
  const trailingGroup = items[3];
  assert.equal(leadingGroup.kind, "process-group");
  assert.equal(trailingGroup.kind, "process-group");
  if (leadingGroup.kind === "process-group" && trailingGroup.kind === "process-group") {
    assert.equal(leadingGroup.activeExecuteToolCallId, undefined);
    assert.equal(leadingGroup.running, undefined);
    assert.equal(trailingGroup.activeExecuteToolCallId, "exec-1");
    assert.equal(trailingGroup.running, true);
  }
});

test("hidden inner tools (todo_write) inside foreground execute stay hidden and do not split groups", () => {
  const messages = [
    { id: 1, role: "user", content: "Finish", pending: false },
    toolMessage(2, { toolName: "execute", toolCallId: "exec-1" }),
    toolMessage(3, { toolName: "read_file", toolCallId: "exec-1#cm1", parentToolCallId: "exec-1" }),
    toolMessage(4, {
      toolName: "todo_write",
      toolCallId: "exec-1#cm2",
      parentToolCallId: "exec-1",
    }),
    toolMessage(5, { toolName: "edit_file", toolCallId: "exec-1#cm3", parentToolCallId: "exec-1" }),
    toolMessage(6, { toolName: "execute", toolCallId: "exec-2" }),
    toolMessage(7, {
      toolName: "todo_write",
      toolCallId: "exec-2#cm1",
      parentToolCallId: "exec-2",
    }),
    { id: 8, role: "assistant", content: "Done.", pending: false },
  ];

  const items = buildConversationRenderItems(messages, scopeKey);

  assert.deepEqual(
    items.map((item) => (item.kind === "message" ? item.messageIndex : item.kind)),
    [0, "process-group", 7],
  );
  const group = items[1];
  assert.equal(group.kind, "process-group");
  if (group.kind === "process-group") {
    assert.equal(group.toolCounts.explore, 1);
    assert.equal(group.toolCounts.edit, 1);
    assert.equal(group.toolCounts.other, 0);
    assert.deepEqual(group.elidedMessageIndices, [1, 5]);
  }
});

test("failed foreground execute is not elided and marks the process group failed", () => {
  const messages = [
    { id: 1, role: "user", content: "Run script", pending: false },
    toolMessage(2, {
      toolName: "execute",
      toolCallId: "exec-1",
      phase: "failed",
      outputExcerpt: "ReferenceError: x is not defined",
    }),
    { id: 3, role: "assistant", content: "That failed.", pending: false },
  ];

  const items = buildConversationRenderItems(messages, scopeKey);
  assert.deepEqual(
    items.map((item) => (item.kind === "message" ? item.messageIndex : item.kind)),
    [0, "process-group", 2],
  );
  const group = items[1];
  assert.equal(group.kind, "process-group");
  if (group.kind === "process-group") {
    assert.equal(group.failed, true);
    assert.equal(group.elidedMessageIndices, undefined);
  }
});

test("activeExecuteToolCallId is emitted only when foreground execute phase is running", () => {
  for (const phase of ["preview", "pending-approval"]) {
    const messages = [
      { id: 1, role: "user", content: "Run", pending: false },
      toolMessage(2, { toolName: "execute", toolCallId: "exec-1", phase }),
      toolMessage(3, {
        toolName: "read_file",
        toolCallId: "exec-1#cm1",
        parentToolCallId: "exec-1",
      }),
    ];
    const items = buildConversationRenderItems(messages, scopeKey);
    const group = items[1];
    assert.equal(group?.kind, "process-group");
    if (group?.kind === "process-group") {
      assert.equal(group.running, true);
      assert.equal(group.activeExecuteToolCallId, undefined);
    }
  }

  const runningMessages = [
    { id: 1, role: "user", content: "Run", pending: false },
    toolMessage(2, { toolName: "execute", toolCallId: "exec-1", phase: "running" }),
    toolMessage(3, {
      toolName: "read_file",
      toolCallId: "exec-1#cm1",
      parentToolCallId: "exec-1",
    }),
  ];
  const runningItems = buildConversationRenderItems(runningMessages, scopeKey);
  const runningGroup = runningItems[1];
  assert.equal(runningGroup?.kind, "process-group");
  if (runningGroup?.kind === "process-group") {
    assert.equal(runningGroup.running, true);
    assert.equal(runningGroup.activeExecuteToolCallId, "exec-1");
  }
});

test("preceding thought before a running execute split by subagent stays a standalone message", () => {
  const runningMessages = [
    { id: 1, role: "user", content: "Delegate and edit", pending: false },
    { id: 2, role: "assistant", content: "", pending: false, aux: { thinking: "plan" } },
    toolMessage(3, { toolName: "execute", toolCallId: "exec-1", phase: "running" }),
    toolMessage(4, {
      toolName: "subagent",
      toolCallId: "exec-1#cm1",
      parentToolCallId: "exec-1",
      phase: "succeeded",
    }),
    toolMessage(5, {
      toolName: "edit_file",
      toolCallId: "exec-1#cm2",
      parentToolCallId: "exec-1",
      phase: "running",
    }),
  ];

  const liveItems = buildConversationRenderItems(runningMessages, scopeKey);
  assert.deepEqual(
    liveItems.map((item) =>
      item.kind === "message" ? item.messageIndex : `group:${item.messageIndices.join(",")}`,
    ),
    [0, 1, 3, "group:4"],
  );

  const settledMessages = runningMessages.map((message) =>
    message.tool ? { ...message, tool: { ...message.tool, phase: "succeeded" } } : message,
  );
  const settledItems = buildConversationRenderItems(settledMessages, scopeKey);
  assert.deepEqual(
    settledItems.map((item) =>
      item.kind === "message" ? item.messageIndex : `group:${item.messageIndices.join(",")}`,
    ),
    [0, 1, 3, "group:4"],
  );
});

test("sandwiched thinking followed only by an elided execute and hidden child stays a standalone message", () => {
  const messages = [
    { id: 1, role: "user", content: "Continue", pending: false },
    { id: 2, role: "assistant", content: "First part.", pending: false },
    { id: 3, role: "assistant", content: "", pending: false, aux: { thinking: "wrap up" } },
    toolMessage(4, {
      toolName: "execute",
      toolCallId: "exec-1",
      phase: "succeeded",
      outputExcerpt: "",
    }),
    toolMessage(5, {
      toolName: "todo_write",
      toolCallId: "exec-1#cm1",
      parentToolCallId: "exec-1",
      phase: "succeeded",
    }),
    { id: 6, role: "assistant", content: "Second part.", pending: false },
  ];

  const items = buildConversationRenderItems(messages, scopeKey);
  assert.deepEqual(
    items.map((item) => (item.kind === "message" ? item.messageIndex : item.kind)),
    [0, 1, 2, 5],
  );
});

test("multi-turn precomputed sealing keeps earlier turn lone thinking and final turn sandwiched thinking intact", () => {
  const messages = [
    { id: 1, role: "user", content: "Turn 1", pending: false },
    { id: 2, role: "assistant", content: "", pending: false, aux: { thinking: "turn 1 thought" } },
    { id: 3, role: "assistant", content: "Turn 1 answer.", pending: false },
    { id: 4, role: "user", content: "Turn 2", pending: false },
    { id: 5, role: "assistant", content: "Part A.", pending: false },
    { id: 6, role: "assistant", content: "", pending: false, aux: { thinking: "between parts" } },
    { id: 7, role: "assistant", content: "Part B.", pending: false },
    { id: 8, role: "assistant", content: "", pending: false, aux: { thinking: "before tool" } },
    toolMessage(9, { toolName: "read_file", toolCallId: "r-1" }),
    { id: 10, role: "assistant", content: "Final answer.", pending: false },
  ];

  const items = buildConversationRenderItems(messages, scopeKey);
  assert.deepEqual(
    items.map((item) =>
      item.kind === "message" ? item.messageIndex : `group:${item.messageIndices.join(",")}`,
    ),
    [0, 1, 2, 3, 4, 5, 6, "group:7,8", 9],
  );
});

test("internal messages are not rendered but still separate turns", () => {
  const user = (id, content, sender) => ({ id, role: "user", content, pending: false, sender });
  const answer = (id, content) => ({ id, role: "assistant", content, pending: false });
  const messages = [
    user(1, "Prompt"),
    answer(2, "Waiting."),
    user(3, "Finding", { kind: "internal" }),
    answer(4, "Done."),
    user(5, "Request", { kind: "thread", threadId: "thread-2" }),
  ];
  assert.deepEqual(
    buildConversationRenderItems(messages, scopeKey).map((item) => item.messageIndex),
    [0, 1, 3, 4],
  );
});
