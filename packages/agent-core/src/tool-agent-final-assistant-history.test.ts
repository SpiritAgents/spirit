import assert from "node:assert/strict";
import { test } from "vitest";

import {
  assistantToolCallMessageFromState,
  extractLastAssistantText,
  finalAssistantHistoryMessageFromState,
} from "./tool-agent.js";

test("finalAssistantHistoryMessageFromState preserves providerState and reasoning from last assistant", () => {
  const message = finalAssistantHistoryMessageFromState(
    {
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: "draft",
          reasoning: "internal chain of thought",
          providerState: { openAiResponses: { responseId: "resp_final" } },
        },
      ],
      steps: 1,
    },
    "final text",
  );

  assert.equal(message.role, "assistant");
  assert.deepEqual(message.content, [
    { type: "reasoning", text: "internal chain of thought" },
    { type: "text", text: "final text" },
  ]);
  assert.deepEqual(message.providerState, {
    openAiResponses: { responseId: "resp_final" },
  });
});

test("assistantToolCallMessageFromState preserves reasoning alongside tool calls", () => {
  const message = assistantToolCallMessageFromState(
    {
      messages: [
        { role: "user", content: "inspect" },
        {
          role: "assistant",
          content: "",
          reasoning: "deciding which tool to run",
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "read_file", arguments: '{"path":"README.md"}' },
            },
          ],
          providerState: { producer: { instanceId: "inst-1", model: "demo" }, data: { k: 1 } },
        },
      ],
      steps: 1,
    },
    [{ id: "call_1", name: "read_file", argumentsJson: '{"path":"README.md"}' }],
  );

  assert.ok(message);
  assert.equal(message.role, "assistant");
  assert.deepEqual(message.content, [{ type: "reasoning", text: "deciding which tool to run" }]);
  assert.equal(message.toolCalls?.[0]?.id, "call_1");
});

test("finalAssistantHistoryMessageFromState preserves providerTools in canonical order alongside reasoning and text", () => {
  const message = finalAssistantHistoryMessageFromState(
    {
      messages: [
        { role: "user", content: "lookup" },
        {
          role: "assistant",
          content: "draft",
          reasoning: "checking docs",
          providerTools: [
            {
              type: "provider-tool",
              id: "pt-1",
              name: "web_search",
              label: "Web Search",
              status: "done",
              output: { action: { type: "search", query: "local protocol" } },
            },
          ],
          providerState: {
            producer: { instanceId: "inst-1", model: "demo" },
            data: { responseId: "resp_1" },
          },
        },
      ],
      steps: 1,
    },
    "final answer",
  );

  assert.equal(message.role, "assistant");
  assert.deepEqual(message.content, [
    { type: "reasoning", text: "checking docs" },
    {
      type: "provider-tool",
      id: "pt-1",
      name: "web_search",
      label: "Web Search",
      status: "done",
      output: { action: { type: "search", query: "local protocol" } },
    },
    { type: "text", text: "final answer" },
  ]);
});

test("assistantToolCallMessageFromState preserves providerTools alongside local tool calls", () => {
  const message = assistantToolCallMessageFromState(
    {
      messages: [
        { role: "user", content: "lookup and read" },
        {
          role: "assistant",
          content: "",
          providerTools: [
            {
              type: "provider-tool",
              id: "pt-2",
              name: "web_search",
              status: "done",
              input: { query: "config schema" },
            },
          ],
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "read_file", arguments: '{"path":"config.json"}' },
            },
          ],
        },
      ],
      steps: 1,
    },
    [{ id: "call_1", name: "read_file", argumentsJson: '{"path":"config.json"}' }],
  );

  assert.ok(message);
  assert.deepEqual(message.content, [
    {
      type: "provider-tool",
      id: "pt-2",
      name: "web_search",
      status: "done",
      input: { query: "config schema" },
    },
  ]);
  assert.equal(message.toolCalls?.[0]?.id, "call_1");
});

test("extractLastAssistantText stops at non-assistant boundary on later turns with empty provider-tool-only rounds", () => {
  const afterUserTurn = extractLastAssistantText({
    messages: [
      { role: "system", content: "system prompt" },
      { role: "user", content: "turn 1" },
      { role: "assistant", content: "turn 1 answer" },
      { role: "user", content: "turn 2" },
      {
        role: "assistant",
        content: "",
        providerTools: [
          {
            type: "provider-tool",
            id: "pt-turn2",
            name: "web_search",
            status: "done",
            input: { query: "status check" },
          },
        ],
      },
    ],
    steps: 1,
  });
  assert.equal(afterUserTurn, undefined);

  const afterToolResult = extractLastAssistantText({
    messages: [
      { role: "user", content: "inspect" },
      {
        role: "assistant",
        content: "checking files",
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "read_file", arguments: '{"path":"README.md"}' },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: "readme contents" },
      {
        role: "assistant",
        content: "   ",
        providerTools: [
          {
            type: "provider-tool",
            id: "pt-after-tool",
            name: "web_search",
            status: "done",
          },
        ],
      },
    ],
    steps: 2,
  });
  assert.equal(afterToolResult, undefined);
});

test("finalAssistantHistoryMessageFromState collects providerTools chronologically across empty-text retry boundary", () => {
  const message = finalAssistantHistoryMessageFromState(
    {
      messages: [
        { role: "user", content: "turn 1" },
        {
          role: "assistant",
          content: "turn 1 answer",
          providerTools: [
            {
              type: "provider-tool",
              id: "pt-old-turn",
              name: "web_search",
              status: "done",
            },
          ],
        },
        { role: "user", content: "turn 2" },
        {
          role: "assistant",
          content: "",
          reasoning: "first attempt thought",
          providerState: { producer: { instanceId: "inst-1", model: "demo" }, data: { step: 1 } },
          providerTools: [
            {
              type: "provider-tool",
              id: "pt-1",
              name: "web_search",
              label: "Web Search",
              status: "done",
              input: { query: "first query" },
            },
            {
              type: "provider-tool",
              id: "pt-2",
              name: "web_search",
              status: "done",
              input: { query: "second query" },
            },
          ],
        },
        {
          role: "assistant",
          content: "recovered answer",
          reasoning: "final attempt thought",
          providerState: { producer: { instanceId: "inst-1", model: "demo" }, data: { step: 2 } },
          providerTools: [
            {
              type: "provider-tool",
              id: "pt-2",
              name: "web_search",
              status: "done",
              input: { query: "second query" },
              output: { hits: 2 },
            },
            {
              type: "provider-tool",
              id: "pt-3",
              name: "code_execution",
              status: "done",
              output: { exitCode: 0 },
            },
          ],
        },
      ],
      steps: 2,
    },
    "recovered answer",
  );

  assert.equal(message.role, "assistant");
  assert.deepEqual(message.content, [
    { type: "reasoning", text: "final attempt thought" },
    {
      type: "provider-tool",
      id: "pt-1",
      name: "web_search",
      label: "Web Search",
      status: "done",
      input: { query: "first query" },
    },
    {
      type: "provider-tool",
      id: "pt-2",
      name: "web_search",
      status: "done",
      input: { query: "second query" },
      output: { hits: 2 },
    },
    {
      type: "provider-tool",
      id: "pt-3",
      name: "code_execution",
      status: "done",
      output: { exitCode: 0 },
    },
    { type: "text", text: "recovered answer" },
  ]);
  assert.deepEqual(message.providerState, {
    producer: { instanceId: "inst-1", model: "demo" },
    data: { step: 2 },
  });
});

test("finalAssistantHistoryMessageFromState keeps providerTools from earlier empty retry when final retry has none and stops before tool_calls", () => {
  const message = finalAssistantHistoryMessageFromState(
    {
      messages: [
        { role: "user", content: "lookup" },
        {
          role: "assistant",
          content: "",
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "read_file", arguments: '{"path":"a.ts"}' },
            },
          ],
          providerTools: [
            {
              type: "provider-tool",
              id: "pt-before-tc",
              name: "web_search",
              status: "done",
            },
          ],
        },
        {
          role: "assistant",
          content: "",
          providerTools: [
            {
              type: "provider-tool",
              id: "pt-empty-attempt",
              name: "web_search",
              status: "done",
              input: { query: "retry lookup" },
            },
          ],
        },
        {
          role: "assistant",
          content: "plain final text",
        },
      ],
      steps: 3,
    },
    "plain final text",
  );

  assert.deepEqual(message.content, [
    {
      type: "provider-tool",
      id: "pt-empty-attempt",
      name: "web_search",
      status: "done",
      input: { query: "retry lookup" },
    },
    { type: "text", text: "plain final text" },
  ]);
});

test("assistantToolCallMessageFromState preserves providerTools from preceding empty-text retry attempts", () => {
  const message = assistantToolCallMessageFromState(
    {
      messages: [
        { role: "user", content: "lookup and read" },
        {
          role: "assistant",
          content: "",
          providerTools: [
            {
              type: "provider-tool",
              id: "pt-empty-before-tc",
              name: "web_search",
              status: "done",
              input: { query: "initial lookup" },
            },
          ],
        },
        {
          role: "assistant",
          content: "",
          providerTools: [
            {
              type: "provider-tool",
              id: "pt-on-tc",
              name: "web_search",
              status: "done",
              input: { query: "retry lookup" },
            },
          ],
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "read_file", arguments: '{"path":"README.md"}' },
            },
          ],
        },
      ],
      steps: 2,
    },
    [{ id: "call_1", name: "read_file", argumentsJson: '{"path":"README.md"}' }],
  );

  assert.ok(message);
  assert.deepEqual(message.content, [
    {
      type: "provider-tool",
      id: "pt-empty-before-tc",
      name: "web_search",
      status: "done",
      input: { query: "initial lookup" },
    },
    {
      type: "provider-tool",
      id: "pt-on-tc",
      name: "web_search",
      status: "done",
      input: { query: "retry lookup" },
    },
  ]);
  assert.equal(message.toolCalls?.[0]?.id, "call_1");
});
