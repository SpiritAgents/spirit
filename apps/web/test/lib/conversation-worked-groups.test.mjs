import { expect, test } from "vitest";
import {
  buildConversationRenderItems,
  findRenderIndexForMessageId,
} from "../../src/lib/conversation-process-groups.ts";
import { resolveTurnContinuePresentation } from "../../src/lib/conversation-continue-ui.ts";

const user = (second) => ({ role: "user", content: "Request", startedAtMs: second * 1000 });
const text = (second) => ({ content: "Report", startedAtMs: second * 1000 });
const thought = { aux: { thinking: "Consider options" } };
const tool = (second, extra = {}) => ({
  content: "",
  tool: { toolName: "read_file", phase: "succeeded", ...extra },
  startedAtMs: second * 1000,
});
function response(rows, end, turnOutcome = "completed") {
  return rows.map((row) => ({
    role: "assistant",
    content: "",
    pending: false,
    turnOutcome,
    turnCompletedAt: new Date(end * 1000).toISOString(),
    ...row,
  }));
}
const build = (messages) => buildConversationRenderItems(messages, "main");
const worked = (messages) => build(messages).filter((item) => item.kind === "worked-group");

test("the first report chunk ends wall time, not the last tool or EOS", () => {
  const messages = [
    user(1),
    ...response([text(2), tool(4), text(6), tool(7), thought, text(84), text(94)], 117),
  ].map((m, id) => ({ ...m, id }));
  const items = build(messages);
  expect(items).toMatchObject([
    { messageIndex: 0 },
    { kind: "worked-group", durationMs: 83000, messageIndices: [1, 2, 3, 4, 5] },
    { messageIndex: 6 },
    { messageIndex: 7 },
  ]);
  const group = items[1];
  expect(group.children.filter((item) => item.kind === "process-group")).toHaveLength(2);
  expect(findRenderIndexForMessageId(messages, items, 4)).toEqual({
    renderIndex: 1,
    workedGroupId: group.groupId,
    childIndex: 3,
    processGroupId: group.children[3].groupId,
  });
  expect(findRenderIndexForMessageId(messages, items, 3)).toEqual({
    renderIndex: 1,
    workedGroupId: group.groupId,
    childIndex: 2,
  });
});

test("opening and post-tool thoughts stay in progress groups on either side of narration", () => {
  const messages = [user(1), ...response([thought, text(2), tool(3), thought, text(6)], 8)];
  expect(build(messages)).toMatchObject([
    { messageIndex: 0 },
    {
      kind: "worked-group",
      durationMs: 5000,
      children: [
        { kind: "process-group", messageIndices: [1] },
        { kind: "message", messageIndex: 2 },
        { kind: "process-group", messageIndices: [3, 4] },
      ],
    },
    { messageIndex: 5 },
  ]);
});

test("even one tool group folds with or without a final report; text and reasoning alone do not", () => {
  for (const rows of [[text(2)], [thought, text(2)]])
    expect(worked([user(0), ...response(rows, 8)])).toEqual([]);
  for (const rows of [[tool(2)], [text(1), tool(2)]])
    expect(worked([user(0), ...response(rows, 8)])).toMatchObject([{ durationMs: 8000 }]);
  expect(worked([user(0), ...response([tool(2), text(5)], 8)])).toMatchObject([
    { durationMs: 5000, children: [{ kind: "process-group" }] },
  ]);
});

test("Send Now folds the interrupted work as soon as the new user message appears", () => {
  const queued = { ...user(3), queued: true };
  const active = [user(0), { role: "assistant", ...tool(1) }];
  expect(worked([...active, queued])).toEqual([]);

  const interrupted = [user(0), ...response([tool(1), text(2)], 5, "interrupted")];
  const sent = [...interrupted, user(5)];
  expect(build(sent)).toMatchObject([
    { messageIndex: 0 },
    { durationMs: 5000, messageIndices: [1, 2] },
    { messageIndex: 3 },
  ]);
  const [first] = worked(sent);
  for (const next of [
    [{ role: "assistant", ...tool(6) }],
    response([tool(6)], 9, "failed"),
    response([tool(6), text(7)], 9, "incomplete"),
  ]) {
    expect(worked([...sent, ...next])).toEqual([first]);
  }
});

test("successive interruptions keep each user anchor and only fold the work that has ended", () => {
  const prefix = [
    user(0),
    ...response([tool(1), text(2)], 5, "interrupted"),
    user(5),
    ...response([tool(6)], 9, "interrupted"),
    user(9),
  ];
  const queued = { ...user(10), queued: true };
  expect(worked([...prefix, queued])).toMatchObject([{ durationMs: 5000 }, { durationMs: 4000 }]);
  expect(build([...prefix, ...response([tool(10), text(11)], 12), queued])).toMatchObject([
    { messageIndex: 0 },
    { durationMs: 5000, messageIndices: [1, 2] },
    { messageIndex: 3 },
    { durationMs: 4000 },
    { messageIndex: 5 },
    { durationMs: 2000 },
    { messageIndex: 7 },
    { messageIndex: 8 },
  ]);
});

test("finishing a follow-up does not close work opened during that reply", () => {
  const sent = [user(0), ...response([tool(1)], 5, "interrupted"), user(5)].map((row, id) => ({
    ...row,
    id,
  }));
  const openId = worked(sent)[0].groupId;
  const completed = build([...sent, ...response([tool(6), text(7)], 9)]);
  expect(completed).toMatchObject([
    { messageIndex: 0 },
    { kind: "worked-group", groupId: openId, durationMs: 5000 },
    { messageIndex: 2 },
    { kind: "worked-group", durationMs: 2000 },
    { messageIndex: 4 },
  ]);
});

test("empty responses sharing a timestamp are not approval guidance", () => {
  const rows = [user(0), ...response([tool(1), text(2)], 5)];
  expect(build([...rows, user(5), ...response([user(5)], 5, "stopped")])).toMatchObject([
    { messageIndex: 0 },
    { durationMs: 2000, messageIndices: [1] },
    { messageIndex: 2 },
    { messageIndex: 3 },
    { messageIndex: 4 },
  ]);
});

test("a late child of an earlier background task keeps the next work expanded", () => {
  const messages = [
    user(0),
    ...response([tool(1, { toolName: "execute", toolCallId: "parent", backgroundTask: {} })], 3),
    user(4),
    ...response([tool(5), text(6)], 7),
  ].map((row, id) => ({ ...row, id }));
  const openId = worked(messages)[1].groupId;
  const child = { ...response([tool(8, { parentToolCallId: "parent" })], 3)[0], id: 5 };
  const updated = [...messages.slice(0, 2), child, ...messages.slice(2)];
  expect(build(updated)).toMatchObject([
    { messageIndex: 0 },
    { kind: "worked-group", messageIndices: [1, 2] },
    { messageIndex: 3 },
    { kind: "worked-group", groupId: openId, messageIndices: [4] },
    { messageIndex: 5 },
  ]);
});

test("Stop keeps Continue available; continuing reopens and recomputes the entire work", () => {
  const rows = [tool(1), text(3)];
  const stopped = [
    user(0),
    ...response([rows[0], { ...rows[1], canContinue: true }], 6, "stopped"),
  ];
  const items = build(stopped);
  expect(items).toMatchObject([{ messageIndex: 0 }, { durationMs: 6000, messageIndices: [1, 2] }]);
  expect(resolveTurnContinuePresentation(stopped, items).showContinueAtIndex).toBe(2);
  expect(worked([user(0), ...rows.map((row) => ({ role: "assistant", ...row }))])).toEqual([]);
  expect(worked([user(0), ...response([...rows, tool(7), text(12)], 15)])).toMatchObject([
    { durationMs: 12000, messageIndices: [1, 2, 3] },
  ]);
});

test("MCP Apps split elapsed time, including inside a background execute, while media previews fold", () => {
  const messages = [
    user(1),
    ...response(
      [
        tool(2, { toolName: "execute", toolCallId: "p", backgroundTask: {} }),
        text(3),
        tool(4, { mcpApp: {}, parentToolCallId: "p" }),
        tool(6, { artifact: "image" }),
        text(11),
      ],
      15,
    ),
  ];
  expect(build(messages)).toMatchObject([
    { messageIndex: 0 },
    { durationMs: 3000, messageIndices: [1, 2] },
    { messageIndex: 3 },
    { durationMs: 7000, messageIndices: [4] },
    { messageIndex: 5 },
  ]);
});

test("approval guidance splits one response and task notices start a new interval", () => {
  const messages = [
    user(0),
    ...response([tool(1), user(30), tool(31), text(39)], 44),
    ...response([tool(99, { taskNotification: {} }), tool(101), text(110)], 112),
  ];
  expect(build(messages)).toMatchObject([
    { messageIndex: 0 },
    { durationMs: 30000 },
    { messageIndex: 2 },
    { durationMs: 9000 },
    { messageIndex: 4 },
    { durationMs: 11000 },
    { messageIndex: 7 },
  ]);
});

test("incomplete or invalid timing and unknown outcomes leave existing process rows alone", () => {
  const rows = response([tool(1), text(5)], 8);
  for (const messages of [
    [{ ...user(0), startedAtMs: undefined }, ...rows],
    [user(0), rows[0], { ...rows[1], startedAtMs: undefined }],
    [user(8), ...rows],
    [user(0), ...response([tool(2), text(4)], 7, "incomplete")],
    [user(0), ...rows.map((row) => ({ ...row, turnOutcome: undefined }))],
  ]) {
    expect(build(messages)).toMatchObject([
      { messageIndex: 0 },
      { kind: "process-group" },
      { messageIndex: 2 },
    ]);
  }
});

test("internal deliveries and task notices keep a single timed group and the original report", () => {
  const rows = [
    user(0),
    { role: "assistant", ...tool(1) },
    { ...user(2), sender: { kind: "internal" } },
    ...response([tool(4, { taskNotification: {} }), thought, tool(6), text(10)], 12),
  ];
  expect(build(rows)).toMatchObject([
    { messageIndex: 0 },
    { durationMs: 10000, children: [{ kind: "process-group", messageIndices: [1, 4, 5] }] },
    { messageIndex: 6 },
  ]);
});
