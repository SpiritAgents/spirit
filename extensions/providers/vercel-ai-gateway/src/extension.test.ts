import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type {
  ProviderAssetRef,
  ProviderInstanceContext,
  ProviderStreamEvent,
} from "@spiritagent/provider";

import { activate, VERCEL_AI_GATEWAY_PROVIDER_ID } from "./extension.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "vck_test" },
  savedAssets: Array<{ bytes: Uint8Array; mimeType: string; ref: ProviderAssetRef }> = [],
): ProviderInstanceContext {
  return {
    instanceId: "vercel-ai-gateway",
    config,
    credentials: {
      async get(slot) {
        return secrets[slot];
      },
      async update(slot, updater) {
        const next = await updater(secrets[slot]);
        if (next === undefined) {
          delete secrets[slot];
        } else {
          secrets[slot] = next;
        }
        return next;
      },
    },
    fetch: globalThis.fetch,
    assets: {
      async read() {
        throw new Error("Unexpected asset read");
      },
      async save(data, mimeType) {
        const ref: ProviderAssetRef = {
          id: `asset-${savedAssets.length + 1}`,
          mimeType,
          byteLength: data.byteLength,
        };
        savedAssets.push({ bytes: data, mimeType, ref });
        return ref;
      },
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    signal: new AbortController().signal,
  };
}

describe("vercel-ai-gateway provider extension", () => {
  const servers: Array<ReturnType<typeof createServer>> = [];

  afterEach(() => {
    for (const server of servers.splice(0)) {
      server.close();
      server.closeIdleConnections();
    }
  });

  async function startServer(handler: RequestListener): Promise<{ baseUrl: string }> {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return { baseUrl: `http://127.0.0.1:${port}/v1` };
  }

  it("streams v3 chat with Perplexity Search, generates image & video, and lists models", async () => {
    const chatBodies: Array<Record<string, unknown>> = [];
    const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
    const mp4Base64 = Buffer.from([0x00, 0x00, 0x00, 0x18]).toString("base64");

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rawBody = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                id: "openai/gpt-5.4",
                name: "GPT-5.4",
                description: "Flagship multimodal reasoning model.",
                type: "language",
                owned_by: "OpenAI",
                context_window: 400000,
                tags: ["vision"],
                pricing: {
                  input: "0.0000025",
                  output: "0.000015",
                  input_cache_read: "0.00000025",
                },
              },
              { id: "google/imagen-4", type: "image", owned_by: "Google" },
              {
                id: "google/veo-3.1-generate-001",
                type: "video",
                owned_by: "Google",
                pricing: {
                  video_duration_pricing: [
                    { resolution: "1080p", cost_per_second: "0.4", audio: true },
                  ],
                },
              },
              { id: "openai/text-embedding-3-large", type: "embedding", owned_by: "OpenAI" },
            ],
          }),
        );
        return;
      }

      if (req.url === "/v3/ai/language-model" && req.method === "POST") {
        chatBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events = [
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", delta: "Gateway OK." },
          { type: "text-end", id: "t1" },
          {
            type: "finish",
            finishReason: { unified: "stop", raw: "stop" },
            usage: {
              inputTokens: { total: 10 },
              outputTokens: { total: 3 },
            },
          },
        ];
        for (const ev of events) {
          res.write(`data: ${JSON.stringify(ev)}\n\n`);
        }
        res.end();
        return;
      }

      if (req.url === "/v3/ai/image-model" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            images: [pngBase64],
            warnings: [],
            response: { timestamp: new Date().toISOString(), modelId: "google/imagen-4" },
          }),
        );
        return;
      }

      if (req.url === "/v3/ai/video-model" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            type: "result",
            videos: [{ type: "base64", data: mp4Base64, mediaType: "video/mp4" }],
            warnings: [],
          })}\n\n`,
        );
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const savedAssets: Array<{ bytes: Uint8Array; mimeType: string; ref: ProviderAssetRef }> = [];
    const instance = await activate().providers[VERCEL_AI_GATEWAY_PROVIDER_ID].createInstance(
      createTestContext(
        { baseUrl, perplexitySearchEnabled: true },
        { apiKey: "vck_live" },
        savedAssets,
      ),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 3);
    const gpt = models.find((m) => m.name === "openai/gpt-5.4");
    assert.ok(gpt?.capabilities.includes("image"));
    assert.equal(gpt?.description, "Flagship multimodal reasoning model.");
    assert.deepEqual(gpt?.pricing, {
      inputPerTokenUsd: "0.0000025",
      outputPerTokenUsd: "0.000015",
      cachedInputPerTokenUsd: "0.00000025",
    });
    assert.deepEqual(models.find((m) => m.name === "google/imagen-4")?.capabilities, [
      "imageGeneration",
    ]);
    const veo = models.find((m) => m.name === "google/veo-3.1-generate-001");
    assert.deepEqual(veo?.capabilities, ["videoGeneration"]);
    assert.deepEqual(veo?.pricing, {
      videoDurationPricing: [{ resolution: "1080p", costPerSecondUsd: "0.4", audio: true }],
    });

    const streamEvents: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "openai/gpt-5.4", profile: undefined },
      knobs: { effort: "high" },
      system: ["Be brief."],
      messages: [{ role: "user", content: [{ type: "text", text: "Search news" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      streamEvents.push(ev);
    }

    const toolsSent = chatBodies[0]?.tools as Array<{ id?: string; name?: string }> | undefined;
    assert.ok(toolsSent?.some((t) => t.id === "gateway.perplexity_search"));
    const text = streamEvents
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "Gateway OK.");

    const img = await instance.imageGeneration!.generate({
      model: "google/imagen-4",
      prompt: "logo",
      signal: new AbortController().signal,
    });
    assert.equal(img.images.length, 1);

    const vid = await instance.videoGeneration!.generate({
      model: "google/veo-3.1-generate-001",
      prompt: "waves",
      durationSeconds: 5,
      signal: new AbortController().signal,
    });
    assert.equal(vid.videos.length, 1);
    assert.equal(savedAssets.length, 2);
  });

  it("skips default openai providerOptions on non-OpenAI routes and uses adaptive thinking for Claude", async () => {
    const gatewayBodies: Array<Record<string, unknown>> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rawBody = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/v3/ai/language-model" && req.method === "POST") {
        const parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
        gatewayBodies.push(parsedBody);
        const responseFormat = parsedBody.responseFormat as { type?: string } | undefined;
        const isJsonSchema = responseFormat?.type === "json";
        if (!isJsonSchema) {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write(`data: ${JSON.stringify({ type: "text-start", id: "t1" })}\n\n`);
          res.write(`data: ${JSON.stringify({ type: "text-delta", id: "t1", delta: "ok" })}\n\n`);
          res.write(`data: ${JSON.stringify({ type: "text-end", id: "t1" })}\n\n`);
          res.write(
            `data: ${JSON.stringify({
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: { inputTokens: { total: 4 }, outputTokens: { total: 1 } },
            })}\n\n`,
          );
          res.end();
        } else {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              content: [{ type: "text", text: '{"ok":true}' }],
              finishReason: { unified: "stop", raw: "stop" },
              usage: { inputTokens: { total: 4 }, outputTokens: { total: 2 } },
              warnings: [],
            }),
          );
        }
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[VERCEL_AI_GATEWAY_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl, perplexitySearchEnabled: false }),
    );

    // 1. Adaptive Claude route: no openai leak, adaptive thinking, gateway.serviceTier only.
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "anthropic/claude-opus-4.7", profile: undefined },
      knobs: { thinking: true, effort: "high", serviceTier: "priority" },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Think" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      assert.notEqual(event.type, "error");
    }
    const claudeOpts = gatewayBodies[0]?.providerOptions as Record<string, Record<string, unknown>>;
    assert.equal(claudeOpts?.openai, undefined);
    assert.equal(claudeOpts?.anthropic?.toolStreaming, true);
    assert.equal(claudeOpts?.anthropic?.effort, "high");
    assert.equal(
      (claudeOpts?.anthropic?.thinking as Record<string, unknown> | undefined)?.type,
      "adaptive",
    );
    assert.deepEqual(claudeOpts?.gateway, { serviceTier: "priority" });

    // 2. jsonSchema.generate on Anthropic route: no openai leak.
    await instance.jsonSchema!.generate({
      purpose: "utility",
      model: { name: "anthropic/claude-sonnet-4.5", profile: undefined },
      messages: [{ role: "user", content: [{ type: "text", text: "Title" }] }],
      schemaName: "title",
      schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
      signal: new AbortController().signal,
    });
    const schemaOpts = gatewayBodies[1]?.providerOptions as Record<string, Record<string, unknown>>;
    assert.equal(schemaOpts?.openai, undefined);

    // 3. OpenAI route with serviceTier="default" must not leak openai.serviceTier.
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "openai/gpt-5.4", profile: undefined },
      knobs: { serviceTier: "default", effort: "medium" },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      assert.notEqual(event.type, "error");
    }
    const openaiDefaultOpts = gatewayBodies[2]?.providerOptions as Record<
      string,
      Record<string, unknown>
    >;
    assert.equal(openaiDefaultOpts?.openai?.serviceTier, undefined);
    assert.equal(openaiDefaultOpts?.gateway, undefined);

    // 4. OpenAI route with serviceTier="flex" sends gateway.serviceTier without duplicating openai.serviceTier.
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "openai/gpt-5.4", profile: undefined },
      knobs: { serviceTier: "flex" },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      assert.notEqual(event.type, "error");
    }
    const openaiFlexOpts = gatewayBodies[3]?.providerOptions as Record<
      string,
      Record<string, unknown>
    >;
    assert.equal(openaiFlexOpts?.openai?.serviceTier, undefined);
    assert.deepEqual(openaiFlexOpts?.gateway, { serviceTier: "flex" });
  });

  it("does not label unavailable host tool calls or unrelated provider tools as Perplexity Search", async () => {
    let turnIndex = 0;
    const { baseUrl } = await startServer(async (req, res) => {
      for await (const chunk of req) {
        void chunk;
      }
      if (req.url === "/v3/ai/language-model" && req.method === "POST") {
        turnIndex += 1;
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events =
          turnIndex === 1
            ? [
                { type: "tool-input-start", id: "tc_grep", toolName: "grep" },
                { type: "tool-input-delta", id: "tc_grep", delta: '{"pattern":"abc"}' },
                { type: "tool-input-end", id: "tc_grep" },
                {
                  type: "tool-call",
                  toolCallId: "tc_grep",
                  toolName: "grep",
                  input: '{"pattern":"abc"}',
                },
                {
                  type: "finish",
                  finishReason: { unified: "tool-calls", raw: "tool_use" },
                  usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } },
                },
              ]
            : [
                {
                  type: "tool-call",
                  toolCallId: "tc_other",
                  toolName: "gateway.other_tool",
                  input: '{"q":"test"}',
                  providerExecuted: true,
                  dynamic: true,
                },
                {
                  type: "tool-result",
                  toolCallId: "tc_other",
                  toolName: "gateway.other_tool",
                  result: { ok: true },
                  dynamic: true,
                },
                {
                  type: "tool-call",
                  toolCallId: "tc_pplx",
                  toolName: "web_search",
                  input: '{"query":"news"}',
                  providerExecuted: true,
                },
                {
                  type: "tool-result",
                  toolCallId: "tc_pplx",
                  toolName: "web_search",
                  result: { results: [] },
                },
                {
                  type: "tool-call",
                  toolCallId: "tc_pplx_alias",
                  toolName: "perplexity_search",
                  input: '{"query":"alias"}',
                  providerExecuted: true,
                  dynamic: true,
                },
                {
                  type: "tool-result",
                  toolCallId: "tc_pplx_alias",
                  toolName: "perplexity_search",
                  result: { results: [] },
                  dynamic: true,
                },
                {
                  type: "tool-call",
                  toolCallId: "tc_pplx_gateway",
                  toolName: "gateway.perplexity_search",
                  input: '{"query":"gateway"}',
                  providerExecuted: true,
                  dynamic: true,
                },
                {
                  type: "tool-result",
                  toolCallId: "tc_pplx_gateway",
                  toolName: "gateway.perplexity_search",
                  result: { results: [] },
                  dynamic: true,
                },
                {
                  type: "finish",
                  finishReason: { unified: "stop", raw: "end_turn" },
                  usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } },
                },
              ];
        for (const ev of events) {
          res.write(`data: ${JSON.stringify(ev)}\n\n`);
        }
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[VERCEL_AI_GATEWAY_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl, perplexitySearchEnabled: true }),
    );

    const request = {
      purpose: "agent" as const,
      model: { name: "anthropic/claude-opus-4.7", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "find" }] }],
      tools: [
        {
          name: "execute",
          description: "Run code",
          inputSchema: { type: "object", properties: { code: { type: "string" } } },
        },
      ],
      signal: new AbortController().signal,
    };

    // Turn 1: unavailable `grep` tool call must not fabricate a Perplexity Search provider-tool event.
    const turn1Events: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn(request)) {
      turn1Events.push(ev);
    }
    assert.deepEqual(
      turn1Events.filter((ev) => ev.type === "provider-tool"),
      [],
    );
    const turn1Finish = turn1Events.find(
      (ev): ev is Extract<ProviderStreamEvent, { type: "finish" }> => ev.type === "finish",
    );
    assert.equal(
      turn1Finish?.result.assistant.content.some((part) => part.type === "provider-tool"),
      false,
    );
    assert.deepEqual(turn1Finish?.result.assistant.toolCalls, [
      {
        id: "tc_grep",
        name: "grep",
        arguments: { pattern: "abc" },
        rawArguments: '{"pattern":"abc"}',
      },
    ]);

    // Turn 2: real provider-executed tools get "Perplexity Search" only for Perplexity Search names.
    const turn2Events: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn(request)) {
      turn2Events.push(ev);
    }
    const doneLabelFor = (id: string) =>
      turn2Events.find(
        (ev): ev is Extract<ProviderStreamEvent, { type: "provider-tool" }> =>
          ev.type === "provider-tool" && ev.id === id && ev.phase === "done",
      )?.label;
    assert.equal(doneLabelFor("tc_other"), "gateway.other_tool");
    assert.equal(doneLabelFor("tc_pplx"), "Perplexity Search");
    assert.equal(doneLabelFor("tc_pplx_alias"), "Perplexity Search");
    assert.equal(doneLabelFor("tc_pplx_gateway"), "Perplexity Search");
  });
});
