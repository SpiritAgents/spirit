import assert from "node:assert/strict";
import { test } from "vitest";

import { buildSessionTranscriptMessages, serializeSessionTranscriptMessage } from "./transcript.js";
import { MANUAL_COMPACTION_SKIPPED_STATUS } from "./compaction-ui-status.js";
import { wrapCompactSummaryBlock } from "./llm-context-block.js";
import {
  buildCompactHistorySystemPrompt,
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

test("serializeSessionTranscriptMessage writes one JSON object per line", () => {
  const line = serializeSessionTranscriptMessage({
    role: "assistant",
    content: createLlmMessageContentFromText("line one\nline two"),
    toolCalls: [{ id: "call-1", name: "read_file", argumentsJson: '{"path":"a.ts"}' }],
  });

  assert.equal(line.includes("\n"), false);
  assert.deepEqual(JSON.parse(line), {
    role: "assistant",
    content: createLlmMessageContentFromText("line one\nline two"),
    toolCalls: [{ id: "call-1", name: "read_file", argumentsJson: '{"path":"a.ts"}' }],
  });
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

test("buildCompactHistorySystemPrompt omits transcript section when no path is provided", () => {
  const prompt = buildCompactHistorySystemPrompt();
  assert.doesNotMatch(prompt, /\[Transcript\]/);
  assert.doesNotMatch(prompt, /Do not output only the path/);
  assert.match(prompt, /\[Open Items\]/);
});

test("buildCompactHistorySystemPrompt includes filled transcript section example when provided", () => {
  const path = "/data/transcripts/s1";
  const prompt = buildCompactHistorySystemPrompt(path);
  assert.match(prompt, /Example \[Transcript\] section shape/);
  assert.ok(
    prompt.includes(
      "[Transcript]\n/path/to/sessions/01234567-89ab-4cde-8f01-23456789abcd\nImportant details may be recovered by reading transcript.jsonl and optional subagents/*.jsonl under this directory with tools.read_file inside execute.",
    ),
  );
  assert.ok(
    prompt.includes(
      `Transcript directory path for this compaction (use this exact path on the transcript line): ${path}`,
    ),
  );
  const exampleBlock = prompt.split("Transcript directory path for this compaction")[0] ?? "";
  assert.doesNotMatch(exampleBlock, /\/Users\//);
  assert.match(prompt, /Do not output only the path/);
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
