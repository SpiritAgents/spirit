import assert from "node:assert/strict";
import { test } from "vitest";

import { setLlmFetchTransportOverrideForTests } from "../llm-fetch.js";
import { AiSdkOpenResponsesTransport } from "../open-responses/ai-sdk-transport.js";
import { AiSdkOpenAiCompatibleTransport } from "./ai-sdk-transport.js";

const EXECUTE_TOOL_DEFINITION = {
  type: "function" as const,
  function: {
    name: "execute",
    description: "Run JS inside sandbox.",
    parameters: {
      type: "object",
      properties: { code: { type: "string" } },
      required: ["code"],
    },
  },
};

function requestToolNamesAndTypes(body: Record<string, unknown>): string[] {
  const tools = Array.isArray(body.tools) ? body.tools : [];
  return tools.map((entry) => {
    const record = entry as Record<string, unknown>;
    if (record.type === "function") {
      const fn = record.function as Record<string, unknown> | undefined;
      return String(fn?.name ?? record.name ?? "function");
    }
    return String(record.type ?? "unknown");
  });
}

test("OpenAI-compatible request body never injects top-level apply_patch or host-executed provider tools", async () => {
  let capturedBody: Record<string, unknown> | undefined;
  setLlmFetchTransportOverrideForTests(async (_input, init) => {
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(
      JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" } }] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  });

  try {
    const result = await new AiSdkOpenAiCompatibleTransport().startToolAgentRound(
      {
        transportKind: "openai-compatible",
        apiKey: "test-key",
        model: "openai/gpt-5.4",
        baseUrl: "https://router.test/v1",
        sdk: "@ai-sdk/openai-compatible",
        options: { applyPatch: true },
        providerTools: [
          {
            label: "Web Search",
            tools: [
              {
                type: "function",
                function: {
                  name: "web_search",
                  description: "Search the web.",
                  parameters: {
                    type: "object",
                    properties: { query: { type: "string" } },
                    required: ["query"],
                  },
                },
              },
            ],
            execute: { path: "/search", body: { query: "{arg.query}" } },
          },
        ],
      },
      { messages: [{ role: "user", content: "edit a file" }], steps: 0 },
      [EXECUTE_TOOL_DEFINITION],
    );

    assert.equal(result.kind, "success");
    assert.ok(capturedBody);
    assert.deepEqual(requestToolNamesAndTypes(capturedBody), ["execute"]);
  } finally {
    setLlmFetchTransportOverrideForTests(undefined);
  }
});

test("OpenAI Responses request body never injects top-level apply_patch even when options.applyPatch is true", async () => {
  let capturedBody: Record<string, unknown> | undefined;
  setLlmFetchTransportOverrideForTests(async (_input, init) => {
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        id: "resp_1",
        created_at: 1700000000,
        model: "gpt-5.4",
        status: "completed",
        output: [
          {
            id: "msg_1",
            type: "message",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: "ok", annotations: [] }],
          },
        ],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  });

  try {
    const result = await new AiSdkOpenResponsesTransport().startToolAgentRound(
      {
        transportKind: "open-responses",
        apiKey: "test-key",
        model: "gpt-5.4",
        baseUrl: "https://api.openai.com/v1",
        sdk: "@ai-sdk/openai",
        options: { applyPatch: true },
      },
      { messages: [{ role: "user", content: "edit a file" }], steps: 0 },
      [EXECUTE_TOOL_DEFINITION],
    );

    assert.equal(result.kind, "success");
    assert.ok(capturedBody);
    assert.deepEqual(requestToolNamesAndTypes(capturedBody), ["execute"]);
  } finally {
    setLlmFetchTransportOverrideForTests(undefined);
  }
});

test("ChatGPT stateless streaming Responses request body never injects top-level apply_patch", async () => {
  let capturedBody: Record<string, unknown> | undefined;
  setLlmFetchTransportOverrideForTests(async (_input, init) => {
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const sse = [
      'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_1","created_at":1700000000,"model":"gpt-5.4"}}\n\n',
      'event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":0,"item":{"type":"message","id":"msg_1","role":"assistant"}}\n\n',
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","item_id":"msg_1","delta":"ok"}\n\n',
      'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_1","usage":{"input_tokens":1,"output_tokens":1}}}\n\n',
    ].join("");
    return new Response(sse, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  });

  try {
    const result = await new AiSdkOpenResponsesTransport().startToolAgentRound(
      {
        transportKind: "open-responses",
        apiKey: "test-key",
        model: "gpt-5.4",
        baseUrl: "https://chatgpt.com/backend-api/codex",
        sdk: "@ai-sdk/openai",
        options: {
          applyPatch: true,
          statelessStreamingResponses: true,
        },
      },
      { messages: [{ role: "user", content: "edit a file" }], steps: 0 },
      [EXECUTE_TOOL_DEFINITION],
    );

    assert.equal(result.kind, "success");
    assert.ok(capturedBody);
    assert.deepEqual(requestToolNamesAndTypes(capturedBody), ["execute"]);
  } finally {
    setLlmFetchTransportOverrideForTests(undefined);
  }
});
