import assert from "node:assert/strict";
import { test } from "vitest";

import { buildSessionTranscriptMessages } from "./transcript.js";
import { MANUAL_COMPACTION_SKIPPED_STATUS } from "./compaction-ui-status.js";
import { wrapCompactSummaryBlock } from "./llm-context-block.js";
import {
  buildCompactHistoryPromptMessages,
  COMPACT_HISTORY_TRIGGER_USER_PROMPT,
} from "./tool-agent.js";
import { createLlmMessageContentFromText } from "./ports.js";

test("buildSessionTranscriptMessages keeps user and assistant messages with toolCalls", () => {
  const messages = buildSessionTranscriptMessages([
    {
      role: "system",
      content: createLlmMessageContentFromText(wrapCompactSummaryBlock("old summary")),
    },
    {
      role: "user",
      content: createLlmMessageContentFromText("hello"),
    },
    {
      role: "assistant",
      content: [],
      toolCalls: [{ id: "call-1", name: "read_file", argumentsJson: '{"path":"a.ts"}' }],
    },
    {
      role: "tool",
      toolCallId: "call-1",
      content: createLlmMessageContentFromText("file contents"),
    },
    {
      role: "assistant",
      content: createLlmMessageContentFromText("done"),
    },
  ]);

  assert.equal(messages.length, 3);
  assert.equal(messages[0]?.role, "user");
  assert.equal(messages[1]?.role, "assistant");
  assert.deepEqual(messages[1]?.toolCalls, [
    { id: "call-1", name: "read_file", argumentsJson: '{"path":"a.ts"}' },
  ]);
  assert.equal(messages[2]?.role, "assistant");
  assert.equal(messages[2]?.toolCalls, undefined);
});

test("buildSessionTranscriptMessages omits manual compaction UI status assistant messages", () => {
  const messages = buildSessionTranscriptMessages([
    {
      role: "assistant",
      content: createLlmMessageContentFromText(MANUAL_COMPACTION_SKIPPED_STATUS),
    },
    {
      role: "user",
      content: createLlmMessageContentFromText("hello"),
    },
    {
      role: "assistant",
      content: createLlmMessageContentFromText("done"),
    },
  ]);

  assert.equal(messages.length, 2);
  assert.equal(messages[0]?.role, "user");
  assert.equal(messages[1]?.role, "assistant");
});

test("buildCompactHistoryPromptMessages uses native history instead of flattened replay", () => {
  const history = [
    { role: "user" as const, content: createLlmMessageContentFromText("hi") },
    {
      role: "assistant" as const,
      content: [],
      toolCalls: [{ id: "call-1", name: "read_file", argumentsJson: "{}" }],
    },
    {
      role: "tool" as const,
      toolCallId: "call-1",
      content: createLlmMessageContentFromText("file contents"),
    },
  ];
  const messages = buildCompactHistoryPromptMessages(history, {
    transcriptDirPath: "/tmp/transcripts/s1",
  });

  assert.equal(messages.length, 5);
  assert.equal(messages[0]?.role, "system");
  assert.match(
    messages[0]?.content[0]?.type === "text" ? messages[0].content[0].text : "",
    /\/tmp\/transcripts\/s1/,
  );
  assert.deepEqual(messages.slice(1, 4), history);
  assert.equal(messages[4]?.role, "user");
  assert.equal(
    messages[4]?.content[0]?.type === "text" ? messages[4].content[0].text : "",
    COMPACT_HISTORY_TRIGGER_USER_PROMPT,
  );
});
