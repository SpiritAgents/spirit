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
  parseVercelGatewayCatalogPayload,
  VERCEL_AI_GATEWAY_PROVIDER_ID,
} from "./extension.js";
import {
  resolveAiGatewayVideoAspectRatio,
  resolveAiGatewayVideoDuration,
  resolveGatewaySdkBaseUrl,
} from "./media.js";
import { migrateLegacyVercelGatewayConfig } from "./migrate.js";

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

  it("handles Veo/MiniMax video helpers, gateway SDK URL resolution, and legacy migration", () => {
    assert.equal(resolveGatewaySdkBaseUrl("https://ai-gateway.vercel.sh/v1"), undefined);
    assert.equal(
      resolveGatewaySdkBaseUrl("http://127.0.0.1:4321/v1"),
      "http://127.0.0.1:4321/v3/ai",
    );
    assert.equal(resolveAiGatewayVideoAspectRatio("minimax/minimax-h3", undefined), "16:9");
    assert.equal(resolveAiGatewayVideoDuration("google/veo-3.1-generate-001", 5), 6);
    assert.equal(parseVercelGatewayCatalogPayload({ data: [] }).length, 0);
    assert.deepEqual(
      migrateLegacyVercelGatewayConfig({
        id: "vercel-ai-gateway",
        apiBase: "https://ai-gateway.vercel.sh/v1",
        options: { reasoningSummary: true },
      }),
      {
        config: {
          baseUrl: "https://ai-gateway.vercel.sh/v1",
          perplexitySearchEnabled: true,
        },
      },
    );
  });
});
