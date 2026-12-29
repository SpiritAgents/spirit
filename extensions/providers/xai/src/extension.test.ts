import assert from "node:assert/strict";
import { text as readBody } from "node:stream/consumers";
import { describe, it } from "vitest";

import type { ProviderStreamEvent, ProviderTurnRequest } from "@spiritagent/provider";

import { providerFixture } from "../../../../packages/provider/test/fixture.js";
import { parseXaiCatalogModelEntry } from "./catalog.js";
import {
  activate,
  parseXaiCatalogPayload,
  XAI_PROVIDER_ID,
  xaiResponsesRejectsLocalFunctionTools,
} from "./extension.js";

describe("xai provider extension", () => {
  const { startServer, createTestContext } = providerFixture("xai", "/v1", "xai-test");

  it("keeps local and web tools scoped to agent turns on xAI Responses", async () => {
    const responseBodies: Array<Record<string, unknown>> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      const rawBody = await readBody(req);

      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ id: "grok-4" }],
          }),
        );
        return;
      }

      if (req.url === "/v1/responses" && req.method === "POST") {
        responseBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events = [
          {
            type: "response.created",
            response: {
              id: "resp_xai_1",
              object: "response",
              created_at: 1700000000,
              model: "grok-4",
              output: [],
            },
          },
          {
            type: "response.output_item.added",
            output_index: 0,
            item: {
              id: "msg_1",
              type: "message",
              role: "assistant",
              status: "in_progress",
              content: [],
            },
          },
          {
            type: "response.output_text.delta",
            item_id: "msg_1",
            output_index: 0,
            content_index: 0,
            delta: "Grok online.",
          },
          {
            type: "response.completed",
            response: {
              id: "resp_xai_1",
              object: "response",
              created_at: 1700000000,
              model: "grok-4",
              status: "completed",
              output: [],
              usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
            },
          },
        ];
        for (const ev of events) {
          res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
        }
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[XAI_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl, webSearchEnabled: true }),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models[0]?.name, "grok-4");

    const request: ProviderTurnRequest = {
      purpose: "agent",
      promptCacheKey: "source-route",
      model: { name: "grok-4", profile: undefined },
      knobs: { effort: "high" },
      system: ["Be direct."],
      messages: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
      tools: [
        {
          name: "read_file",
          description: "Read a file",
          inputSchema: { type: "object", properties: { path: { type: "string" } } },
        },
      ],
      signal: new AbortController().signal,
    };
    const streamEvents: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn(request)) {
      streamEvents.push(ev);
    }

    const toolsSent = responseBodies[0]?.tools as Array<{ type?: string }> | undefined;
    assert.ok(toolsSent?.some((t) => t.type === "web_search"));
    const text = streamEvents
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "Grok online.");
    for (const purpose of [
      "session-title",
      "worktree-naming",
      "compaction-summary",
      "composer-prediction",
    ] as const) {
      const events: ProviderStreamEvent[] = [];
      for await (const event of instance.chat!.streamTurn({ ...request, purpose }))
        events.push(event);
      assert.equal(events.at(-1)?.type, "finish");
      const body = responseBodies.at(-1)!;
      assert.deepEqual(body.input, responseBodies[0]!.input);
      assert.equal(body.model, "grok-4");
      assert.equal(body.prompt_cache_key, "source-route");
      if (purpose === "composer-prediction") {
        assert.deepEqual(body.tools, toolsSent);
        assert.equal(body.tool_choice, "none");
      } else {
        assert.equal(body.tools, undefined);
      }
    }
    const collectorEvents: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({ ...request, purpose: "dream-collector" }))
      collectorEvents.push(event);
    assert.equal(collectorEvents[0]?.type, "error");
    assert.equal(responseBodies.length, 5);
  });

  it("blocks local function tools via pre-guard when webSearchEnabled is false", async () => {
    let serverCalled = false;
    const { baseUrl } = await startServer((_req, res) => {
      serverCalled = true;
      res.writeHead(200);
      res.end();
    });

    const instance = await activate().providers[XAI_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl, webSearchEnabled: false }),
    );

    const events: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "grok-4", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Run tool" }] }],
      tools: [
        {
          name: "read_file",
          description: "Read a file",
          inputSchema: { type: "object", properties: {} },
        },
      ],
      signal: new AbortController().signal,
    })) {
      events.push(ev);
    }

    assert.equal(serverCalled, false);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.type, "error");
    if (events[0]?.type === "error") {
      assert.equal(events[0].error.kind, "invalid-request");
    }

    assert.equal(
      xaiResponsesRejectsLocalFunctionTools({
        webSearchEnabled: false,
        purpose: "agent",
        localFunctionToolCount: 0,
      }),
      false,
    );
    assert.equal(parseXaiCatalogPayload({ data: [{ id: "grok-4" }] }).length, 1);
  });

  it("sets store: false and forwards serviceTier on both chat.streamTurn and jsonSchema.generate", async () => {
    const responseBodies: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      const rawBody = await readBody(req);

      if (req.url === "/v1/responses" && req.method === "POST") {
        const parsed = JSON.parse(rawBody) as Record<string, unknown>;
        responseBodies.push(parsed);
        if (parsed.stream === true) {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write(
            `event: response.completed\ndata: ${JSON.stringify({
              type: "response.completed",
              response: {
                id: "resp_xai_tier",
                object: "response",
                created_at: 1700000000,
                model: "grok-4",
                status: "completed",
                output: [],
                usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
              },
            })}\n\n`,
          );
          res.end();
        } else {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              id: "resp_xai_schema",
              object: "response",
              created_at: 1700000000,
              model: "grok-4",
              status: "completed",
              output: [
                {
                  id: "msg_schema",
                  type: "message",
                  role: "assistant",
                  status: "completed",
                  content: [{ type: "output_text", text: '{"ok":true}', annotations: [] }],
                },
              ],
              usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
            }),
          );
        }
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[XAI_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl, webSearchEnabled: false }),
    );

    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "grok-4", profile: undefined },
      knobs: { effort: "high", serviceTier: "priority" },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      assert.notEqual(event.type, "error");
    }
    assert.equal(responseBodies[0]?.store, false);
    assert.equal(responseBodies[0]?.service_tier, "priority");

    await instance.jsonSchema!.generate({
      purpose: "utility",
      model: { name: "grok-4", profile: undefined },
      knobs: { serviceTier: "priority" },
      messages: [{ role: "user", content: [{ type: "text", text: "Title" }] }],
      schemaName: "title",
      schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
      signal: new AbortController().signal,
    });
    assert.equal(responseBodies[1]?.store, false);
    assert.equal(responseBodies[1]?.service_tier, "priority");
  });

  it("distinguishes a disabled long-context tier from an unspecified threshold", () => {
    const entry = {
      id: "text-model",
      prompt_text_token_price: 10000,
      completion_text_token_price_long_context: 30000,
    };
    assert.deepEqual(parseXaiCatalogModelEntry(entry)?.pricing?.longContextPricing, {
      outputPerTokenUsd: "0.000003",
    });
    assert.deepEqual(parseXaiCatalogModelEntry({ ...entry, long_context_threshold: 0 })?.pricing, {
      inputPerTokenUsd: "0.000001",
    });
  });

  it("lists dynamic SpaceXSI metadata over loopback and forwards xhigh", async () => {
    const responseBodies: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      const rawBody = await readBody(req);

      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: [
              {
                id: "grok-4.3",
                context_length: 1_000_000,
                prompt_text_token_price: 12500,
                cached_prompt_text_token_price: 2000,
                prompt_image_token_price: 12500,
                completion_text_token_price: 25000,
                capabilities: {
                  reasoning_effort: ["none", "low", "medium", "high", "xhigh"],
                  default_reasoning_effort: "low",
                },
              },
              {
                id: "grok-4.6",
                context_length: 500_000,
                prompt_text_token_price: 20000,
                cached_prompt_text_token_price: 5000,
                prompt_image_token_price: 20000,
                completion_text_token_price: 60000,
                long_context_threshold: 200000,
                prompt_text_token_price_long_context: 40000,
                completion_text_token_price_long_context: 120000,
                cached_prompt_text_token_price_long_context: 10000,
                capabilities: {
                  reasoning_effort: ["low", "medium", "high", "xhigh"],
                  default_reasoning_effort: "high",
                },
              },
              {
                id: "grok-imagine-image-2.0",
                context_length: 64_000,
                image_price: 600_000_000,
                pricing: [
                  { quality: "medium", resolution: "1k", price_per_image: 700_000_000 },
                  { quality: "low", resolution: "1.5k", price_per_image: 500_000_000 },
                  { quality: "low", resolution: "1k", price_per_image: 400_000_000 },
                ],
              },
              {
                id: "grok-imagine-video-1.5",
                prompt_text_token_price: 100,
              },
              { id: "grok-tts" },
            ],
          }),
        );
        return;
      }

      if (req.url === "/v1/responses" && req.method === "POST") {
        responseBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `event: response.completed\ndata: ${JSON.stringify({
            type: "response.completed",
            response: {
              id: "resp_xai_effort",
              object: "response",
              created_at: 1700000000,
              model: "grok-4.6",
              status: "completed",
              output: [],
              usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
            },
          })}\n\n`,
        );
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[XAI_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl, webSearchEnabled: false }),
    );

    const listed = await instance.catalog!.list(new AbortController().signal);
    assert.deepEqual(
      listed.map((model) => model.name),
      ["grok-4.3", "grok-4.6", "grok-imagine-image-2.0", "grok-imagine-video-1.5"],
    );
    const grok46 = listed[1]!;
    const grokImage = listed[2]!;
    assert.deepEqual(grokImage.capabilities, ["image", "imageGeneration"]);
    assert.deepEqual(grokImage.pricing, {
      imagePerUnitUsd: "0.06",
      imagePricingTiers: [
        { quality: "low", resolution: "1k", priceUsd: "0.04" },
        { quality: "low", resolution: "1.5k", priceUsd: "0.05" },
        { quality: "medium", resolution: "1k", priceUsd: "0.07" },
      ],
    });
    assert.deepEqual(grok46.pricing, {
      inputPerTokenUsd: "0.000002",
      outputPerTokenUsd: "0.000006",
      cachedInputPerTokenUsd: "0.0000005",
      imageInputPerTokenUsd: "0.000002",
      longContextPricing: {
        thresholdTokens: 200000,
        inputPerTokenUsd: "0.000004",
        outputPerTokenUsd: "0.000012",
        cachedInputPerTokenUsd: "0.000001",
      },
    });
    assert.deepEqual(grok46.effort, {
      values: ["low", "medium", "high", "xhigh"],
      default: "high",
    });
    assert.deepEqual(instance.describeModel?.("grok-imagine-image-2.0"), {
      name: "grok-imagine-image-2.0",
      capabilities: ["image", "imageGeneration"],
    });
    assert.deepEqual(listed[3], {
      name: "grok-imagine-video-1.5",
      capabilities: ["image", "videoGeneration"],
    });
    assert.deepEqual(instance.describeModel?.("grok-imagine-video-1.5"), listed[3]);
    assert.equal(
      parseXaiCatalogModelEntry({ id: "grok-imagine-image-2.0", image_price: 600_000_000 })?.pricing
        ?.imagePerUnitUsd,
      "0.06",
    );

    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: grok46.name, profile: { ...grok46, source: "catalog" } },
      knobs: { effort: "xhigh" },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Think deeply" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      assert.notEqual(event.type, "error");
    }
    assert.deepEqual(responseBodies[0]?.reasoning, { effort: "xhigh" });
  });
});
