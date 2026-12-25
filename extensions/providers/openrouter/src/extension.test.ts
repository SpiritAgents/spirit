import assert from "node:assert/strict";
import { text as readBody } from "node:stream/consumers";
import { describe, it } from "vitest";

import { ProviderContractError, type ProviderStreamEvent } from "@spiritagent/provider";

import { providerFixture, type SavedAsset } from "../../../../packages/provider/test/fixture.js";
import {
  activate,
  createOpenRouterInstance,
  OPENROUTER_PROVIDER_ID,
  parseOpenRouterCatalogPayload,
} from "./extension.js";
import { createOpenRouterAnthropicReasoningFetch } from "./reasoning.js";

describe("openrouter provider extension", () => {
  const { startServer, createTestContext } = providerFixture("openrouter", "/api/v1", "sk-or-test");

  it("keeps input modalities distinct from chat and generation outputs", () => {
    const profiles = parseOpenRouterCatalogPayload({
      data: [
        {
          id: "mixed",
          architecture: {
            input_modalities: ["text", "image"],
            output_modalities: ["text", "image"],
          },
          top_provider: { max_completion_tokens: 2000 },
        },
        {
          id: "motion",
          input_modalities: ["text"],
          output_modalities: ["video"],
          reasoning: { supported_efforts: ["low"] },
        },
        { id: "visual", input_modalities: ["text", "video"], output_modalities: ["text"] },
        { id: "transcriber", input_modalities: ["audio"], output_modalities: ["text"] },
        { id: "voice", output_modalities: ["audio"] },
        { id: "vector", output_modalities: ["embeddings"] },
      ],
    });
    assert.deepEqual(profiles, [
      {
        name: "mixed",
        capabilities: ["languageModel", "imageGeneration", "image"],
        outputLimit: 2000,
      },
      { name: "motion", capabilities: ["videoGeneration"] },
      { name: "visual", capabilities: ["languageModel", "video"] },
    ]);
  });

  it("routes pure and mixed image generation independently of the chat protocol and saves the results", async () => {
    const requests: unknown[] = [];
    const savedAssets: SavedAsset[] = [];
    let imageUrl = "data:image/png;base64,YWJj";
    const instance = createOpenRouterInstance(
      createTestContext(
        { protocol: "responses", baseUrl: "http://127.0.0.1:1/api/v1/" },
        undefined,
        {
          assets: { reference: { bytes: Buffer.from("def"), mimeType: "image/jpeg" } },
          savedAssets,
          fetch: async (url, init) => {
            assert.equal(String(url), "http://127.0.0.1:1/api/v1/chat/completions");
            assert.equal(init?.method, "POST");
            assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer sk-or-test");
            requests.push(JSON.parse(String(init?.body)));
            return Response.json({
              choices: [
                { message: { images: [{ type: "image_url", image_url: { url: imageUrl } }] } },
              ],
            });
          },
        },
      ),
    );
    const image = instance.modelCapabilities!.imageGeneration!;
    const base = {
      prompt: "dunes",
      signal: new AbortController().signal,
      references: [],
      options: {},
    };
    const first = await image.invoke({
      ...base,
      model: "mixed",
      profile: {
        name: "mixed",
        source: "catalog",
        capabilities: ["languageModel", "imageGeneration", "image"],
      },
      references: [{ id: "reference", byteLength: 3, mimeType: "image/jpeg" }],
      options: { aspect_ratio: "16:9" },
    });
    await image.invoke({
      ...base,
      model: "still",
      profile: { name: "still", source: "catalog", capabilities: ["imageGeneration"] },
    });
    assert.deepEqual(requests, [
      {
        model: "mixed",
        modalities: ["image", "text"],
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "dunes" },
              { type: "image_url", image_url: { url: "data:image/jpeg;base64,ZGVm" } },
            ],
          },
        ],
        image_config: { aspect_ratio: "16:9" },
      },
      { model: "still", modalities: ["image"], messages: [{ role: "user", content: "dunes" }] },
    ]);
    assert.deepEqual(first, [{ asset: savedAssets[0]?.ref }]);
    assert.equal(savedAssets[0]?.mimeType, "image/png");
    assert.deepEqual(savedAssets[0]?.bytes, Buffer.from("abc"));
    imageUrl = "http://127.0.0.1:2/media.png";
    await assert.rejects(
      () => image.invoke({ ...base, model: "still" }),
      /invalid image data URL/u,
    );
    await assert.rejects(
      () => image.invoke({ ...base, model: "still", signal: AbortSignal.abort() }),
      { name: "AbortError" },
    );
    assert.equal(requests.length, 3);
    assert.equal(savedAssets.length, 2);
  });

  it("rewrites Anthropic reasoning payload on chat-completions, polls openrouter-videos, and parses catalog", async () => {
    const chatBodies: Array<Record<string, unknown>> = [];
    let pollCount = 0;
    const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18]);
    let serverBaseUrl = "";

    const { baseUrl } = await startServer(async (req, res) => {
      const rawBody = await readBody(req);

      if (req.url === "/api/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                id: "anthropic/claude-sonnet-4.5",
                name: "Claude Sonnet 4.5",
                description: "Balanced reasoning and coding model.",
                canonical_slug: "anthropic/claude-sonnet-4.5",
                context_length: 200000,
                pricing: {
                  prompt: "0.000003",
                  completion: "0.000015",
                  input_cache_read: "0.0000003",
                },
                architecture: {
                  input_modalities: ["text", "image"],
                  output_modalities: ["text"],
                },
                reasoning: { supported_efforts: ["low", "medium", "high"] },
              },
              {
                id: "black-forest-labs/flux-pro",
                architecture: { output_modalities: ["image"] },
              },
              {
                id: "openai/text-embedding-3-small",
                architecture: { output_modalities: ["embeddings"] },
              },
            ],
          }),
        );
        return;
      }

      if (req.url === "/api/v1/chat/completions" && req.method === "POST") {
        chatBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-or-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "anthropic/claude-sonnet-4.5",
            choices: [
              { index: 0, delta: { role: "assistant", content: "Routed." }, finish_reason: null },
            ],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-or-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "anthropic/claude-sonnet-4.5",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
          })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      if (req.url === "/api/v1/videos" && req.method === "POST") {
        assert.deepEqual(JSON.parse(rawBody), {
          model: "google/veo-3",
          prompt: "city skyline",
          duration: 5,
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "vid_1", polling_url: `${serverBaseUrl}/videos/vid_1` }));
        return;
      }

      if (req.url === "/api/v1/videos/vid_1" && req.method === "GET") {
        pollCount += 1;
        res.writeHead(200, { "content-type": "application/json" });
        if (pollCount === 1) {
          res.end(JSON.stringify({ status: "processing" }));
        } else {
          res.end(
            JSON.stringify({
              status: "completed",
              unsigned_urls: [`${serverBaseUrl}/download/vid_1.mp4`],
            }),
          );
        }
        return;
      }

      if (req.url === "/api/v1/download/vid_1.mp4" && req.method === "GET") {
        res.writeHead(200, { "content-type": "video/mp4" });
        res.end(mp4Bytes);
        return;
      }

      res.writeHead(404);
      res.end();
    });
    serverBaseUrl = baseUrl;

    const savedAssets: SavedAsset[] = [];
    const instance = createOpenRouterInstance(
      createTestContext(
        { protocol: "chat-completions", baseUrl },
        { apiKey: "sk-or-live" },
        { savedAssets },
      ),
      { videoPollTiming: { initialDelayMs: 5, maxDelayMs: 10, timeoutMs: 2000 } },
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 2);
    const claude = models.find((m) => m.name === "anthropic/claude-sonnet-4.5");
    assert.ok(claude?.capabilities.includes("image"));
    assert.equal(claude?.description, "Balanced reasoning and coding model.");
    assert.deepEqual(claude?.pricing, {
      inputPerTokenUsd: "0.000003",
      outputPerTokenUsd: "0.000015",
      cachedInputPerTokenUsd: "0.0000003",
    });
    assert.deepEqual(models.find((m) => m.name === "black-forest-labs/flux-pro")?.capabilities, [
      "imageGeneration",
    ]);

    const events: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "anthropic/claude-sonnet-4.5", profile: undefined },
      knobs: { effort: "high", thinking: true },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(ev);
    }

    assert.deepEqual(chatBodies[0]?.reasoning, { enabled: true, effort: "high" });
    assert.equal(chatBodies[0]?.reasoning_effort, undefined);
    assert.equal(chatBodies[0]?.thinking, undefined);
    const text = events
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "Routed.");

    const vid = await instance.modelCapabilities!.videoGeneration!.invoke({
      model: "google/veo-3",
      prompt: "city skyline",
      signal: new AbortController().signal,
      options: {},
      references: [],
    });
    assert.equal(vid.length, 1);
    assert.equal(savedAssets[0]?.mimeType, "video/mp4");
  });

  it("supports messages service_tier, chat-completions snake_case service_tier/prompt_cache_key, and responses forceReasoning", async () => {
    const messagesBodies: Array<Record<string, unknown>> = [];
    const chatBodies: Array<Record<string, unknown>> = [];
    const responsesBodies: Array<Record<string, unknown>> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      const rawBody = await readBody(req);

      if (req.url === "/api/v1/messages" && req.method === "POST") {
        messagesBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `event: message_start\ndata: ${JSON.stringify({
            type: "message_start",
            message: {
              id: "msg_or_1",
              type: "message",
              role: "assistant",
              model: "anthropic/claude-sonnet-4.5",
              content: [],
              stop_reason: null,
              usage: { input_tokens: 2, output_tokens: 1 },
            },
          })}\n\n`,
        );
        res.write(
          `event: message_delta\ndata: ${JSON.stringify({
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 1 },
          })}\n\n`,
        );
        res.write(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`);
        res.end();
        return;
      }

      if (req.url === "/api/v1/chat/completions" && req.method === "POST") {
        chatBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-or-2",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "openai/gpt-5.4",
            choices: [
              { index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null },
            ],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-or-2",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "openai/gpt-5.4",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }

      if (req.url === "/api/v1/responses" && req.method === "POST") {
        responsesBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `event: response.completed\ndata: ${JSON.stringify({
            type: "response.completed",
            response: {
              id: "resp_or_1",
              status: "completed",
              usage: { input_tokens: 2, output_tokens: 1 },
            },
          })}\n\n`,
        );
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });

    // Messages protocol: serviceTier "priority" and "fast" must inject snake_case service_tier
    // without failing @ai-sdk/anthropic validation or setting speed.
    const msgInstance = await activate().providers[OPENROUTER_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "messages", baseUrl }),
    );
    for (const tier of ["priority", "fast"] as const) {
      const events: ProviderStreamEvent[] = [];
      for await (const ev of msgInstance.chat!.streamTurn({
        purpose: "agent",
        model: { name: "anthropic/claude-sonnet-4.5", profile: undefined },
        knobs: { serviceTier: tier },
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
        tools: [],
        signal: new AbortController().signal,
      })) {
        events.push(ev);
      }
      assert.equal(
        events.some((e) => e.type === "error"),
        false,
        `Unexpected error on messages tier=${tier}: ${JSON.stringify(events)}`,
      );
      assert.ok(events.some((e) => e.type === "finish"));
    }
    assert.equal(messagesBodies[0]?.service_tier, "priority");
    assert.equal(messagesBodies[0]?.speed, undefined);
    assert.equal(messagesBodies[1]?.service_tier, "fast");
    assert.equal(messagesBodies[1]?.speed, undefined);

    const chatInstance = await activate().providers[OPENROUTER_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "chat-completions", baseUrl }),
    );
    for await (const event of chatInstance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "openai/gpt-5.4", profile: undefined },
      knobs: { serviceTier: "flex" },
      promptCacheKey: "session-cache-key",
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      assert.notEqual(event.type, "error");
    }
    assert.equal(chatBodies[0]?.service_tier, "flex");
    assert.equal(chatBodies[0]?.prompt_cache_key, "session-cache-key");
    assert.equal(chatBodies[0]?.serviceTier, undefined);
    assert.equal(chatBodies[0]?.promptCacheKey, undefined);

    // Responses protocol: non-bare-OpenAI IDs like "openai/gpt-5.4" preserve reasoning + encrypted_content.
    const respInstance = await activate().providers[OPENROUTER_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "responses", baseUrl }),
    );
    for await (const event of respInstance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "openai/gpt-5.4", profile: undefined },
      knobs: { effort: "high" },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Think" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      assert.notEqual(event.type, "error");
    }
    assert.deepEqual(responsesBodies[0]?.reasoning, { effort: "high", summary: "auto" });
    assert.deepEqual(responsesBodies[0]?.include, ["reasoning.encrypted_content"]);

    // Even without explicit effort or profile, known reasoning model openai/gpt-5.4 still enables reasoning summary.
    for await (const event of respInstance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "openai/gpt-5.4", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Default" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      assert.notEqual(event.type, "error");
    }
    assert.deepEqual(responsesBodies[1]?.reasoning, { summary: "auto" });
    assert.deepEqual(responsesBodies[1]?.include, ["reasoning.encrypted_content"]);

    assert.equal(parseOpenRouterCatalogPayload({ data: [] }).length, 0);
  });

  it("throws ProviderContractError on null video create or poll payloads", async () => {
    let serverBaseUrl = "";
    let createPayload: unknown = null;
    const { baseUrl } = await startServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url === "/api/v1/videos" && req.method === "POST") {
        res.end(JSON.stringify(createPayload));
        return;
      }
      if (req.url === "/api/v1/videos/null_poll" && req.method === "GET") {
        res.end("null");
        return;
      }
      res.writeHead(404);
      res.end();
    });
    serverBaseUrl = baseUrl;

    const instance = createOpenRouterInstance(
      createTestContext({ protocol: "chat-completions", baseUrl }),
      { videoPollTiming: { initialDelayMs: 5, maxDelayMs: 10, timeoutMs: 2000 } },
    );

    await assert.rejects(
      () =>
        instance.modelCapabilities!.videoGeneration!.invoke({
          model: "google/veo-3",
          prompt: "skyline",
          signal: new AbortController().signal,
          options: {},
          references: [],
        }),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "server",
    );

    createPayload = { polling_url: `${serverBaseUrl}/videos/null_poll` };
    await assert.rejects(
      () =>
        instance.modelCapabilities!.videoGeneration!.invoke({
          model: "google/veo-3",
          prompt: "skyline",
          signal: new AbortController().signal,
          options: {},
          references: [],
        }),
      (err: unknown) =>
        err instanceof ProviderContractError &&
        err.kind === "server" &&
        /non-object payload/u.test(err.message),
    );
    createPayload = { polling_url: "http://127.0.0.1:1/api/v1/videos/other" };
    await assert.rejects(
      () =>
        instance.modelCapabilities!.videoGeneration!.invoke({
          model: "motion",
          prompt: "dunes",
          signal: new AbortController().signal,
          options: {},
          references: [],
        }),
      /configured provider origin/u,
    );
  });

  it("rewrites OpenRouter Anthropic reasoning fields in place, passes malformed JSON untouched, and short-circuits unchanged omit payloads", async () => {
    const captured: string[] = [];
    const baseFetch: typeof globalThis.fetch = async (_input, init) => {
      captured.push(String(init?.body ?? ""));
      return new Response("ok", { status: 200 });
    };

    const reasoningFetch = createOpenRouterAnthropicReasoningFetch(
      { enabled: true, effort: "high" },
      baseFetch,
    );

    await reasoningFetch("http://127.0.0.1:1/chat", {
      method: "POST",
      body: JSON.stringify({
        model: "anthropic/claude-sonnet-4.5",
        messages: [{ role: "user", content: "hello" }],
      }),
    });
    assert.deepEqual(JSON.parse(captured[0]!), {
      model: "anthropic/claude-sonnet-4.5",
      messages: [{ role: "user", content: "hello" }],
      reasoning: { enabled: true, effort: "high" },
    });

    // Strips existing and unicode-escaped reasoning/thinking keys
    await reasoningFetch("http://127.0.0.1:1/chat", {
      method: "POST",
      body: '{"model":"anthropic/claude-sonnet-4.5","\\u0072easoning_effort":"low","thinking":{"type":"enabled"}}',
    });
    assert.deepEqual(JSON.parse(captured[1]!), {
      model: "anthropic/claude-sonnet-4.5",
      reasoning: { enabled: true, effort: "high" },
    });

    // Malformed JSON payloads pass through untouched
    for (const malformed of ["{not-json}", '{"a":1}{"b":2}', '{"a":[1,2}']) {
      await reasoningFetch("http://127.0.0.1:1/chat", {
        method: "POST",
        body: malformed,
      });
      assert.equal(captured.at(-1), malformed);
    }

    // Omit fast-path: skips JSON.parse when no target keys or \u escapes appear
    const omitFetch = createOpenRouterAnthropicReasoningFetch("omit", baseFetch);
    const origParse = JSON.parse;
    let parseCount = 0;
    JSON.parse = ((...args: Parameters<typeof JSON.parse>) => {
      parseCount += 1;
      return origParse(...args);
    }) as typeof JSON.parse;
    try {
      const unchangedBody =
        '{"model":"anthropic/claude-sonnet-4.5","messages":[{"role":"user","content":"hi"}]}';
      await omitFetch("http://127.0.0.1:1/chat", { method: "POST", body: unchangedBody });
      assert.equal(parseCount, 0);
      assert.equal(captured.at(-1), unchangedBody);
    } finally {
      JSON.parse = origParse;
    }
  });
});
