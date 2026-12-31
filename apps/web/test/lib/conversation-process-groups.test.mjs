import assert from "node:assert/strict";
import { test } from "vitest";

import {
  buildConversationRenderItems,
  findRenderIndexForMessageId,
  isMessageHiddenByProcessGroup,
  isProcessEligibleMetaMessage,
} from "../../src/lib/conversation-process-groups.ts";
import { emptyProcessToolCounts } from "@spiritagent/sessions/lib/process-tool-category";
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
    true,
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
    ["message", "message", "process-group", "message"],
  );
  const group = items[2];
  assert.equal(group.kind, "process-group");
  if (group.kind !== "process-group") {
    return;
  }
  assert.deepEqual(group.messageIndices, [2, 3]);
  assert.deepEqual(group.toolCounts, { ...emptyProcessToolCounts(), explore: 1 });
  assert.equal(isMessageHiddenByProcessGroup(items, 2), true);
  assert.equal(isMessageHiddenByProcessGroup(items, 3), true);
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
    ["message", "process-group", "message"],
  );
  assert.deepEqual(items[1].messageIndices, [1, 2, 4, 5]);
  assert.equal(items[1].toolCounts.explore, 2);
  assert.equal(items[1].toolCounts.edit, 1);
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
  assert.deepEqual(layout(settled, background), [0, "group:1", 2, 4, "group:5,6", 7]);
  assert.deepEqual(layout(running, running), [0, "group:1", 2, "group:3", 4, "group:5,6", 7]);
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
    ["message", "process-group", "message"],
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
});

test("interleaved background and foreground actions stay in timeline order within one group", () => {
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
    [0, "group:1,2,3,4,5,6,7,8", 9],
  );
});

test("a titled run keeps its identity, tools and waits through background handoff and completion", () => {
  const titles = [
    { sequence: 1, firstCallId: "check", throughCallId: "check", title: "Check changes" },
    // A previous client may have saved a separate title for the waits.
    { sequence: 1, firstCallId: "wait-1", throughCallId: "wait-2", title: "Wait for tests" },
  ];
  const messages = [
    { id: 1, role: "assistant", content: "Checking.", pending: false },
    toolMessage(2, { toolName: "read_file", toolCallId: "check" }),
    toolMessage(3, { toolName: "execute", toolCallId: "task", phase: "running" }),
    toolMessage(4, { toolName: "todo_write", parentToolCallId: "task" }),
    toolMessage(5, { toolName: "shell", toolCallId: "build", parentToolCallId: "task" }),
    toolMessage(6, { toolName: "shell", toolCallId: "test", parentToolCallId: "task" }),
  ];
  const render = () => buildConversationRenderItems(messages, scopeKey, { titles, isBusy: true });
  const initial = render()[1];
  for (const status of ["running", "completed"]) {
    messages[2] = toolMessage(3, {
      toolName: "execute",
      toolCallId: "task",
      backgroundTask: { id: "bg", status },
    });
    if (status === "running") {
      for (const n of [1, 2]) {
        messages.push(
          toolMessage(5 + n * 2, { toolName: "execute", toolCallId: "poll-" + n }),
          toolMessage(6 + n * 2, {
            toolName: "delay",
            toolCallId: "wait-" + n,
            parentToolCallId: "poll-" + n,
          }),
        );
      }
    }
    const items = render();
    assert.equal(items.length, 2);
    const group = items[1];
    assert.equal(group.groupId, initial.groupId);
    assert.equal(group.title, "Check changes");
    assert.deepEqual(group.messageIndices, [1, 2, 4, 5, 6, 7, 8, 9]);
    assert.deepEqual(group.elidedMessageIndices, [6, 8]);
    assert.equal(group.toolCounts.run, 2);
    assert.equal(group.toolCounts.other, 2);
    assert.equal(Boolean(group.running), status === "running");
    assert.equal(Boolean(group.awaitingModel), status === "completed");
  }
});

test("concurrent foreground executes stay grouped through completion", () => {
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
    [0, "process-group"],
  );
  assert.equal(bothRunning[1].running, true);
  assert.equal(bothRunning[1].toolCounts.explore, 2);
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
    assert.equal(leadingGroup.running, undefined);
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

test("internal messages leave surrounding narration and external senders intact", () => {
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

test("an unfinished response keeps consecutive reasoning together across internal deliveries", () => {
  const thought = (id) => ({
    id,
    role: "assistant",
    content: "",
    pending: false,
    aux: { thinking: "Inspect state" },
  });
  const items = buildConversationRenderItems(
    [
      thought(1),
      { id: 2, role: "user", sender: { kind: "internal" }, content: "Update" },
      thought(3),
      ...Array.from({ length: 7 }, (_, i) => thought(i + 4)),
    ],
    scopeKey,
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "process-group");
  assert.equal(items[0].messageIndices.length, 9);
});

test("historical task completion updates the handoff without replaying calls after the report", async () => {
  const { reconcileConversationHistory } = await import("../../src/lib/conversation-history.ts");
  const task = { id: "task", toolCallId: "run", status: "running", outputPath: "output.log" };
  const execute = toolMessage(1, {
    toolName: "execute",
    toolCallId: "run",
    backgroundTask: task,
    outputExcerpt: "ok",
  });
  const rows = [
    execute,
    toolMessage(2, { toolName: "shell", parentToolCallId: "run" }),
    { id: 3, role: "user", sender: { kind: "internal" }, content: "Update" },
    toolMessage(4, {
      toolName: "execute",
      taskNotification: {},
      backgroundTask: { ...task, status: "completed" },
    }),
    toolMessage(5, { toolName: "grep" }),
    { id: 6, role: "assistant", content: "Report" },
    { ...execute, id: 7 },
    { id: 8, role: "user", content: "Next" },
    { ...execute, id: 9, tool: { ...execute.tool, backgroundTask: undefined } },
  ];
  const messages = reconcileConversationHistory(rows);
  assert.equal(task.status, "running");
  assert.equal(messages[0].tool.backgroundTask.status, "completed");
  assert.deepEqual(
    messages.map((m) => m.id),
    [1, 2, 3, 4, 5, 6, 8, 9],
  );
  const items = buildConversationRenderItems(messages, scopeKey);
  assert.deepEqual(items[0].messageIndices, [0, 1, 4]);
  assert.equal(items[0].running, undefined);
  assert.equal(items[1].messageIndex, 5);
});

test("titles follow tool identities across hidden rows and do not span a new body boundary", () => {
  const tool = (id) => ({
    id,
    role: "assistant",
    content: "",
    pending: false,
    tool: {
      toolCallId: String(id),
      toolName: "read_file",
      phase: "succeeded",
      headline: "Read",
      detailLines: [],
    },
  });
  const options = {
    titles: [{ sequence: 1, firstCallId: "2", throughCallId: "4", title: "Inspect files" }],
  };
  const hidden = {
    id: 3,
    role: "user",
    sender: { kind: "internal" },
    content: "Notice",
    pending: false,
  };
  const group = buildConversationRenderItems([tool(2), hidden, tool(4)], scopeKey, options);
  assert.equal(group[0].title, "Inspect files");
  const separate = buildConversationRenderItems(
    [tool(2), { id: 3, role: "assistant", content: "New work", pending: false }, tool(4)],
    scopeKey,
    options,
  );
  assert.deepEqual(
    separate.map((row) => row.title),
    [undefined, undefined, undefined],
  );
});

test("title revisions use the latest sequence only when the whole range resolves to one group", () => {
  const read = toolMessage(1, { toolName: "read_file", toolCallId: "a" });
  const edit = toolMessage(3, { toolName: "edit_file", toolCallId: "b" });
  const first = { sequence: 1, firstCallId: "a", throughCallId: "a", title: "Read code" };
  const revised = { ...first, sequence: 3, throughCallId: "b", title: "Edit code" };
  const title = (messages, titles = [revised, first]) =>
    buildConversationRenderItems(messages, scopeKey, { titles })[0].title;

  assert.equal(title([read, edit]), "Edit code");
  assert.equal(title([read, edit], [first, revised]), "Edit code");
  assert.equal(title([read, edit], [revised, { ...first, throughCallId: "missing" }]), undefined);
  assert.equal(title([read, { id: 2, role: "assistant", content: "Next" }, edit]), undefined);
  assert.equal(
    title([
      read,
      edit,
      { id: 4, role: "user", content: "Check tests" },
      toolMessage(5, { toolName: "shell", toolCallId: "run" }),
      toolMessage(6, read.tool),
    ]),
    undefined,
  );
});

test("reused call IDs pair by turn order only when all their titles have arrived", () => {
  const call = { toolName: "read_file", toolCallId: "call_0" };
  const messages = [
    toolMessage(1, call),
    { id: 2, role: "user", content: "Check tests too", pending: false },
    toolMessage(3, call),
    { id: 4, role: "assistant", content: "Checking the tests.", pending: false },
    toolMessage(5, { toolName: "shell", toolCallId: "run" }),
  ];
  const first = { sequence: 1, firstCallId: "call_0", throughCallId: "call_0", title: "Read code" };
  const next = { ...first, sequence: 7, title: "Read tests" };
  const run = { sequence: 7, firstCallId: "run", throughCallId: "run", title: "Run tests" };
  const groupTitles = (titles) =>
    buildConversationRenderItems(messages, scopeKey, { titles })
      .filter((row) => row.kind === "process-group")
      .map((row) => row.title);
  assert.deepEqual(groupTitles([next, run]), [undefined, undefined, "Run tests"]);
  assert.deepEqual(groupTitles([next, run, first]), ["Read code", "Read tests", "Run tests"]);
  assert.deepEqual(groupTitles([next, run, first, { ...first, sequence: 2 }]), [
    undefined,
    undefined,
    "Run tests",
  ]);
});
