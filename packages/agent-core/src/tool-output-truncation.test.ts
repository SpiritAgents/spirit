import assert from "node:assert/strict";
import { test } from "vitest";

import { createLlmMessageContentFromText, llmMessageTextContent } from "./ports.js";
import { TOOL_OUTPUT_TRUNCATION_LABEL, buildContextRetryExcerpt } from "./tool-agent.js";
import { prepareToolOutputTruncationForHistory } from "./tool-output-truncation.js";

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
