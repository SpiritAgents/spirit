import assert from "node:assert/strict";
import { test } from "vitest";

import { buildCompactedHistory } from "./compaction-summary.js";
import { transcriptAppendStart } from "./transcript-sync.js";
import { buildSessionTranscriptMessages, serializeSessionTranscriptMessage } from "./transcript.js";
import { MANUAL_COMPACTION_SKIPPED_STATUS } from "./compaction-ui-status.js";
import { wrapCompactContextBlock } from "./llm-context-block.js";
import { createLlmMessageContentFromText, createTextLlmMessage, type LlmMessage } from "./ports.js";

test("buildSessionTranscriptMessages keeps user and assistant messages with toolCalls", () => {
  const messages = buildSessionTranscriptMessages([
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

test("transcript sync appends only new turns after compaction retains a synced tail", () => {
  const lines: string[] = [];
  function sync(history: LlmMessage[]) {
    const live = buildSessionTranscriptMessages(history).map(serializeSessionTranscriptMessage);
    lines.push(...live.slice(transcriptAppendStart(lines, live)));
  }

  const first: LlmMessage[] = [
    { role: "user", content: [{ type: "text", text: "Start", userTextStart: 0 }] },
    createTextLlmMessage("assistant", "Started"),
  ];
  const next = createTextLlmMessage("user", "Continue");
  const reply = createTextLlmMessage("assistant", "Done");
  sync([...first, next]);
  sync([...buildCompactedHistory(first, "Progress"), next, reply]);

  assert.deepEqual(
    lines.map((line) => JSON.parse(line)),
    [...first, next, reply],
  );
});

test("transcripts preserve literal user tags and harness messages quoting compact context", () => {
  const block = wrapCompactContextBlock("Example");
  const history: LlmMessage[] = [
    createTextLlmMessage("user", block),
    { role: "user", content: [{ type: "text", source: "harness", text: "Example: " + block }] },
  ];
  assert.deepEqual(buildSessionTranscriptMessages(history), history);
});
