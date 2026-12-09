import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import { parseXaiCatalogModelEntry } from "./catalog.js";
import {
  activate,
  parseXaiCatalogPayload,
  XAI_PROVIDER_ID,
  xaiResponsesRejectsLocalFunctionTools,
} from "./extension.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "xai-test" },
): ProviderInstanceContext {
  return {
    instanceId: "xai",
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
      async save() {
        throw new Error("Unexpected asset save");
      },
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    signal: new AbortController().signal,
  };
}

describe("xai provider extension", () => {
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

  it("streams xAI Responses with web_search enabled and lists enriched models", async () => {
    const responseBodies: Array<Record<string, unknown>> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rawBody = Buffer.concat(chunks).toString("utf8");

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

    const streamEvents: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn({
      purpose: "agent",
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
    })) {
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
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rawBody = Buffer.concat(chunks).toString("utf8");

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

  it("lists dynamic SpaceXSI metadata over loopback, forwards xhigh, and guards code-completion effort", async () => {
    const responseBodies: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rawBody = Buffer.concat(chunks).toString("utf8");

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
                capabilities: {
                  reasoning_effort: ["low", "medium", "high", "xhigh"],
                  default_reasoning_effort: "high",
                },
              },
              {
                id: "grok-imagine-image-2.0",
                context_length: 64_000,
                image_price: 600_000_000,
                pricing: [{ quality: "low", resolution: "1k", price_per_image: 400_000_000 }],
              },
              {
                id: "grok-imagine-video-1.5",
              },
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
      ["grok-4.3", "grok-4.6", "grok-imagine-image-2.0"],
    );
    const grok43 = listed[0]!;
    const grok46 = listed[1]!;
    const grokImage = listed[2]!;
    assert.deepEqual(grokImage.capabilities, ["imageGeneration"]);
    assert.equal(grokImage.pricing?.imagePerUnitUsd, "0.06");
    assert.deepEqual(grok46.effort, {
      values: ["low", "medium", "high", "xhigh"],
      default: "high",
    });
    assert.deepEqual(instance.describeModel?.("grok-imagine-image-2.0"), {
      name: "grok-imagine-image-2.0",
      capabilities: ["imageGeneration"],
    });
    assert.equal(instance.describeModel?.("grok-imagine-video-1.5"), undefined);
    assert.equal(typeof instance.imageGeneration?.generate, "function");
    assert.equal(
      parseXaiCatalogModelEntry({ id: "grok-imagine-image-2.0", image_price: 600_000_000 })?.pricing
        ?.imagePerUnitUsd,
      "0.06",
    );

    // 1. Agent turn with effort: "xhigh"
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

    // 2. code-completion on grok-4.3 (supports "none") -> sends effort: "none"
    for await (const event of instance.chat!.streamTurn({
      purpose: "code-completion",
      model: { name: grok43.name, profile: { ...grok43, source: "catalog" } },
      knobs: {},
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Complete" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      assert.notEqual(event.type, "error");
    }
    assert.deepEqual(responseBodies[1]?.reasoning, { effort: "none" });

    // 3. code-completion on grok-4.6 (does not support "none") -> omits reasoning effort
    for await (const event of instance.chat!.streamTurn({
      purpose: "code-completion",
      model: { name: grok46.name, profile: { ...grok46, source: "catalog" } },
      knobs: {},
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Complete" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      assert.notEqual(event.type, "error");
    }
    assert.equal(responseBodies[2]?.reasoning, undefined);
  });
});
