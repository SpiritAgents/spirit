import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type {
  ProviderAssetRef,
  ProviderInstanceContext,
  ProviderStreamEvent,
} from "@spiritagent/provider";

import {
  activate,
  createOpenRouterInstance,
  OPENROUTER_PROVIDER_ID,
  parseOpenRouterCatalogPayload,
} from "./extension.js";
import { migrateLegacyOpenRouterConfig } from "./migrate.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "sk-or-test" },
  savedAssets: Array<{ bytes: Uint8Array; mimeType: string; ref: ProviderAssetRef }> = [],
): ProviderInstanceContext {
  return {
    instanceId: "openrouter",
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

describe("openrouter provider extension", () => {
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
    return { baseUrl: `http://127.0.0.1:${port}/api/v1` };
  }

  it("rewrites Anthropic reasoning payload on openai-chat, polls openrouter-videos, and parses catalog", async () => {
    const chatBodies: Array<Record<string, unknown>> = [];
    let pollCount = 0;
    const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18]);
    let serverBaseUrl = "";

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rawBody = Buffer.concat(chunks).toString("utf8");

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

    const savedAssets: Array<{ bytes: Uint8Array; mimeType: string; ref: ProviderAssetRef }> = [];
    const instance = createOpenRouterInstance(
      createTestContext(
        { protocol: "chat-completions", baseUrl },
        { apiKey: "sk-or-live" },
        savedAssets,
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

    const vid = await instance.videoGeneration!.generate({
      model: "google/veo-3",
      prompt: "city skyline",
      durationSeconds: 5,
      signal: new AbortController().signal,
    });
    assert.equal(vid.videos.length, 1);
    assert.equal(savedAssets[0]?.mimeType, "video/mp4");
  });

  it("supports anthropic protocol and migrates legacy OpenRouter config", async () => {
    const { baseUrl } = await startServer((req, res) => {
      if (req.url === "/api/v1/messages" && req.method === "POST") {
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
      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[OPENROUTER_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "messages", baseUrl }),
    );
    const events: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "anthropic/claude-sonnet-4.5", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(ev);
    }
    assert.ok(events.some((e) => e.type === "finish"));
    assert.equal(parseOpenRouterCatalogPayload({ data: [] }).length, 0);
    assert.deepEqual(
      migrateLegacyOpenRouterConfig({
        id: "openrouter",
        apiBase: "https://openrouter.ai/api/v1",
        transportKind: "open-responses",
        options: { reasoningSummary: true, openRouterAnthropicReasoning: true },
      }),
      {
        config: {
          protocol: "responses",
          baseUrl: "https://openrouter.ai/api/v1",
        },
      },
    );
  });
});
