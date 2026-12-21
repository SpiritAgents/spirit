import assert from "node:assert/strict";
import { test } from "vitest";

import { CONTEXT_INJECTION_MAX_BYTES } from "./context-budget.js";
import { createLlmMessageContentFromText, llmMessageTextContent } from "./ports.js";
import {
  TOOL_OUTPUT_TRUNCATION_LABEL,
  appendToolResultMessage,
  appendUserMessage,
  buildContextRetryExcerpt,
  cloneJsonValue,
  startToolAgentState,
} from "./tool-agent.js";
import {
  prepareToolOutputForAppend,
  prepareToolOutputTruncationForHistory,
  prepareToolOutputTruncationForToolAgentState,
} from "./tool-output-truncation.js";

test("prepareToolOutputTruncationForHistory still truncates and reports error when archive persist fails", async () => {
  const longToolOutput = "y".repeat(40_000);
  const archiveErrors: unknown[] = [];
  const prepared = await prepareToolOutputTruncationForHistory(
    [
      {
        role: "tool",
        toolCallId: "call_fail",
        content: createLlmMessageContentFromText(longToolOutput),
      },
    ],
    {
      persistArchive: async () => {
        throw new Error("disk full");
      },
      onArchiveError: (error) => {
        archiveErrors.push(error);
      },
    },
  );

  assert.equal(prepared.changed, true);
  assert.equal(archiveErrors.length, 1);
  assert.match((archiveErrors[0] as Error).message, /disk full/u);
  const toolMessage = prepared.history[0];
  assert.ok(toolMessage);
  const toolText = llmMessageTextContent(toolMessage.content);
  assert.ok(toolText.includes(TOOL_OUTPUT_TRUNCATION_LABEL));
  assert.doesNotMatch(toolText, /Full output archived at:/u);
});

test("buildContextRetryExcerpt leaves output under the byte budget unchanged", () => {
  assert.equal(buildContextRetryExcerpt("a".repeat(30_000)), undefined);
});

test("buildContextRetryExcerpt truncates by UTF-8 bytes without splitting characters", () => {
  const text = "汉".repeat(12_000);
  const excerpt = buildContextRetryExcerpt(text);

  assert.ok(excerpt);
  assert.match(excerpt, /omitted_bytes=\d+/u);
  assert.ok(!excerpt.includes("\uFFFD"));
  assert.ok(Array.from(excerpt).length < Array.from(text).length);
});

test("inline tool outputs skip persistArchive across append, history, and tool-agent state", async () => {
  const archivedCalls: string[] = [];
  const persistArchive = async ({ toolCallId }: { toolCallId?: string }) => {
    archivedCalls.push(toolCallId ?? "unknown");
    return `/archives/${toolCallId ?? "unknown"}.txt`;
  };

  const inlineExact = "a".repeat(CONTEXT_INJECTION_MAX_BYTES);
  const oversized = "b".repeat(CONTEXT_INJECTION_MAX_BYTES + 1);

  assert.equal(
    await prepareToolOutputForAppend({
      content: inlineExact,
      toolCallId: "inline_1",
      persistArchive,
    }),
    inlineExact,
  );
  assert.deepEqual(archivedCalls, []);

  const truncatedAppend = await prepareToolOutputForAppend({
    content: oversized,
    toolCallId: "big_1",
    persistArchive,
  });
  assert.ok(truncatedAppend.includes("/archives/big_1.txt"));
  assert.deepEqual(archivedCalls, ["big_1"]);

  archivedCalls.length = 0;
  const historyRes = await prepareToolOutputTruncationForHistory(
    [
      { role: "user", content: createLlmMessageContentFromText("hello") },
      {
        role: "tool",
        toolCallId: "inline_2",
        content: createLlmMessageContentFromText(inlineExact),
      },
      { role: "tool", toolCallId: "big_2", content: createLlmMessageContentFromText(oversized) },
    ],
    { persistArchive },
  );
  assert.equal(historyRes.changed, true);
  assert.deepEqual(archivedCalls, ["big_2"]);
  assert.ok(llmMessageTextContent(historyRes.history[2]!.content).includes("/archives/big_2.txt"));

  archivedCalls.length = 0;
  const stateRes = await prepareToolOutputTruncationForToolAgentState(
    {
      steps: 1,
      messages: [
        { role: "tool", tool_call_id: "inline_3", content: inlineExact },
        { role: "tool", tool_call_id: "big_3", content: oversized },
      ],
    },
    { persistArchive },
  );
  assert.equal(stateRes.changed, true);
  assert.deepEqual(archivedCalls, ["big_3"]);
});

test("buildContextRetryExcerpt preserves surrogate pairs at UTF-8 boundaries and counts CRLF/LF lines accurately", () => {
  const emojiChunk = "🚀\r\n".repeat(12_000);
  const excerpt = buildContextRetryExcerpt(emojiChunk, "/archive/emoji.txt");
  assert.ok(excerpt);
  assert.ok(!excerpt.includes("\uFFFD"));
  assert.ok(excerpt.includes("Full output archived at: /archive/emoji.txt"));
  assert.match(excerpt, /omitted_lines≈\d+/u);
});

test("ToolAgentState append helpers preserve prior state arrays without mutating them", () => {
  const initial = startToolAgentState([{ role: "system", content: "sys" }], "hi");
  const withTool = appendToolResultMessage(initial, "call_1", "ok");
  const withUser = appendUserMessage(withTool, "next");

  assert.equal(initial.messages.length, 2);
  assert.equal(withTool.messages.length, 3);
  assert.equal(withUser.messages.length, 4);
  assert.equal(initial.messages[0], withTool.messages[0]);
});

test("cloneJsonValue preserves own __proto__ keys as data properties without mutating prototypes", () => {
  const parsed = JSON.parse('{"__proto__":{"polluted":true},"ok":1}') as Record<string, unknown>;
  const cloned = cloneJsonValue(parsed as never) as Record<string, unknown>;

  assert.equal(Object.getPrototypeOf(cloned), Object.prototype);
  assert.equal(Object.prototype.hasOwnProperty.call(cloned, "__proto__"), true);
  assert.deepEqual(Object.getOwnPropertyDescriptor(cloned, "__proto__")?.value, { polluted: true });
  assert.equal("polluted" in cloned, false);
  assert.equal(cloned.ok, 1);
});
