import assert from "node:assert/strict";
import { test } from "vitest";

import {
  assistantToolCallMessageFromState,
  extractLastAssistantText,
  finalAssistantHistoryMessageFromState,
} from "./tool-agent.js";

const read = { id: "read", name: "read_file", argumentsJson: '{"path":"README.md"}' };
const readCall = {
  id: read.id,
  type: "function",
  function: { name: read.name, arguments: read.argumentsJson },
};
const lookup = {
  type: "provider-tool",
  id: "lookup",
  name: "web_search",
  label: "Web Search",
  status: "done",
  input: { query: "local protocol" },
};
const run = {
  type: "provider-tool",
  id: "run",
  name: "code_execution",
  status: "done",
  output: { exitCode: 0 },
};
const producer = { instanceId: "demo", model: "model-a" };

test("empty assistant rounds cannot reuse text from before a user message or tool result", () => {
  const empty = { role: "assistant", content: "  ", providerTools: [lookup] };
  const earlier = { role: "assistant", content: "earlier answer" };
  assert.equal(
    extractLastAssistantText({
      messages: [earlier, { role: "user", content: "next question" }, empty],
      steps: 1,
    }),
    undefined,
  );
  assert.equal(
    extractLastAssistantText({
      messages: [
        { ...earlier, tool_calls: [readCall] },
        { role: "tool", tool_call_id: read.id, content: "contents" },
        empty,
      ],
      steps: 2,
    }),
    undefined,
  );
});

test("a final retry preserves tool order, refreshes duplicate IDs, and keeps only the latest reasoning and state", () => {
  const other = { ...lookup, id: "other", input: { query: "second query" } };
  const refreshed = { ...other, output: { hits: 2 } };
  const providerState = { producer, data: { step: 2 } };
  const message = finalAssistantHistoryMessageFromState(
    {
      messages: [
        {
          role: "assistant",
          content: "earlier turn",
          providerTools: [{ ...lookup, id: "earlier" }],
        },
        { role: "user", content: "lookup" },
        {
          role: "assistant",
          content: "",
          reasoning: "first attempt",
          providerState: { producer, data: { step: 1 } },
          providerTools: [lookup, other],
        },
        {
          role: "assistant",
          content: "draft",
          reasoning: "final attempt",
          providerState,
          providerTools: [refreshed, run],
        },
      ],
      steps: 2,
    },
    "recovered answer",
  );

  assert.equal(message.role, "assistant");
  assert.deepEqual(message.content, [
    { type: "reasoning", text: "final attempt" },
    lookup,
    refreshed,
    run,
    { type: "text", text: "recovered answer" },
  ]);
  assert.deepEqual(message.providerState, providerState);
});

test("a text-only retry keeps provider tools back to the last local tool call", () => {
  const message = finalAssistantHistoryMessageFromState(
    {
      messages: [
        { role: "assistant", content: "", tool_calls: [readCall], providerTools: [run] },
        { role: "assistant", content: "", providerTools: [lookup] },
        { role: "assistant", content: "done" },
      ],
      steps: 3,
    },
    "done",
  );
  assert.deepEqual(message.content, [lookup, { type: "text", text: "done" }]);
});

test("a local tool call keeps its reasoning and provider tools from the current and retried rounds", () => {
  const message = assistantToolCallMessageFromState(
    {
      messages: [
        { role: "user", content: "lookup and read" },
        { role: "assistant", content: "", providerTools: [lookup] },
        {
          role: "assistant",
          content: "",
          reasoning: "checking files",
          providerTools: [run],
          tool_calls: [readCall],
        },
      ],
      steps: 2,
    },
    [read],
  );
  assert.equal(message?.role, "assistant");
  assert.deepEqual(message.content, [{ type: "reasoning", text: "checking files" }, lookup, run]);
  assert.deepEqual(message.toolCalls, [read]);
});
