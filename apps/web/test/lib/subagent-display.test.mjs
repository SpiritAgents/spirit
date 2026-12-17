import assert from "node:assert/strict";
import { test } from "vitest";

import {
  isSubagentStatusSurfaceText,
  isSubagentStatusSurfaceMessage,
  isLivePendingReasoningAux,
  parsePendingSubagentStatusText,
} from "../../src/lib/subagent-display.ts";

test("isSubagentStatusSurfaceText detects runtime status lines", () => {
  assert.equal(
    isSubagentStatusSurfaceText('输出 "你好" 这两个字，不要做任何其他事情。: Running'),
    true,
  );
  assert.equal(isSubagentStatusSurfaceText("你好"), false);
  assert.equal(isSubagentStatusSurfaceText("子智能体已完成，输出如下：**你好**"), false);
  assert.equal(isSubagentStatusSurfaceText("子智能体已完成，输出如下：\n\n**你好**"), false);
  assert.equal(isSubagentStatusSurfaceText("好的，又来一遍 :) 有什么需要我接着搞的？"), false);
});

test("parsePendingSubagentStatusText only accepts subagent runtime status", () => {
  assert.equal(parsePendingSubagentStatusText("| Review auth: Running"), "Review auth: Running");
  assert.equal(parsePendingSubagentStatusText("/ Thinking…"), undefined);
  assert.equal(parsePendingSubagentStatusText("| 用户想回退：删除未跟踪文件"), undefined);
});

test("distinguishes pending subagent messages from tool calls and live reasoning", () => {
  const content = "| Review auth: Running";
  const message = { role: "assistant", content, pending: true };
  assert.equal(isSubagentStatusSurfaceMessage(message), true);
  assert.equal(
    isSubagentStatusSurfaceMessage({ ...message, tool: { toolName: "subagent" } }),
    false,
  );
  assert.equal(isLivePendingReasoningAux({ kind: "thinking", statusText: content }), false);
  assert.equal(isLivePendingReasoningAux({ kind: "thinking", statusText: "| Thinking…" }), true);
});
