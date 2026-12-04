import assert from "node:assert/strict";
import { test } from "vitest";

import {
  assistantToolCallMessageFromState,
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
