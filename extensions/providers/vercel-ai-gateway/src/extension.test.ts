import assert from "node:assert/strict";
import { text as readBody } from "node:stream/consumers";
import { describe, it } from "vitest";

import type { ProviderStreamEvent } from "@spiritagent/provider";

import { providerFixture, type SavedAsset } from "../../../../packages/provider/test/fixture.js";
import {
  activate,
  buildVercelGatewayProviderOptions,
  VERCEL_AI_GATEWAY_PROVIDER_ID,
} from "./extension.js";

describe("vercel-ai-gateway provider extension", () => {
  const { startServer, createTestContext } = providerFixture(
    "vercel-ai-gateway",
    "/v1",
    "vck_test",
  );

  it("streams v3 chat with Perplexity Search, generates image & video, and lists models", async () => {
    const chatBodies: Array<Record<string, unknown>> = [];
    const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
    const mp4Base64 = Buffer.from([0x00, 0x00, 0x00, 0x18]).toString("base64");

    const { baseUrl } = await startServer(async (req, res) => {
      const rawBody = await readBody(req);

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
              { id: "voice", type: "speech" },
              { id: "tune", type: "music" },
              { id: "transcript", type: "transcription" },
              { id: "safety", type: "moderation" },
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

    const savedAssets: SavedAsset[] = [];
    const instance = await activate().providers[VERCEL_AI_GATEWAY_PROVIDER_ID].createInstance(
      createTestContext(
        { baseUrl, perplexitySearchEnabled: true },
        { apiKey: "vck_live" },
        { savedAssets },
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

    const predicted = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "composer-prediction",
      model: { name: gpt!.name, profile: undefined },
      knobs: { effort: "high" },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Suggest a follow-up." }] }],
      tools: [
        {
          name: "inspect",
          description: "Inspect local files.",
          inputSchema: { type: "object", properties: {} },
        },
      ],
      signal: new AbortController().signal,
    }))
      predicted.push(event);
    assert.ok(predicted.some((event) => event.type === "finish"));
    // A Gateway-executed search could run before the client sees any tool event.
    assert.deepEqual(chatBodies[1]?.toolChoice, { type: "none" });
    const predictionTools = chatBodies[1]?.tools as Array<{ name: string }>;
    assert.deepEqual(
      predictionTools.map((tool) => tool.name),
      ["web_search", "inspect"],
    );

    const img = await instance.modelCapabilities!.imageGeneration!.invoke({
      model: "google/imagen-4",
      prompt: "logo",
      signal: new AbortController().signal,
      options: {},
      references: [],
    });
    assert.equal(img.length, 1);

    const vid = await instance.modelCapabilities!.videoGeneration!.invoke({
      model: "google/veo-3.1-generate-001",
      prompt: "waves",
      signal: new AbortController().signal,
      options: { duration: 5 },
      references: [],
    });
    assert.equal(vid.length, 1);
    assert.equal(savedAssets.length, 2);
  });

  it("skips default openai providerOptions on non-OpenAI routes and uses adaptive thinking for Claude", async () => {
    const gatewayBodies: Array<Record<string, unknown>> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      const rawBody = await readBody(req);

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

    const turn2Events: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn(request)) {
      turn2Events.push(ev);
    }
    const doneNameFor = (id: string) =>
      turn2Events.find(
        (ev): ev is Extract<ProviderStreamEvent, { type: "provider-tool" }> =>
          ev.type === "provider-tool" && ev.id === id && ev.phase === "done",
      )?.name;
    assert.equal(doneNameFor("tc_other"), "gateway.other_tool");
    assert.equal(doneNameFor("tc_pplx"), "web_search");
    assert.equal(doneNameFor("tc_pplx_alias"), "perplexity_search");
    assert.equal(doneNameFor("tc_pplx_gateway"), "gateway.perplexity_search");
  });

  it("maps unversioned google/gemini-helium efforts to thinkingLevel", () => {
    const buildFor = (effort: "minimal" | "xhigh") =>
      buildVercelGatewayProviderOptions({
        purpose: "agent",
        model: { name: "google/gemini-helium", profile: undefined },
        knobs: { effort },
        system: [],
        messages: [],
        tools: [],
        signal: new AbortController().signal,
      });

    assert.deepEqual(buildFor("minimal"), {
      google: { thinkingConfig: { thinkingLevel: "minimal" } },
    });
    assert.deepEqual(buildFor("xhigh"), {
      google: { thinkingConfig: { thinkingLevel: "xhigh", includeThoughts: true } },
    });
  });
});
