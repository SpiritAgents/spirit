import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type { LanguageModel } from "ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "../index.js";
import { createChatCompletionsPreset } from "./chat-completions.js";
import { createMessagesPreset, resolveMessagesThinkingOption } from "./messages.js";
import { createOpenAiImagesPreset } from "./openai-images.js";
import { createResponsesPreset } from "./responses.js";
import { applyAnthropicPromptCacheMarkers } from "./shared/prompt-cache.js";
import { streamAiSdkTurn } from "./shared/stream-bridge.js";

function createTestContext(instanceId = "fake-inst"): ProviderInstanceContext {
  const saved = new Map<string, { bytes: Uint8Array; mimeType: string }>();
  let seq = 0;
  return {
    instanceId,
    config: {},
    credentials: {
      async get() {
        return "test-secret";
      },
      async update(_slot, updater) {
        return updater("test-secret");
      },
    },
    fetch: globalThis.fetch,
    assets: {
      async read(ref) {
        const entry = saved.get(ref.id);
        if (!entry) throw new Error(`Missing asset ${ref.id}`);
        return entry;
      },
      async save(bytes, mimeType) {
        const id = `asset-${++seq}`;
        saved.set(id, { bytes, mimeType });
        return { id, mimeType, byteLength: bytes.byteLength };
      },
    },
    log: {
      debug() {},
      info() {},
      warn() {},
      error() {},
    },
    signal: new AbortController().signal,
  };
}

describe("@spiritagent/provider presets against local loopback mock", () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }

      if (req.url === "/v1/chat/completions") {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
        });
        const sse = [
          `data: ${JSON.stringify({ id: "chatcmpl-1", object: "chat.completion.chunk", model: "demo-1", choices: [{ index: 0, delta: { role: "assistant", content: "Hello " }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ id: "chatcmpl-1", object: "chat.completion.chunk", model: "demo-1", choices: [{ index: 0, delta: { content: "world!" }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ id: "chatcmpl-1", object: "chat.completion.chunk", model: "demo-1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 } })}\n\n`,
          "data: [DONE]\n\n",
        ].join("");
        res.end(sse);
        return;
      }

      if (req.url === "/v1/images/generations") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                b64_json: Buffer.from("fake-png-bytes").toString("base64"),
                revised_prompt: "a test image",
              },
            ],
          }),
        );
        return;
      }

      res.writeHead(404).end("Not found");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}/v1`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("streams text-delta, usage, and finish through chat-completions preset", async () => {
    const ctx = createTestContext();
    const preset = createChatCompletionsPreset(ctx, {
      baseUrl,
      apiKey: "test-key",
    });

    const events: ProviderStreamEvent[] = [];
    for await (const event of preset.chat.streamTurn({
      purpose: "agent",
      model: { name: "demo-1", profile: undefined },
      knobs: {},
      system: ["Be brief."],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    const text = events
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    expect(text).toBe("Hello world!");

    const finish = events.find(
      (e): e is Extract<ProviderStreamEvent, { type: "finish" }> => e.type === "finish",
    );
    expect(finish).toBeDefined();
    expect(finish?.result.usage.inputTokens).toBe(12);
    expect(finish?.result.usage.outputTokens).toBe(4);
    expect(finish?.result.finishReason).toBe("stop");
  });

  it("saves generated image bytes through ctx.assets.save in openai-images preset", async () => {
    const ctx = createTestContext();
    const imageCap = createOpenAiImagesPreset(ctx, {
      baseUrl,
      apiKey: "test-key",
    });

    const result = await imageCap.generate({
      model: "img-1",
      prompt: "draw a square",
      signal: new AbortController().signal,
    });

    expect(result.images).toHaveLength(1);
    expect(result.images[0]?.revisedPrompt).toBe("a test image");
    const saved = await ctx.assets.read(result.images[0]!.asset);
    expect(Buffer.from(saved.bytes).toString("utf8")).toBe("fake-png-bytes");
  });
});

function createCapturingMockModel(
  onCall: (callOptions: Record<string, unknown>) => void,
  streamChunks?: Array<Record<string, unknown>>,
): LanguageModel {
  return {
    specificationVersion: "v3",
    provider: "mock.provider",
    modelId: "mock-model",
    supportedUrls: {},
    async doGenerate(callOptions: Record<string, unknown>) {
      onCall(callOptions);
      return {
        content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 2, text: 2, reasoning: 0 },
        },
        warnings: [],
      };
    },
    async doStream(callOptions: Record<string, unknown>) {
      onCall(callOptions);
      const chunks = streamChunks ?? [
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: "ok" },
        { type: "text-end", id: "t1" },
        {
          type: "finish",
          finishReason: { unified: "stop", raw: "stop" },
          usage: {
            inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 2, text: 2, reasoning: 0 },
          },
        },
      ];
      return {
        stream: new ReadableStream({
          start(controller) {
            for (const chunk of chunks) {
              controller.enqueue(chunk);
            }
            controller.close();
          },
        }),
      };
    },
  } as unknown as LanguageModel;
}

async function drainEvents(
  stream: AsyncIterable<ProviderStreamEvent>,
): Promise<ProviderStreamEvent[]> {
  const events: ProviderStreamEvent[] = [];
  for await (const event of stream) {
    events.push(event);
  }
  return events;
}

describe("preset options, reasoning replay, caching, and abort handling", () => {
  it("chat-completions omits camelCase promptCacheKey/serviceTier by default, gates code-completion effort, and shares options with jsonSchema", async () => {
    const ctx = createTestContext();
    const capturedBodies: Array<Record<string, unknown>> = [];
    const mockFetch: typeof globalThis.fetch = async (_input, init) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      const isStream = (capturedBodies.at(-1)?.stream as boolean | undefined) === true;
      if (isStream) {
        const sse = [
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: "demo-1", choices: [{ index: 0, delta: { content: "hi" }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: "demo-1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`,
          "data: [DONE]\n\n",
        ].join("");
        return new Response(sse, { headers: { "content-type": "text/event-stream" } });
      }
      return new Response(
        JSON.stringify({
          id: "c2",
          object: "chat.completion",
          model: "demo-1",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: JSON.stringify({ ok: true }) },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
        }),
        { headers: { "content-type": "application/json" } },
      );
    };

    const defaultPreset = createChatCompletionsPreset(ctx, {
      baseUrl: "http://127.0.0.1:9/v1",
      apiKey: "k",
      fetch: mockFetch,
      buildProviderOptions: (req) =>
        req.purpose === "code-completion"
          ? { "openai-compatible": { customFlag: true } }
          : undefined,
    });

    await drainEvents(
      defaultPreset.chat.streamTurn({
        purpose: "agent",
        model: { name: "demo-1", profile: undefined },
        knobs: { serviceTier: "priority" },
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        tools: [],
        promptCacheKey: "spirit:sess-1",
        signal: new AbortController().signal,
      }),
    );
    expect(capturedBodies[0]).not.toHaveProperty("promptCacheKey");
    expect(capturedBodies[0]).not.toHaveProperty("serviceTier");
    expect(capturedBodies[0]).not.toHaveProperty("prompt_cache_key");
    expect(capturedBodies[0]).not.toHaveProperty("service_tier");

    // code-completion on a model without "none" effort does NOT inject reasoning_effort: "none"
    // and jsonSchema uses json_schema response_format + shared buildProviderOptions
    await defaultPreset.jsonSchema.generate({
      purpose: "code-completion",
      model: {
        name: "demo-1",
        profile: {
          name: "demo-1",
          capabilities: ["languageModel"],
          source: "catalog",
          effort: { values: ["low", "high"] },
        },
      },
      messages: [{ role: "user", content: [{ type: "text", text: "complete" }] }],
      schemaName: "res",
      schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
      signal: new AbortController().signal,
    });
    expect(capturedBodies[1]?.reasoning_effort).toBeUndefined();
    expect(capturedBodies[1]?.customFlag).toBe(true);
    expect((capturedBodies[1]?.response_format as Record<string, unknown>)?.type).toBe(
      "json_schema",
    );

    // code-completion on a model that DOES declare "none" effort sets reasoning_effort: "none"
    await defaultPreset.jsonSchema.generate({
      purpose: "code-completion",
      model: {
        name: "demo-1",
        profile: {
          name: "demo-1",
          capabilities: ["languageModel"],
          source: "catalog",
          effort: { values: ["none", "low", "high"] },
        },
      },
      messages: [{ role: "user", content: [{ type: "text", text: "complete" }] }],
      schemaName: "res",
      schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
      signal: new AbortController().signal,
    });
    expect(capturedBodies[2]?.reasoning_effort).toBe("none");

    // Opting into includePromptCacheKey + includeServiceTier emits snake_case fields
    const optedInPreset = createChatCompletionsPreset(ctx, {
      baseUrl: "http://127.0.0.1:9/v1",
      apiKey: "k",
      fetch: mockFetch,
      includePromptCacheKey: true,
      includeServiceTier: true,
    });
    await drainEvents(
      optedInPreset.chat.streamTurn({
        purpose: "agent",
        model: { name: "demo-1", profile: undefined },
        knobs: { serviceTier: "flex" },
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        tools: [],
        promptCacheKey: "spirit:sess-2",
        signal: new AbortController().signal,
      }),
    );
    expect(capturedBodies[3]?.prompt_cache_key).toBe("spirit:sess-2");
    expect(capturedBodies[3]?.service_tier).toBe("flex");
  });

  it("responses preset supports skipDefaultOpenAiOptions, knobs.mode -> reasoningMode, forceReasoning, and shared jsonSchema options", async () => {
    const ctx = createTestContext();
    const capturedCalls: Array<Record<string, unknown>> = [];

    const skippedPreset = createResponsesPreset(ctx, {
      skipDefaultOpenAiOptions: true,
      createModel: () => createCapturingMockModel((opts) => capturedCalls.push(opts)),
      buildProviderOptions: (req) => ({
        custom: { mode: req.purpose, tier: req.knobs.serviceTier ?? "none" },
      }),
    });

    await drainEvents(
      skippedPreset.chat.streamTurn({
        purpose: "agent",
        model: { name: "vendor/model-x", profile: undefined },
        knobs: { effort: "high", serviceTier: "priority" },
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        tools: [],
        signal: new AbortController().signal,
      }),
    );
    expect((capturedCalls[0]?.providerOptions as Record<string, unknown>)?.openai).toBeUndefined();
    expect((capturedCalls[0]?.providerOptions as Record<string, unknown>)?.custom).toEqual({
      mode: "agent",
      tier: "priority",
    });

    await skippedPreset.jsonSchema.generate({
      purpose: "code-completion",
      model: { name: "vendor/model-x", profile: undefined },
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      schemaName: "res",
      schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
      signal: new AbortController().signal,
    });
    expect((capturedCalls[1]?.providerOptions as Record<string, unknown>)?.openai).toBeUndefined();
    expect((capturedCalls[1]?.providerOptions as Record<string, unknown>)?.custom).toEqual({
      mode: "code-completion",
      tier: "none",
    });

    // Standard responses preset forwards knobs.mode -> reasoningMode and auto-sets forceReasoning
    // for non-bare-OpenAI model IDs while leaving bare non-reasoning models untouched.
    const standardPreset = createResponsesPreset(ctx, {
      reasoningSummary: "auto",
      createModel: () => createCapturingMockModel((opts) => capturedCalls.push(opts)),
    });
    await drainEvents(
      standardPreset.chat.streamTurn({
        purpose: "agent",
        model: { name: "vendor/model-pro", profile: undefined },
        knobs: { effort: "high", mode: "pro" },
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        tools: [],
        signal: new AbortController().signal,
      }),
    );
    const openaiOpts = (
      capturedCalls[2]?.providerOptions as Record<string, Record<string, unknown>>
    )?.openai;
    expect(openaiOpts?.reasoningMode).toBe("pro");
    expect(openaiOpts?.reasoningEffort).toBe("high");
    expect(openaiOpts?.forceReasoning).toBe(true);

    // Non-reasoning model without reasoning knobs does NOT auto-set forceReasoning
    await drainEvents(
      standardPreset.chat.streamTurn({
        purpose: "agent",
        model: { name: "gpt-4o", profile: undefined },
        knobs: {},
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        tools: [],
        signal: new AbortController().signal,
      }),
    );
    const gpt4oOpts = (capturedCalls[3]?.providerOptions as Record<string, Record<string, unknown>>)
      ?.openai;
    expect(gpt4oOpts?.forceReasoning).toBeUndefined();
  });

  it("responses preset buildFetch wraps per-request fetch with access to request.knobs across chat and jsonSchema", async () => {
    const ctx = createTestContext();
    const capturedBodies: Array<Record<string, unknown>> = [];
    const receivedBaseFetches: Array<typeof globalThis.fetch> = [];

    const baseFetch: typeof globalThis.fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      capturedBodies.push(body);
      if (body.stream === true) {
        const sse = [
          `event: response.created\ndata: ${JSON.stringify({
            type: "response.created",
            response: { id: "resp_1", created_at: 1, model: "demo-1", service_tier: null },
          })}\n\n`,
          `event: response.output_text.delta\ndata: ${JSON.stringify({
            type: "response.output_text.delta",
            item_id: "msg_1",
            delta: "hi",
          })}\n\n`,
          `event: response.completed\ndata: ${JSON.stringify({
            type: "response.completed",
            response: {
              id: "resp_1",
              incomplete_details: null,
              usage: { input_tokens: 5, output_tokens: 2 },
            },
          })}\n\n`,
        ].join("");
        return new Response(sse, { headers: { "content-type": "text/event-stream" } });
      }
      return new Response(
        JSON.stringify({
          id: "resp_2",
          created_at: 1,
          model: "demo-1",
          output: [
            {
              type: "message",
              role: "assistant",
              id: "msg_2",
              content: [
                { type: "output_text", text: JSON.stringify({ ok: true }), annotations: [] },
              ],
            },
          ],
          usage: { input_tokens: 5, output_tokens: 2 },
        }),
        { headers: { "content-type": "application/json" } },
      );
    };

    const preset = createResponsesPreset(ctx, {
      baseUrl: "http://127.0.0.1:9/v1",
      apiKey: "k",
      fetch: baseFetch,
      buildProviderOptions: () => ({ openai: { serviceTier: undefined } }),
      buildFetch: (req, innerFetch) => {
        receivedBaseFetches.push(innerFetch);
        return async (input, init) => {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          if (req.knobs.serviceTier !== undefined) {
            parsed.service_tier = req.knobs.serviceTier;
          }
          return innerFetch(input, { ...init, body: JSON.stringify(parsed) });
        };
      },
    });

    await drainEvents(
      preset.chat.streamTurn({
        purpose: "agent",
        model: { name: "demo-1", profile: undefined },
        knobs: { serviceTier: "tier_alpha" },
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        tools: [],
        signal: new AbortController().signal,
      }),
    );

    const schemaResult = await preset.jsonSchema.generate({
      purpose: "code-completion",
      model: { name: "demo-1", profile: undefined },
      knobs: { serviceTier: "tier_beta" },
      messages: [{ role: "user", content: [{ type: "text", text: "emit json" }] }],
      schemaName: "res",
      schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
      signal: new AbortController().signal,
    });

    expect(schemaResult.value).toEqual({ ok: true });
    expect(receivedBaseFetches).toEqual([baseFetch, baseFetch]);
    expect(capturedBodies).toHaveLength(2);
    expect(capturedBodies[0]?.service_tier).toBe("tier_alpha");
    expect(capturedBodies[1]?.service_tier).toBe("tier_beta");

    // Also passes the wrapped fetch into custom createModel factories.
    const wrappedFetches: Array<typeof globalThis.fetch> = [];
    const customModelFetches: Array<typeof globalThis.fetch> = [];
    const customModelPreset = createResponsesPreset(ctx, {
      fetch: baseFetch,
      buildFetch: (req, innerFetch) => {
        const wrapped: typeof globalThis.fetch = (input, init) => {
          const headers = new Headers(init?.headers);
          headers.set("x-tier", req.knobs.serviceTier ?? "none");
          return innerFetch(input, { ...init, headers });
        };
        wrappedFetches.push(wrapped);
        return wrapped;
      },
      createModel: ({ fetch: modelFetch }) => {
        customModelFetches.push(modelFetch);
        return createCapturingMockModel(() => {});
      },
    });

    await drainEvents(
      customModelPreset.chat.streamTurn({
        purpose: "agent",
        model: { name: "demo-1", profile: undefined },
        knobs: { serviceTier: "tier_gamma" },
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        tools: [],
        signal: new AbortController().signal,
      }),
    );

    expect(wrappedFetches).toHaveLength(1);
    expect(customModelFetches).toEqual(wrappedFetches);
    expect(customModelFetches[0]).not.toBe(baseFetch);
  });

  it("messages preset captures/replays scoped Anthropic reasoning parts, maps fast -> speed, resolves thinking wire options, and skips cache on code-completion", async () => {
    const ctx = createTestContext("inst-1");
    const capturedCalls: Array<Record<string, unknown>> = [];

    const preset = createMessagesPreset(ctx, {
      createModel: () =>
        createCapturingMockModel(
          (opts) => capturedCalls.push(opts),
          [
            {
              type: "reasoning-start",
              id: "r1",
              providerMetadata: { anthropic: { signature: "sig-round-1" } },
            },
            { type: "reasoning-delta", id: "r1", delta: "step-1" },
            {
              type: "reasoning-end",
              id: "r1",
              providerMetadata: { anthropic: { signature: "sig-round-1" } },
            },
            {
              type: "reasoning-start",
              id: "r2",
              providerMetadata: { anthropic: { redactedData: "redacted-blob" } },
            },
            { type: "reasoning-end", id: "r2" },
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: "answer" },
            { type: "text-end", id: "t1" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: {
                inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 5, text: 3, reasoning: 2 },
              },
            },
          ],
        ),
    });

    // Round 1: adaptive model + fast serviceTier + tools (last tool cached)
    let round1Finish: Extract<ProviderStreamEvent, { type: "finish" }> | undefined;
    for await (const ev of preset.chat.streamTurn({
      purpose: "agent",
      model: { name: "claude-opus-5", profile: undefined },
      knobs: { thinking: true, serviceTier: "fast", effort: "high" },
      system: ["sys"],
      messages: [{ role: "user", content: [{ type: "text", text: "run tool" }] }],
      tools: [
        { name: "first_tool", description: "a", inputSchema: { type: "object", properties: {} } },
        { name: "last_tool", description: "b", inputSchema: { type: "object", properties: {} } },
      ],
      signal: new AbortController().signal,
    })) {
      if (ev.type === "finish") {
        round1Finish = ev;
      }
    }

    const round1Anthropic = (
      capturedCalls[0]?.providerOptions as Record<string, Record<string, unknown>>
    )?.anthropic;
    expect(round1Anthropic?.speed).toBe("fast");
    expect(round1Anthropic?.serviceTier).toBeUndefined();
    expect(round1Anthropic?.thinking).toEqual({ type: "adaptive", display: "summarized" });

    // Last tool definition carries anthropic cacheControl
    const round1Tools = capturedCalls[0]?.tools as Array<Record<string, unknown>>;
    expect(round1Tools).toHaveLength(2);
    expect(
      (round1Tools[0]?.providerOptions as Record<string, unknown> | undefined)?.anthropic,
    ).toBeUndefined();
    expect(
      (round1Tools[1]?.providerOptions as Record<string, Record<string, unknown>> | undefined)
        ?.anthropic?.cacheControl,
    ).toEqual({ type: "ephemeral" });

    // Structured reasoning parts captured into producer-scoped providerState
    expect(round1Finish?.result.providerState?.producer).toEqual({
      instanceId: "inst-1",
      model: "claude-opus-5",
    });
    expect(round1Finish?.result.providerState?.data?.reasoningParts).toEqual([
      {
        type: "reasoning",
        text: "step-1",
        providerOptions: { anthropic: { signature: "sig-round-1" } },
      },
      {
        type: "reasoning",
        text: "",
        providerOptions: { anthropic: { redactedData: "redacted-blob" } },
      },
    ]);

    // Round 2 (same instance & model): replays signed + redacted reasoning blocks verbatim
    await drainEvents(
      preset.chat.streamTurn({
        purpose: "agent",
        model: { name: "claude-opus-5", profile: undefined },
        knobs: { thinking: true },
        system: ["sys"],
        messages: [
          { role: "user", content: [{ type: "text", text: "run tool" }] },
          round1Finish!.result.assistant,
          { role: "user", content: [{ type: "text", text: "next" }] },
        ],
        tools: [],
        signal: new AbortController().signal,
      }),
    );
    const round2Prompt = capturedCalls[1]?.prompt as Array<Record<string, unknown>>;
    const replayedAssistant = round2Prompt.find((m) => m.role === "assistant");
    expect(replayedAssistant?.content).toEqual([
      {
        type: "reasoning",
        text: "step-1",
        providerOptions: { anthropic: { signature: "sig-round-1" } },
      },
      {
        type: "reasoning",
        text: "",
        providerOptions: { anthropic: { redactedData: "redacted-blob" } },
      },
      { type: "text", text: "answer" },
    ]);

    // Round 2 on a DIFFERENT model does NOT replay foreign reasoning parts
    await drainEvents(
      preset.chat.streamTurn({
        purpose: "agent",
        model: { name: "claude-sonnet-5", profile: undefined },
        knobs: { thinking: true },
        system: ["sys"],
        messages: [
          { role: "user", content: [{ type: "text", text: "run tool" }] },
          round1Finish!.result.assistant,
          { role: "user", content: [{ type: "text", text: "next" }] },
        ],
        tools: [],
        signal: new AbortController().signal,
      }),
    );
    const otherModelPrompt = capturedCalls[2]?.prompt as Array<Record<string, unknown>>;
    const otherAssistant = otherModelPrompt.find((m) => m.role === "assistant");
    expect(otherAssistant?.content).toEqual([{ type: "text", text: "answer" }]);

    // code-completion skips prompt cache markers and uses shared providerOptions in jsonSchema
    await drainEvents(
      preset.chat.streamTurn({
        purpose: "code-completion",
        model: { name: "claude-sonnet-5.5", profile: undefined },
        knobs: {},
        system: ["sys"],
        messages: [{ role: "user", content: [{ type: "text", text: "complete" }] }],
        tools: [],
        signal: new AbortController().signal,
      }),
    );
    const ccPrompt = capturedCalls[3]?.prompt as Array<Record<string, unknown>>;
    expect(ccPrompt.some((m) => Boolean(m.providerOptions))).toBe(false);
    expect(
      (capturedCalls[3]?.providerOptions as Record<string, Record<string, unknown>>)?.anthropic
        ?.thinking,
    ).toEqual({ type: "between_tools" });

    // Budgeted thinking clamps budgetTokens < maxOutputTokens
    expect(
      resolveMessagesThinkingOption({
        purpose: "agent",
        model: { name: "claude-sonnet-4-5", profile: undefined },
        knobs: { thinking: true },
        system: [],
        messages: [],
        tools: [],
        maxOutputTokens: 4096,
        signal: new AbortController().signal,
      }),
    ).toEqual({ type: "enabled", budgetTokens: 4095 });

    // jsonSchema inherits providerOptions (code-completion thinking suppression)
    await preset.jsonSchema.generate({
      purpose: "code-completion",
      model: { name: "claude-sonnet-5.5", profile: undefined },
      messages: [{ role: "user", content: [{ type: "text", text: "complete" }] }],
      schemaName: "res",
      schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
      signal: new AbortController().signal,
    });
    expect(
      (capturedCalls[4]?.providerOptions as Record<string, Record<string, unknown>>)?.anthropic
        ?.thinking,
    ).toEqual({ type: "between_tools" });
  });

  it("applyAnthropicPromptCacheMarkers marks only the last leading system message and recent user/tool turn tails while skipping assistant", () => {
    const messages = [
      { role: "system", content: "base system" },
      { role: "system", content: "project instructions" },
      { role: "user", content: [{ type: "text", text: "u1" }] },
      { role: "assistant", content: [{ type: "text", text: "a1" }] },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "1",
            toolName: "t",
            output: { type: "text", value: "r1" },
          },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "a2" }] },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "2",
            toolName: "t",
            output: { type: "text", value: "r2" },
          },
        ],
      },
      { role: "user", content: [{ type: "text", text: "u2" }] },
    ];
    const marked = applyAnthropicPromptCacheMarkers(messages);
    const markedIndices = marked
      .map((m, idx) => ((m as { providerOptions?: unknown }).providerOptions ? idx : -1))
      .filter((idx) => idx >= 0);

    // Index 1 (last leading system), index 4 (prev tool turn tail), index 7 (latest merged tool+user turn tail)
    expect(markedIndices).toEqual([1, 4, 7]);
    // Assistant messages (3, 5) are never marked
    expect((marked[3] as { providerOptions?: unknown }).providerOptions).toBeUndefined();
    expect((marked[5] as { providerOptions?: unknown }).providerOptions).toBeUndefined();
  });

  it("streamAiSdkTurn emits error(aborted) instead of finish when stream is cancelled mid-turn", async () => {
    const ctx = createTestContext();
    const controller = new AbortController();
    const abortingModel = {
      specificationVersion: "v3",
      provider: "mock.provider",
      modelId: "mock-model",
      supportedUrls: {},
      async doStream() {
        return {
          stream: new ReadableStream({
            start(streamController) {
              streamController.enqueue({ type: "text-start", id: "t1" });
              streamController.enqueue({ type: "text-delta", id: "t1", delta: "partial" });
              queueMicrotask(() => {
                controller.abort("cancelled by user");
              });
            },
          }),
        };
      },
    } as unknown as LanguageModel;

    const events: ProviderStreamEvent[] = [];
    for await (const ev of streamAiSdkTurn({
      ctx,
      request: {
        purpose: "agent",
        model: { name: "demo-1", profile: undefined },
        knobs: {},
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        tools: [],
        signal: controller.signal,
      },
      model: abortingModel,
    })) {
      events.push(ev);
    }

    expect(events.some((e) => e.type === "finish")).toBe(false);
    const errEvent = events.find(
      (e): e is Extract<ProviderStreamEvent, { type: "error" }> => e.type === "error",
    );
    expect(errEvent?.error.kind).toBe("aborted");
    expect(errEvent?.error.retryable).toBe(false);

    // Also handles post-loop signal.aborted when stream closes without an abort part
    const preAborted = new AbortController();
    const silentModel = createCapturingMockModel(() => {
      preAborted.abort("stopped");
    }, [
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: "partial" },
    ]);
    const postEvents: ProviderStreamEvent[] = [];
    for await (const ev of streamAiSdkTurn({
      ctx,
      request: {
        purpose: "agent",
        model: { name: "demo-1", profile: undefined },
        knobs: {},
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        tools: [],
        signal: preAborted.signal,
      },
      model: silentModel,
    })) {
      postEvents.push(ev);
    }
    expect(postEvents.some((e) => e.type === "finish")).toBe(false);
    const postErr = postEvents.find(
      (e): e is Extract<ProviderStreamEvent, { type: "error" }> => e.type === "error",
    );
    expect(postErr?.error.kind).toBe("aborted");
    expect(postErr?.error.retryable).toBe(false);
  });

  it("replays provider-tool records on stateless Responses, Messages, and Chat Completions without duplicating stateful previous_response_id turns", async () => {
    const providerToolAssistant = {
      role: "assistant" as const,
      content: [
        {
          type: "provider-tool" as const,
          id: "ws_1",
          name: "web_search",
          label: "Web Search",
          status: "done" as const,
          output: {
            action: {
              type: "search",
              query: "local docs protocol",
            },
            sources: [
              { type: "url", url: "https://docs.example.test/1" },
              { type: "url", url: "https://docs.example.test/2" },
            ],
          },
        },
        { type: "text" as const, text: "Found the answer." },
      ],
      providerState: {
        producer: { instanceId: "fake-inst", model: "demo-1" },
        data: { responseId: "resp_1" },
      },
    };

    // 1. Stateless Responses (`storedState: false`): replays `<provider_tool_history>` with assistant text.
    const statelessCalls: Array<Record<string, unknown>> = [];
    const statelessPreset = createResponsesPreset(createTestContext(), {
      storedState: false,
      createModel: () =>
        createCapturingMockModel(
          (opts) => statelessCalls.push(opts),
          [
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: "Yes, I searched." },
          ],
        ),
    });
    await drainEvents(
      statelessPreset.chat.streamTurn({
        purpose: "agent",
        model: { name: "demo-1", profile: undefined },
        knobs: {},
        system: ["sys"],
        messages: [
          { role: "user", content: [{ type: "text", text: "q1" }] },
          providerToolAssistant,
          { role: "user", content: [{ type: "text", text: "did you search?" }] },
        ],
        tools: [],
        signal: new AbortController().signal,
      }),
    );
    const statelessPrompt = statelessCalls[0]?.prompt as Array<Record<string, unknown>>;
    const statelessAssistant = statelessPrompt.find((m) => m.role === "assistant");
    expect(statelessAssistant?.content).toEqual([
      {
        type: "text",
        text: '<provider_tool_history>\n- web_search [done]: search "local docs protocol" (2 sources)\n</provider_tool_history>\n\nFound the answer.',
      },
    ]);

    // 2. Stateful Responses (`storedState: true`, same instance & model): slices after anchor so
    // the previous assistant turn is not re-sent; switching models falls back to full replay.
    const statefulCalls: Array<Record<string, unknown>> = [];
    const statefulPreset = createResponsesPreset(createTestContext(), {
      storedState: true,
      createModel: () =>
        createCapturingMockModel(
          (opts) => statefulCalls.push(opts),
          [
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: "ok" },
          ],
        ),
    });
    await drainEvents(
      statefulPreset.chat.streamTurn({
        purpose: "agent",
        model: { name: "demo-1", profile: undefined },
        knobs: {},
        system: ["sys"],
        messages: [
          { role: "user", content: [{ type: "text", text: "q1" }] },
          providerToolAssistant,
          { role: "user", content: [{ type: "text", text: "follow-up" }] },
        ],
        tools: [],
        signal: new AbortController().signal,
      }),
    );
    const statefulPrompt = statefulCalls[0]?.prompt as Array<Record<string, unknown>>;
    expect(statefulPrompt.some((m) => m.role === "assistant")).toBe(false);

    await drainEvents(
      statefulPreset.chat.streamTurn({
        purpose: "agent",
        model: { name: "demo-2", profile: undefined },
        knobs: {},
        system: ["sys"],
        messages: [
          { role: "user", content: [{ type: "text", text: "q1" }] },
          providerToolAssistant,
          { role: "user", content: [{ type: "text", text: "follow-up on different model" }] },
        ],
        tools: [],
        signal: new AbortController().signal,
      }),
    );
    const fallbackPrompt = statefulCalls[1]?.prompt as Array<Record<string, unknown>>;
    const fallbackAssistant = fallbackPrompt.find((m) => m.role === "assistant");
    expect(fallbackAssistant?.content).toEqual([
      {
        type: "text",
        text: '<provider_tool_history>\n- web_search [done]: search "local docs protocol" (2 sources)\n</provider_tool_history>\n\nFound the answer.',
      },
    ]);

    // 3. Tool-call-only assistant message (no text part) still inserts provider-tool history before tool-call.
    const toolOnlyCalls: Array<Record<string, unknown>> = [];
    const chatPreset = createChatCompletionsPreset(createTestContext(), {
      baseUrl: "http://127.0.0.1:0/v1",
      createModel: () =>
        createCapturingMockModel(
          (opts) => toolOnlyCalls.push(opts),
          [
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: "done" },
          ],
        ),
    });
    await drainEvents(
      chatPreset.chat.streamTurn({
        purpose: "agent",
        model: { name: "demo-1", profile: undefined },
        knobs: {},
        system: ["sys"],
        messages: [
          { role: "user", content: [{ type: "text", text: "q1" }] },
          {
            role: "assistant",
            content: [
              {
                type: "provider-tool",
                id: "ws_2",
                name: "web_search",
                status: "done",
                input: { query: "spec" },
              },
            ],
            toolCalls: [{ id: "tc_1", name: "read_file", arguments: { path: "a.ts" } }],
          },
          {
            role: "tool",
            content: [
              { type: "tool-result", toolCallId: "tc_1", toolName: "read_file", output: "ok" },
            ],
          },
        ],
        tools: [],
        signal: new AbortController().signal,
      }),
    );
    const chatPrompt = toolOnlyCalls[0]?.prompt as Array<Record<string, unknown>>;
    const chatAssistant = chatPrompt.find((m) => m.role === "assistant");
    expect(chatAssistant?.content).toEqual([
      {
        type: "text",
        text: '<provider_tool_history>\n- web_search [done]: input: {"query":"spec"}\n</provider_tool_history>',
      },
      {
        type: "tool-call",
        toolCallId: "tc_1",
        toolName: "read_file",
        input: { path: "a.ts" },
      },
    ]);

    // 4. Anthropic Messages preset also replays provider-tool records in assistant history.
    const messagesCalls: Array<Record<string, unknown>> = [];
    const messagesPreset = createMessagesPreset(createTestContext(), {
      createModel: () =>
        createCapturingMockModel(
          (opts) => messagesCalls.push(opts),
          [
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: "noted" },
          ],
        ),
    });
    await drainEvents(
      messagesPreset.chat.streamTurn({
        purpose: "agent",
        model: { name: "claude-sonnet-5", profile: undefined },
        knobs: {},
        system: ["sys"],
        messages: [
          { role: "user", content: [{ type: "text", text: "q1" }] },
          providerToolAssistant,
          { role: "user", content: [{ type: "text", text: "follow-up" }] },
        ],
        tools: [],
        signal: new AbortController().signal,
      }),
    );
    const messagesPrompt = messagesCalls[0]?.prompt as Array<Record<string, unknown>>;
    const messagesAssistant = messagesPrompt.find((m) => m.role === "assistant");
    expect(messagesAssistant?.content).toEqual([
      {
        type: "text",
        text: '<provider_tool_history>\n- web_search [done]: search "local docs protocol" (2 sources)\n</provider_tool_history>\n\nFound the answer.',
      },
    ]);
  });
});
