import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "vitest";

import { setLlmFetchTransportOverrideForTests } from "./llm-fetch.js";
import { AiSdkAnthropicTransport } from "./anthropic/ai-sdk-transport.js";
import { AiSdkBedrockTransport } from "./bedrock/ai-sdk-transport.js";
import { bedrockSupportsPromptCaching } from "./bedrock/bedrock-compat.js";
import { AiSdkOpenResponsesTransport } from "./open-responses/ai-sdk-transport.js";
import { buildResponsesProviderOptions } from "./open-responses/model-factory.js";
import {
  AiSdkOpenAiCompatibleTransport,
  buildAiSdkProviderOptionsForTests,
} from "./openai/ai-sdk-transport.js";
import { applyCodeCompletionTransportProfile } from "./code-completion/transport-profile.js";
import {
  deriveSessionPromptCacheKey,
  findRecentCacheableTurnTailIndices,
  getTransportConfigPromptCacheKey,
  normalizePromptCacheKey,
  PROMPT_CACHE_KEY_MAX_LENGTH,
  setTransportConfigPromptCacheKey,
} from "./prompt-cache.js";
import type { LlmTransportConfig } from "./provider-config.js";

const SAMPLE_TOOLS = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a file",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    },
  },
  {
    type: "function",
    function: {
      name: "execute",
      description: "Run tool script",
      parameters: { type: "object", properties: { code: { type: "string" } }, required: ["code"] },
    },
  },
];

const MULTI_TURN_STATE = {
  messages: [
    { role: "system", content: "You are Spirit.\n\nStatic instructions." },
    { role: "user", content: "Turn 1 question" },
    {
      role: "assistant",
      content: "Reading files",
      tool_calls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "read_file", arguments: '{"path":"a.ts"}' },
        },
        {
          id: "call_2",
          type: "function",
          function: { name: "read_file", arguments: '{"path":"b.ts"}' },
        },
      ],
    },
    { role: "tool", tool_call_id: "call_1", content: "file a" },
    { role: "tool", tool_call_id: "call_2", content: "file b" },
    { role: "assistant", content: "Summarized files" },
    { role: "user", content: "Turn 2 follow-up" },
  ],
  steps: 0,
};

test("normalizePromptCacheKey and deriveSessionPromptCacheKey enforce deterministic <= 64 char keys", () => {
  assert.equal(normalizePromptCacheKey(undefined), undefined);
  assert.equal(normalizePromptCacheKey("   "), undefined);
  assert.equal(
    deriveSessionPromptCacheKey("11111111-2222-3333-4444-555555555555"),
    "spirit:11111111-2222-3333-4444-555555555555",
  );

  const longA = deriveSessionPromptCacheKey(`session-${"a".repeat(80)}`);
  const longB = deriveSessionPromptCacheKey(`session-${"b".repeat(80)}`);
  assert.ok(longA && longB);
  assert.equal(longA.length, PROMPT_CACHE_KEY_MAX_LENGTH);
  assert.equal(longB.length, PROMPT_CACHE_KEY_MAX_LENGTH);
  assert.notEqual(longA, longB);
  assert.equal(longA, deriveSessionPromptCacheKey(`session-${"a".repeat(80)}`));
});

test("setTransportConfigPromptCacheKey mutates only OpenAI-family configs and clears on empty input", () => {
  const responsesConfig: LlmTransportConfig = {
    transportKind: "open-responses",
    apiKey: "k",
    model: "gpt-5",
  };
  setTransportConfigPromptCacheKey(responsesConfig, "spirit:sess-1");
  assert.equal(getTransportConfigPromptCacheKey(responsesConfig), "spirit:sess-1");

  setTransportConfigPromptCacheKey(responsesConfig, "   ");
  assert.equal(getTransportConfigPromptCacheKey(responsesConfig), undefined);
  assert.equal("promptCacheKey" in responsesConfig, false);

  const anthropicConfig: LlmTransportConfig = {
    transportKind: "anthropic",
    apiKey: "k",
    model: "claude-sonnet-4-6",
  };
  setTransportConfigPromptCacheKey(anthropicConfig, "spirit:sess-1");
  assert.equal(getTransportConfigPromptCacheKey(anthropicConfig), undefined);
});

test("findRecentCacheableTurnTailIndices groups consecutive user/tool messages and skips empty or assistant turns", () => {
  const indices = findRecentCacheableTurnTailIndices([
    { role: "system", content: "sys" },
    { role: "user", content: "u1" },
    { role: "assistant", content: [{ type: "reasoning", text: "think" }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "1" }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "2" }] },
    { role: "assistant", content: "reply" },
    { role: "user", content: "u2" },
    { role: "user", content: "   " },
  ]);

  assert.deepEqual([...indices], [4, 6]);
});

test("Anthropic transport emits <= 4 cache_control breakpoints across system, last tool, and recent user/tool turns", async () => {
  let capturedBody: Record<string, unknown> | undefined;
  setLlmFetchTransportOverrideForTests(async (_input, init) => {
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        id: "msg_cache",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 10, output_tokens: 1 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });

  try {
    const result = await new AiSdkAnthropicTransport().startToolAgentRound(
      {
        transportKind: "anthropic",
        apiKey: "k",
        model: "claude-sonnet-4-6",
        baseUrl: "http://127.0.0.1:18300/v1",
      },
      MULTI_TURN_STATE,
      SAMPLE_TOOLS,
    );
    assert.equal(result.kind, "success");
  } finally {
    setLlmFetchTransportOverrideForTests(undefined);
  }

  const system = capturedBody?.system as Array<Record<string, unknown>>;
  assert.deepEqual(system[0]?.cache_control, { type: "ephemeral" });

  const tools = capturedBody?.tools as Array<Record<string, unknown>>;
  assert.equal(tools[0]?.cache_control, undefined);
  assert.deepEqual(tools[1]?.cache_control, { type: "ephemeral" });

  const messages = capturedBody?.messages as Array<{
    role: string;
    content: Array<Record<string, unknown>>;
  }>;
  assert.equal(messages[0]?.content[0]?.cache_control, undefined);
  // Parallel tool_1 + tool_2 merged into one user turn: only tail tool_2 carries cache_control.
  assert.equal(messages[2]?.content[0]?.cache_control, undefined);
  assert.deepEqual(messages[2]?.content[1]?.cache_control, { type: "ephemeral" });
  assert.deepEqual(messages[4]?.content[0]?.cache_control, { type: "ephemeral" });

  const serialized = JSON.stringify(capturedBody);
  const breakpointCount = serialized.match(/"cache_control"/g)?.length ?? 0;
  assert.equal(breakpointCount, 4);
});

test("Anthropic transport skips cache_control for code-completion profile and minimax sdk", async () => {
  const capturedBodies: Array<Record<string, unknown>> = [];
  setLlmFetchTransportOverrideForTests(async (_input, init) => {
    capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(
      JSON.stringify({
        id: "msg_no_cache",
        type: "message",
        role: "assistant",
        model: "test-model",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 10, output_tokens: 1 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });

  try {
    const transport = new AiSdkAnthropicTransport();
    const codeCompletionConfig = applyCodeCompletionTransportProfile({
      transportKind: "anthropic",
      apiKey: "k",
      model: "claude-sonnet-4-6",
      baseUrl: "http://127.0.0.1:18300/v1",
    }) as import("./anthropic/anthropic-compat.js").AnthropicTransportConfig;

    await transport.startToolAgentRound(codeCompletionConfig, MULTI_TURN_STATE, SAMPLE_TOOLS);
    await transport.startToolAgentRound(
      {
        transportKind: "anthropic",
        apiKey: "k",
        model: "MiniMax-M2.5",
        sdk: "@ai-sdk/minimax",
        baseUrl: "http://127.0.0.1:18300/anthropic/v1",
      },
      MULTI_TURN_STATE,
      SAMPLE_TOOLS,
    );
  } finally {
    setLlmFetchTransportOverrideForTests(undefined);
  }

  assert.equal(capturedBodies.length, 2);
  for (const body of capturedBodies) {
    assert.equal(JSON.stringify(body).includes("cache_control"), false);
  }
});

test("Bedrock transport emits cachePoint for Claude and Nova via SDK message options without mutating IAM-signed bodies", async () => {
  assert.equal(bedrockSupportsPromptCaching("us.anthropic.claude-sonnet-4-6"), true);
  assert.equal(bedrockSupportsPromptCaching("anthropic.claude-3-5-sonnet-20241022-v2:0"), true);
  assert.equal(bedrockSupportsPromptCaching("us.anthropic.claude-3-5-haiku-20241022-v1:0"), true);
  assert.equal(bedrockSupportsPromptCaching("us.anthropic.claude-3-7-sonnet-20250219-v1:0"), true);
  assert.equal(bedrockSupportsPromptCaching("anthropic.claude-3-haiku-20240307-v1:0"), false);
  assert.equal(bedrockSupportsPromptCaching("us.anthropic.claude-3-sonnet-20240229-v1:0"), false);
  assert.equal(bedrockSupportsPromptCaching("anthropic.claude-3-opus-20240229-v1:0"), false);
  assert.equal(bedrockSupportsPromptCaching("anthropic.claude-3-5-sonnet-20240620-v1:0"), false);
  assert.equal(bedrockSupportsPromptCaching("anthropic.claude-instant-v1"), false);
  assert.equal(bedrockSupportsPromptCaching("anthropic.claude-v2:1"), false);
  assert.equal(bedrockSupportsPromptCaching("us.amazon.nova-pro-v1:0"), true);
  assert.equal(bedrockSupportsPromptCaching("amazon.nova-canvas-v1:0"), false);
  assert.equal(bedrockSupportsPromptCaching("meta.llama3-70b-instruct-v1:0"), false);

  const capturedByModel = new Map<
    string,
    { rawBody: string; body: Record<string, unknown>; headers: Headers }
  >();
  setLlmFetchTransportOverrideForTests(async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const match = /\/model\/([^/]+)\/converse/.exec(url);
    const modelId = match ? decodeURIComponent(match[1] ?? "") : url;
    const rawBody = String(init?.body ?? "");
    capturedByModel.set(modelId, {
      rawBody,
      body: JSON.parse(rawBody) as Record<string, unknown>,
      headers: new Headers(init?.headers),
    });
    return new Response(
      JSON.stringify({
        metrics: { latencyMs: 1 },
        output: { message: { role: "assistant", content: [{ text: "ok" }] } },
        stopReason: "end_turn",
        usage: { inputTokens: 10, outputTokens: 1, totalTokens: 11 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });

  try {
    const transport = new AiSdkBedrockTransport();
    // Exercise IAM SigV4 signing on Claude with tools to confirm the signed body is never mutated
    // after AwsV4Signer computes its signature.
    const claudeResult = await transport.startToolAgentRound(
      {
        transportKind: "bedrock",
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        model: "us.anthropic.claude-sonnet-4-6",
        region: "us-east-1",
        baseUrl: "http://127.0.0.1:18301",
      },
      MULTI_TURN_STATE,
      SAMPLE_TOOLS,
    );
    assert.equal(claudeResult.kind, "success");

    for (const model of [
      "us.amazon.nova-pro-v1:0",
      "anthropic.claude-3-haiku-20240307-v1:0",
      "meta.llama3-70b-instruct-v1:0",
    ]) {
      const result = await transport.startToolAgentRound(
        {
          transportKind: "bedrock",
          apiKey: "k",
          model,
          region: "us-east-1",
          baseUrl: "http://127.0.0.1:18301",
        },
        MULTI_TURN_STATE,
        SAMPLE_TOOLS,
      );
      assert.equal(result.kind, "success");
    }
  } finally {
    setLlmFetchTransportOverrideForTests(undefined);
  }

  const claude = capturedByModel.get("us.anthropic.claude-sonnet-4-6")!;
  assert.match(claude.headers.get("authorization") ?? "", /^AWS4-HMAC-SHA256 /);
  const signedPayloadHash = claude.headers.get("x-amz-content-sha256");
  if (signedPayloadHash && signedPayloadHash !== "UNSIGNED-PAYLOAD") {
    assert.equal(signedPayloadHash, createHash("sha256").update(claude.rawBody).digest("hex"));
  }
  // System cachePoint covers the toolConfig + system prefix in Bedrock Converse evaluation order.
  assert.deepEqual((claude.body.system as unknown[]).at(-1), { cachePoint: { type: "default" } });
  assert.equal(JSON.stringify(claude.body).match(/"cachePoint"/g)?.length, 3);

  const novaBody = capturedByModel.get("us.amazon.nova-pro-v1:0")!.body;
  assert.deepEqual((novaBody.system as unknown[]).at(-1), { cachePoint: { type: "default" } });
  assert.equal(JSON.stringify(novaBody).match(/"cachePoint"/g)?.length, 3);

  const legacyClaudeBody = capturedByModel.get("anthropic.claude-3-haiku-20240307-v1:0")!.body;
  assert.equal(JSON.stringify(legacyClaudeBody).includes("cachePoint"), false);

  const llamaBody = capturedByModel.get("meta.llama3-70b-instruct-v1:0")!.body;
  assert.equal(JSON.stringify(llamaBody).includes("cachePoint"), false);
});

test("Open Responses transport emits prompt_cache_key on openai, azure, xai, and stateless streaming", async () => {
  const cacheKey = deriveSessionPromptCacheKey("sess-abc-123");
  assert.ok(cacheKey);

  const capturedBodies: Array<Record<string, unknown>> = [];
  setLlmFetchTransportOverrideForTests(async (_input, init) => {
    const parsed = JSON.parse(String(init?.body)) as Record<string, unknown>;
    capturedBodies.push(parsed);
    if (parsed.stream === true) {
      const sse = [
        "event: response.completed",
        'data: {"type":"response.completed","response":{"id":"resp_s1","object":"response","status":"completed","model":"gpt-5","output":[{"id":"msg_1","type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"ok","annotations":[]}]}],"usage":{"input_tokens":10,"output_tokens":1,"total_tokens":11}}}',
        "",
      ].join("\n");
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    return new Response(
      JSON.stringify({
        id: "resp_1",
        object: "response",
        status: "completed",
        model: "gpt-5",
        output: [
          {
            id: "msg_1",
            type: "message",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: "ok", annotations: [] }],
          },
        ],
        usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });

  try {
    const transport = new AiSdkOpenResponsesTransport();

    await transport.startToolAgentRound(
      {
        transportKind: "open-responses",
        apiKey: "k",
        model: "gpt-5",
        sdk: "@ai-sdk/openai",
        baseUrl: "http://127.0.0.1:18302/v1",
        promptCacheKey: cacheKey,
      },
      MULTI_TURN_STATE,
      SAMPLE_TOOLS,
    );

    await transport.startToolAgentRound(
      {
        transportKind: "open-responses",
        apiKey: "k",
        model: "gpt-5",
        sdk: "@ai-sdk/openai",
        baseUrl: "http://127.0.0.1:18302/v1",
        options: { statelessStreamingResponses: true },
        promptCacheKey: cacheKey,
      },
      MULTI_TURN_STATE,
      SAMPLE_TOOLS,
    );

    await transport.startToolAgentRound(
      {
        transportKind: "open-responses",
        apiKey: "k",
        model: "my-deploy",
        sdk: "@ai-sdk/azure",
        baseUrl: "https://myres.openai.azure.com/openai/v1",
        promptCacheKey: cacheKey,
      },
      MULTI_TURN_STATE,
      SAMPLE_TOOLS,
    );

    await transport.startToolAgentRound(
      {
        transportKind: "open-responses",
        apiKey: "k",
        model: "grok-4",
        sdk: "@ai-sdk/xai",
        baseUrl: "http://127.0.0.1:18303/v1",
        promptCacheKey: cacheKey,
      },
      MULTI_TURN_STATE,
      [],
    );
  } finally {
    setLlmFetchTransportOverrideForTests(undefined);
  }

  assert.equal(capturedBodies.length, 4);
  for (const body of capturedBodies) {
    assert.equal(body.prompt_cache_key, cacheKey);
  }
});

test("Open Responses providerOptions suppress promptCacheKey for code-completion and forward it on gateway routes", () => {
  const cacheKey = "spirit:sess-gateway";

  const openaiGateway = buildResponsesProviderOptions({
    transportKind: "open-responses",
    apiKey: "k",
    model: "openai/gpt-5",
    sdk: "@ai-sdk/gateway",
    promptCacheKey: cacheKey,
  });
  assert.equal(openaiGateway.openai?.promptCacheKey, cacheKey);

  const xaiGateway = buildResponsesProviderOptions({
    transportKind: "open-responses",
    apiKey: "k",
    model: "xai/grok-4",
    sdk: "@ai-sdk/gateway",
    promptCacheKey: cacheKey,
  });
  assert.equal(xaiGateway.xai?.promptCacheKey, cacheKey);

  const codeCompletionConfig = applyCodeCompletionTransportProfile({
    transportKind: "open-responses",
    apiKey: "k",
    model: "gpt-5",
    sdk: "@ai-sdk/openai",
    promptCacheKey: cacheKey,
  }) as import("./open-responses/responses-compat.js").OpenResponsesTransportConfig;
  assert.equal(
    buildResponsesProviderOptions(codeCompletionConfig).openai?.promptCacheKey,
    undefined,
  );
});

test("OpenAI-compatible transport emits Alibaba cache_control and Gateway promptCacheKey without injecting unknown fields on generic endpoints", async () => {
  assert.deepEqual(
    buildAiSdkProviderOptionsForTests({
      transportKind: "openai-compatible",
      apiKey: "k",
      model: "openai/gpt-5",
      sdk: "@ai-sdk/gateway",
      promptCacheKey: "spirit:sess-chat",
    }),
    { openai: { promptCacheKey: "spirit:sess-chat" } },
  );

  const capturedBodies: Array<Record<string, unknown>> = [];
  setLlmFetchTransportOverrideForTests(async (_input, init) => {
    capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(
      JSON.stringify({
        id: "chatcmpl_1",
        object: "chat.completion",
        created: 1,
        model: "qwen3-max",
        choices: [
          { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });

  try {
    const transport = new AiSdkOpenAiCompatibleTransport();
    await transport.startToolAgentRound(
      {
        transportKind: "openai-compatible",
        apiKey: "k",
        model: "qwen3-max",
        sdk: "@ai-sdk/alibaba",
        baseUrl: "http://127.0.0.1:18304/v1",
      },
      MULTI_TURN_STATE,
      SAMPLE_TOOLS,
    );
    await transport.startToolAgentRound(
      {
        transportKind: "openai-compatible",
        apiKey: "k",
        model: "generic-model",
        baseUrl: "http://127.0.0.1:18305/v1",
        promptCacheKey: "spirit:sess-generic",
      },
      MULTI_TURN_STATE,
      SAMPLE_TOOLS,
    );
  } finally {
    setLlmFetchTransportOverrideForTests(undefined);
  }

  assert.equal(capturedBodies.length, 2);
  assert.equal(JSON.stringify(capturedBodies[0]).match(/"cache_control"/g)?.length, 3);
  assert.equal("prompt_cache_key" in capturedBodies[1]!, false);
  assert.equal(JSON.stringify(capturedBodies[1]).includes("cache_control"), false);
});
