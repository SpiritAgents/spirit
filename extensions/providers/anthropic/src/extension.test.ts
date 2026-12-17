import assert from "node:assert/strict";
import { json as readJson, text as readBody } from "node:stream/consumers";
import { describe, it } from "vitest";

import type { ProviderStreamEvent } from "@spiritagent/provider";

import { providerFixture } from "../../../../packages/provider/test/fixture.js";
import { activate, ANTHROPIC_PROVIDER_ID, parseAnthropicCatalogPayload } from "./extension.js";

describe("anthropic provider extension", () => {
  const { startServer, createTestContext } = providerFixture("anthropic", "/v1", "sk-ant-test");

  it("streams Messages with optional web_search tool and lists paginated models", async () => {
    const messageBodies: Array<Record<string, unknown>> = [];
    const seenHeaders: Array<Record<string, string | string[] | undefined>> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      const rawBody = await readBody(req);
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (url.pathname === "/v1/models" && req.method === "GET") {
        seenHeaders.push(req.headers);
        const afterId = url.searchParams.get("after_id");
        res.writeHead(200, { "content-type": "application/json" });
        if (!afterId) {
          res.end(
            JSON.stringify({
              data: [
                {
                  id: "claude-sonnet-4-5-20250929",
                  display_name: "Claude Sonnet 4.5",
                  max_input_tokens: 200000,
                  max_tokens: 64000,
                  capabilities: {
                    image_input: { supported: true },
                    effort: {
                      supported: true,
                      low: { supported: true },
                      medium: { supported: true },
                      high: { supported: true },
                    },
                  },
                },
              ],
              has_more: true,
              last_id: "claude-sonnet-4-5-20250929",
            }),
          );
        } else {
          res.end(
            JSON.stringify({
              data: [
                {
                  id: "claude-haiku-3-5",
                  display_name: "Claude Haiku 3.5",
                  capabilities: {
                    effort: { supported: false },
                  },
                },
              ],
              has_more: false,
            }),
          );
        }
        return;
      }

      if (url.pathname === "/v1/messages" && req.method === "POST") {
        messageBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events = [
          {
            type: "message_start",
            message: {
              id: "msg_anth_1",
              type: "message",
              role: "assistant",
              model: "claude-sonnet-4-5-20250929",
              content: [],
              stop_reason: null,
              usage: { input_tokens: 18, output_tokens: 1 },
            },
          },
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "Hello from Claude." },
          },
          {
            type: "content_block_stop",
            index: 0,
          },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 6 },
          },
          {
            type: "message_stop",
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

    const instance = await activate().providers[ANTHROPIC_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl, webSearchEnabled: true }, { apiKey: "sk-ant-live" }),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 2);
    assert.equal(seenHeaders[0]?.["x-api-key"], "sk-ant-live");
    assert.equal(seenHeaders[0]?.["anthropic-version"], "2023-06-01");
    const sonnet = models.find((m) => m.name === "claude-sonnet-4-5-20250929");
    assert.equal(sonnet?.displayName, "Claude Sonnet 4.5");
    assert.equal(sonnet?.contextLength, 200000);
    assert.equal(sonnet?.outputLimit, 64000);
    assert.ok(sonnet?.capabilities.includes("image"));
    assert.deepEqual(sonnet?.effort?.values, ["low", "medium", "high"]);

    const haiku = models.find((m) => m.name === "claude-haiku-3-5");
    assert.equal(haiku?.effort, undefined);

    const events: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "claude-sonnet-4-5-20250929", profile: undefined },
      knobs: { effort: "high" },
      system: ["Be brief."],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(ev);
    }

    const toolsSent = messageBodies[0]?.tools as
      | Array<{ type?: string; name?: string }>
      | undefined;
    assert.ok(toolsSent?.some((t) => t.type === "web_search_20250305" && t.name === "web_search"));
    const text = events
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "Hello from Claude.");
  });

  it("omits web_search when disabled and parses catalog payload", async () => {
    const messageBodies: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      messageBodies.push((await readJson(req)) as Record<string, unknown>);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `event: message_start\ndata: ${JSON.stringify({
          type: "message_start",
          message: {
            id: "msg_2",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-4-5-20250929",
            content: [],
            stop_reason: null,
            usage: { input_tokens: 1, output_tokens: 1 },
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
    });

    const instance = await activate().providers[ANTHROPIC_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl, webSearchEnabled: false }),
    );
    const disabledEvents: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "claude-sonnet-4-5-20250929", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      disabledEvents.push(ev);
    }
    assert.ok(disabledEvents.some((e) => e.type === "finish"));
    assert.equal(messageBodies[0]?.tools, undefined);

    const parsed = parseAnthropicCatalogPayload({
      data: [{ id: "claude-opus-4-6" }],
    });
    assert.equal(parsed[0]?.name, "claude-opus-4-6");
  });

  it("enables toolStreaming, maps fast serviceTier to speed, and uses adaptive thinking for adaptive-only Claude models", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const capturedBetas: Array<string | string[] | undefined> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      capturedBodies.push((await readJson(req)) as Record<string, unknown>);
      capturedBetas.push(req.headers["anthropic-beta"]);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `event: message_start\ndata: ${JSON.stringify({
          type: "message_start",
          message: {
            id: "msg_fast_1",
            type: "message",
            role: "assistant",
            model: "claude-opus-4-8",
            content: [],
            stop_reason: null,
            usage: { input_tokens: 5, output_tokens: 1 },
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
    });

    const instance = await activate().providers[ANTHROPIC_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl, webSearchEnabled: false }),
    );
    const events: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "claude-opus-4-8", profile: undefined },
      knobs: { thinking: true, effort: "high", serviceTier: "fast" },
      system: ["Be brief."],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [
        {
          name: "read_file",
          description: "Read a file",
          inputSchema: { type: "object", properties: { path: { type: "string" } } },
        },
      ],
      signal: new AbortController().signal,
    })) {
      events.push(ev);
    }

    assert.ok(events.some((e) => e.type === "finish"));
    const betaHeader = Array.isArray(capturedBetas[0])
      ? capturedBetas[0].join(",")
      : String(capturedBetas[0] ?? "");
    assert.match(betaHeader, /fast-mode/u);
    assert.equal(capturedBodies[0]?.speed, "fast");
    assert.equal(capturedBodies[0]?.service_tier, undefined);
    assert.deepEqual(capturedBodies[0]?.thinking, { type: "adaptive", display: "summarized" });
    const sentTools = capturedBodies[0]?.tools as Array<Record<string, unknown>> | undefined;
    assert.equal(sentTools?.[0]?.eager_input_streaming, true);
    assert.deepEqual(sentTools?.[0]?.cache_control, { type: "ephemeral" });
  });
});
