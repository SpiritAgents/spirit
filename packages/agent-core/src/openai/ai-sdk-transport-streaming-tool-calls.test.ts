import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "vitest";
import type { TextStreamPart } from "ai";

import type { JsonValue, LlmStreamEvent, ToolAgentRoundCompletion } from "../ports.js";
import type { ToolAgentState } from "../tool-agent.js";
import {
  AiSdkOpenAiCompatibleTransport,
  aiSdkEventStreamToRuntimeEvents,
  createDeferred,
} from "./ai-sdk-transport.js";
import { startOpenAiToolAgentState } from "./tool-agent-helpers.js";

const READ_FILE_TOOLS: JsonValue = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a file",
      parameters: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
      },
    },
  },
];

test("Google (@ai-sdk/google) streaming round preserves functionCall tool calls and previews", async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
    });
    response.end(
      `data: ${JSON.stringify({
        candidates: [
          {
            content: {
              role: "model",
              parts: [
                {
                  functionCall: {
                    name: "read_file",
                    args: { path: "README.md" },
                  },
                },
              ],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata: {
          promptTokenCount: 10,
          candidatesTokenCount: 5,
          totalTokenCount: 15,
        },
      })}\n\n`,
    );
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const port = (server.address() as AddressInfo).port;
    const transport = new AiSdkOpenAiCompatibleTransport();
    const state = startOpenAiToolAgentState(
      [],
      "Read README.md",
      process.cwd(),
      [],
      [],
      "gemini-2.5-flash",
    );
    const started = await transport.startToolAgentRoundStreaming(
      {
        apiKey: "test-key",
        model: "gemini-2.5-flash",
        baseUrl: `http://127.0.0.1:${port}/v1beta`,
        sdk: "@ai-sdk/google",
      },
      state,
      READ_FILE_TOOLS,
    );

    const events: LlmStreamEvent[] = [];
    for await (const event of started.eventStream) {
      events.push(event);
    }
    const completion = await started.completion;

    assert.equal(completion.kind, "success");
    if (completion.kind !== "success") {
      throw new Error("expected success completion");
    }
    assert.equal(completion.result.step.kind, "tool-calls");
    if (completion.result.step.kind !== "tool-calls") {
      throw new Error("expected tool-calls step");
    }
    assert.equal(completion.result.step.calls.length, 1);
    assert.equal(completion.result.step.calls[0]?.name, "read_file");
    assert.deepEqual(JSON.parse(completion.result.step.calls[0]?.argumentsJson ?? "{}"), {
      path: "README.md",
    });
    assert.ok(
      events.some(
        (event) =>
          event.kind === "streaming-tool-preview" &&
          event.toolName === "read_file" &&
          event.argumentsJson.includes("README.md"),
      ),
    );
  } finally {
    server.close();
  }
});

test("Cohere (@ai-sdk/cohere) streaming round aggregates tool-input-start/delta/tool-call", async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
    });
    response.write(
      `event: message-start\ndata: ${JSON.stringify({
        type: "message-start",
        id: "msg_1",
        delta: {
          message: { role: "assistant", content: [], tool_plan: "", tool_calls: [], citations: [] },
        },
      })}\n\n`,
    );
    response.write(
      `event: tool-call-start\ndata: ${JSON.stringify({
        type: "tool-call-start",
        index: 0,
        delta: {
          message: {
            tool_calls: {
              id: "cohere_call_1",
              type: "function",
              function: { name: "read_file", arguments: "" },
            },
          },
        },
      })}\n\n`,
    );
    response.write(
      `event: tool-call-delta\ndata: ${JSON.stringify({
        type: "tool-call-delta",
        index: 0,
        delta: {
          message: {
            tool_calls: {
              function: { arguments: '{"path":' },
            },
          },
        },
      })}\n\n`,
    );
    response.write(
      `event: tool-call-delta\ndata: ${JSON.stringify({
        type: "tool-call-delta",
        index: 0,
        delta: {
          message: {
            tool_calls: {
              function: { arguments: '"README.md"}' },
            },
          },
        },
      })}\n\n`,
    );
    response.write(
      `event: tool-call-end\ndata: ${JSON.stringify({ type: "tool-call-end", index: 0 })}\n\n`,
    );
    response.write(
      `event: message-end\ndata: ${JSON.stringify({
        type: "message-end",
        delta: {
          finish_reason: "TOOL_CALL",
          usage: { tokens: { input_tokens: 10, output_tokens: 5 } },
        },
      })}\n\n`,
    );
    response.end();
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const port = (server.address() as AddressInfo).port;
    const transport = new AiSdkOpenAiCompatibleTransport();
    const state = startOpenAiToolAgentState(
      [],
      "Read README.md",
      process.cwd(),
      [],
      [],
      "command-a-03-2025",
    );
    const started = await transport.startToolAgentRoundStreaming(
      {
        apiKey: "test-key",
        model: "command-a-03-2025",
        baseUrl: `http://127.0.0.1:${port}/v2`,
        sdk: "@ai-sdk/cohere",
      },
      state,
      READ_FILE_TOOLS,
    );

    const events: LlmStreamEvent[] = [];
    for await (const event of started.eventStream) {
      events.push(event);
    }
    const completion = await started.completion;

    assert.equal(completion.kind, "success");
    if (completion.kind !== "success") {
      throw new Error("expected success completion");
    }
    assert.equal(completion.result.step.kind, "tool-calls");
    if (completion.result.step.kind !== "tool-calls") {
      throw new Error("expected tool-calls step");
    }
    assert.deepEqual(completion.result.step.calls, [
      {
        id: "cohere_call_1",
        name: "read_file",
        argumentsJson: '{"path":"README.md"}',
      },
    ]);
    assert.ok(
      events.some(
        (event) =>
          event.kind === "streaming-tool-preview" &&
          event.toolCallId === "cohere_call_1" &&
          event.toolName === "read_file" &&
          event.argumentsJson === '{"path":"README.md"}',
      ),
    );
  } finally {
    server.close();
  }
});

test("aiSdkEventStreamToRuntimeEvents handles tool-call-only structured streams without raw chunks", async () => {
  async function* structuredOnlyStream(): AsyncGenerator<TextStreamPart<any>> {
    yield {
      type: "tool-call",
      toolCallId: "gateway_call_1",
      toolName: "read_file",
      input: { path: "package.json" },
    };
    yield {
      type: "tool-call",
      toolCallId: "gateway_call_2",
      toolName: "read_file",
      input: { path: "tsconfig.json" },
    };
  }

  const nextState: ToolAgentState = { messages: [], steps: 1 };
  const completion = createDeferred<ToolAgentRoundCompletion<ToolAgentState>>();
  const events: LlmStreamEvent[] = [];

  for await (const event of aiSdkEventStreamToRuntimeEvents(
    structuredOnlyStream(),
    {},
    nextState,
    [],
    completion,
    false,
    { apiKey: "test-key", model: "gateway-model", sdk: "@ai-sdk/gateway" },
  )) {
    events.push(event);
  }

  const result = await completion.promise;
  assert.equal(result.kind, "success");
  if (result.kind !== "success") {
    throw new Error("expected success completion");
  }
  assert.equal(result.result.step.kind, "tool-calls");
  if (result.result.step.kind !== "tool-calls") {
    throw new Error("expected tool-calls step");
  }
  assert.deepEqual(result.result.step.calls, [
    { id: "gateway_call_1", name: "read_file", argumentsJson: '{"path":"package.json"}' },
    { id: "gateway_call_2", name: "read_file", argumentsJson: '{"path":"tsconfig.json"}' },
  ]);
  assert.equal(events.filter((event) => event.kind === "streaming-tool-preview").length, 2);
});

test("OpenAI-compatible streaming round does not duplicate tool calls or previews when raw and structured events both arrive", async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
    });
    const chunks = [
      {
        id: "chatcmpl-1",
        object: "chat.completion.chunk",
        created: 0,
        model: "test-model",
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_openai_1",
                  type: "function",
                  function: { name: "read_file", arguments: '{"path":' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      },
      {
        id: "chatcmpl-1",
        object: "chat.completion.chunk",
        created: 0,
        model: "test-model",
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  function: { arguments: '"README.md"}' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      },
      {
        id: "chatcmpl-1",
        object: "chat.completion.chunk",
        created: 0,
        model: "test-model",
        choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      },
    ];
    for (const chunk of chunks) {
      response.write(`data: ${JSON.stringify(chunk)}\n\n`);
    }
    response.end("data: [DONE]\n\n");
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const port = (server.address() as AddressInfo).port;
    const transport = new AiSdkOpenAiCompatibleTransport();
    const state = startOpenAiToolAgentState(
      [],
      "Read README.md",
      process.cwd(),
      [],
      [],
      "test-model",
    );
    const started = await transport.startToolAgentRoundStreaming(
      {
        apiKey: "test-key",
        model: "test-model",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        sdk: "@ai-sdk/openai-compatible",
      },
      state,
      READ_FILE_TOOLS,
    );

    const events: LlmStreamEvent[] = [];
    for await (const event of started.eventStream) {
      events.push(event);
    }
    const completion = await started.completion;

    assert.equal(completion.kind, "success");
    if (completion.kind !== "success") {
      throw new Error("expected success completion");
    }
    assert.equal(completion.result.step.kind, "tool-calls");
    if (completion.result.step.kind !== "tool-calls") {
      throw new Error("expected tool-calls step");
    }
    assert.deepEqual(completion.result.step.calls, [
      {
        id: "call_openai_1",
        name: "read_file",
        argumentsJson: '{"path":"README.md"}',
      },
    ]);
    assert.equal(
      events.filter(
        (event) =>
          event.kind === "streaming-tool-preview" && event.argumentsJson === '{"path":"README.md"}',
      ).length,
      1,
    );
  } finally {
    server.close();
  }
});
