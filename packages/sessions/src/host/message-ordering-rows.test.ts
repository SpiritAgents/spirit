import assert from "node:assert/strict";
import { test } from "vitest";

import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

import { isSubagentStatusSurfaceText } from "../lib/subagent-display.js";
import {
  assistantTurnHasPlainPrefixMessage,
  shouldHideEmptyPendingAssistantSnapshot,
  stripRedundantThinkingFromMessageAux,
} from "./message-ordering.js";

test("isSubagentStatusSurfaceText detects runtime status lines", () => {
  assert.equal(
    isSubagentStatusSurfaceText('输出 "你好" 这两个字，不要做任何其他事情。: Running'),
    true,
  );
  assert.equal(isSubagentStatusSurfaceText('请输出"你好"这两个字。: The'), true);
  assert.equal(isSubagentStatusSurfaceText('请输出"你好"这两个字。: Sp'), true);
  assert.equal(
    isSubagentStatusSurfaceText(
      '输出 "你好" 这两个字。: The user wants me to output "你好" — that\'s all.',
    ),
    true,
  );
  assert.equal(isSubagentStatusSurfaceText("你好"), false);
  assert.equal(isSubagentStatusSurfaceText("子智能体已完成，输出如下：**你好**"), false);
  assert.equal(isSubagentStatusSurfaceText("子智能体已完成，输出如下：\n\n**你好**"), false);
  assert.equal(isSubagentStatusSurfaceText("好的，又来一遍 :) 有什么需要我接着搞的？"), false);
  assert.equal(isSubagentStatusSurfaceText("你是想让我：删除目录"), false);
  assert.equal(
    isSubagentStatusSurfaceText(
      "在 VS Code 里通常分为“暂存”“更改”“未跟踪”。你是想让我：\n* 删除目录",
    ),
    false,
  );
});

test("stripRedundantThinkingFromMessageAux removes duplicate or leaked reasoning", () => {
  assert.deepEqual(stripRedundantThinkingFromMessageAux("Body", { thinking: "Body" }), undefined);
  assert.deepEqual(
    stripRedundantThinkingFromMessageAux("Body second half", { thinking: "Body" }),
    undefined,
  );
  assert.deepEqual(
    stripRedundantThinkingFromMessageAux("Body", { thinking: "Independent reasoning" }),
    {
      thinking: "Independent reasoning",
    },
  );
});

test("shouldHideEmptyPendingAssistantSnapshot keeps live thinking rows visible", () => {
  const emptyPending: ConversationMessageSnapshot = {
    id: 1,
    role: "assistant",
    content: "",
    pending: true,
  };

  assert.equal(shouldHideEmptyPendingAssistantSnapshot(emptyPending), true);
  assert.equal(
    shouldHideEmptyPendingAssistantSnapshot(emptyPending, {
      kind: "thinking",
      statusText: "| Thinking…",
    }),
    false,
  );
});

test("shouldHideEmptyPendingAssistantSnapshot hides ghost row when tool follows", () => {
  const messages: ConversationMessageSnapshot[] = [
    { id: 0, role: "user", content: "hi", pending: false },
    {
      id: 1,
      role: "assistant",
      content: "",
      pending: true,
    },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: false,
      tool: {
        toolCallId: "t1",
        toolName: "glob",
        phase: "running",
        headline: "Listed",
        detailLines: [],
      },
    },
  ];

  assert.equal(
    shouldHideEmptyPendingAssistantSnapshot(
      messages[1],
      { kind: "thinking", statusText: "| Thinking…" },
      messages,
      1,
    ),
    true,
  );
});

test("shouldHideEmptyPendingAssistantSnapshot keeps pending row between tool batches", () => {
  const messages: ConversationMessageSnapshot[] = [
    { id: 0, role: "user", content: "hi", pending: false },
    {
      id: 1,
      role: "assistant",
      content: "",
      pending: false,
      tool: {
        toolCallId: "t1",
        toolName: "glob",
        phase: "succeeded",
        headline: "Listed",
        detailLines: [],
      },
    },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: true,
    },
  ];

  assert.equal(
    shouldHideEmptyPendingAssistantSnapshot(
      messages[2],
      { kind: "thinking", statusText: "| Thinking…" },
      messages,
      2,
    ),
    false,
  );
});

test("assistantTurnHasPlainPrefixMessage treats trailing whitespace as the same prefix", () => {
  const messages: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "read README", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "OK.\n\n",
      pending: false,
    },
    {
      id: 3,
      role: "assistant",
      content: "",
      tool: {
        toolCallId: "call-1",
        toolName: "read_file",
        phase: "succeeded",
        headline: "Read",
        detailLines: [],
      },
      pending: false,
    },
    {
      id: 4,
      role: "assistant",
      content: "Spirit is an open-source AI coding agent monorepo.",
      pending: false,
    },
  ];

  assert.equal(assistantTurnHasPlainPrefixMessage(messages, "OK."), true);
  assert.equal(
    assistantTurnHasPlainPrefixMessage(
      messages,
      "Spirit is an open-source AI coding agent monorepo.",
    ),
    true,
  );
  assert.equal(
    assistantTurnHasPlainPrefixMessage(messages, "Sure, same prompt, let me generate a video:"),
    false,
  );
});
