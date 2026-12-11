import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import {
  ProviderContractError,
  type ProviderAssetRef,
  type ProviderInstanceContext,
  type ProviderStreamEvent,
} from "@spiritagent/provider";

import { createDeepInfraInstance } from "./extension.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "di-test-key" },
  savedAssets: Array<{ bytes: Uint8Array; mimeType: string; ref: ProviderAssetRef }> = [],
): ProviderInstanceContext {
  return {
    instanceId: "deepinfra",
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

describe("deepinfra provider extension", () => {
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
    return { baseUrl: `http://127.0.0.1:${port}/v1/openai` };
  }

  it("streams chat, generates OpenAI images & DeepInfra v1/videos, and lists /models/list", async () => {
    const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
    const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18]);
    let pollCalls = 0;
    let videoCreateBody: Record<string, unknown> | undefined;
    let origin = "";

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rawBody = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/models/list" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify([
            {
              model_name: "meta-llama/Llama-4-Maverick",
              type: "text-generation",
              max_tokens: 131072,
              tags: ["multimodal"],
              pricing: {
                type: "tokens",
                cents_per_input_token: 0.00002,
                cents_per_output_token: 0.00006,
              },
            },
            { model_name: "black-forest-labs/FLUX-1-schnell", type: "text-to-image" },
            { model_name: "Wan-AI/Wan2.1", type: "text-to-video" },
            { model_name: "old/deprecated-model", type: "text-generation", deprecated: 1700000000 },
            { model_name: "BAAI/bge-base", type: "embeddings" },
          ]),
        );
        return;
      }

      if (req.url === "/v1/openai/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-di-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "meta-llama/Llama-4-Maverick",
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: "DeepInfra OK." },
                finish_reason: null,
              },
            ],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-di-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "meta-llama/Llama-4-Maverick",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 },
          })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      if (req.url === "/v1/openai/images/generations" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ b64_json: pngBase64 }] }));
        return;
      }

      if (req.url === "/v1/videos" && req.method === "POST") {
        videoCreateBody = JSON.parse(rawBody) as Record<string, unknown>;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "di_vid_1" }));
        return;
      }

      if (req.url === "/v1/videos/di_vid_1" && req.method === "GET") {
        pollCalls += 1;
        res.writeHead(200, { "content-type": "application/json" });
        if (pollCalls === 1) {
          res.end(JSON.stringify({ status: "running" }));
        } else {
          res.end(
            JSON.stringify({
              status: "succeeded",
              data: [{ video_url: `${origin}/download/di.mp4` }],
            }),
          );
        }
        return;
      }

      if (req.url === "/download/di.mp4" && req.method === "GET") {
        res.writeHead(200, { "content-type": "video/mp4" });
        res.end(mp4Bytes);
        return;
      }

      res.writeHead(404);
      res.end();
    });
    origin = new URL(baseUrl).origin;

    const savedAssets: Array<{ bytes: Uint8Array; mimeType: string; ref: ProviderAssetRef }> = [];
    const instance = createDeepInfraInstance(
      createTestContext({ baseUrl }, { apiKey: "di-live" }, savedAssets),
      { videoPollTiming: { initialDelayMs: 5, maxDelayMs: 10, timeoutMs: 2000 } },
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 3);
    assert.ok(
      models.find((m) => m.name === "meta-llama/Llama-4-Maverick")?.capabilities.includes("image"),
    );
    assert.deepEqual(
      models.find((m) => m.name === "black-forest-labs/FLUX-1-schnell")?.capabilities,
      ["imageGeneration"],
    );
    assert.deepEqual(models.find((m) => m.name === "Wan-AI/Wan2.1")?.capabilities, [
      "videoGeneration",
    ]);

    const events: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "meta-llama/Llama-4-Maverick", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(ev);
    }
    const text = events
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "DeepInfra OK.");

    const img = await instance.imageGeneration!.generate({
      model: "black-forest-labs/FLUX-1-schnell",
      prompt: "bridge",
      signal: new AbortController().signal,
    });
    assert.equal(img.images.length, 1);

    const vid = await instance.videoGeneration!.generate({
      model: "Wan-AI/Wan2.1",
      prompt: "river",
      durationSeconds: 5,
      aspectRatio: "16:9",
      resolution: "1280x720",
      signal: new AbortController().signal,
    });
    assert.equal(vid.videos.length, 1);
    assert.equal(videoCreateBody?.seconds, 5);
    assert.equal(videoCreateBody?.aspect_ratio, "16:9");
    assert.equal(videoCreateBody?.size, "1280x720");
    assert.equal(savedAssets.length, 2);
  });

  it("throws ProviderContractError instead of TypeError on null video create or poll payloads", async () => {
    let createPayload: unknown = null;
    const { baseUrl } = await startServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url === "/v1/videos" && req.method === "POST") {
        res.end(JSON.stringify(createPayload));
        return;
      }
      if (req.url === "/v1/videos/vid_null" && req.method === "GET") {
        res.end("null");
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const instance = createDeepInfraInstance(createTestContext({ baseUrl }), {
      videoPollTiming: { initialDelayMs: 5, maxDelayMs: 10, timeoutMs: 2000 },
    });

    await assert.rejects(
      () =>
        instance.videoGeneration!.generate({
          model: "Wan-AI/Wan2.1",
          prompt: "river",
          signal: new AbortController().signal,
        }),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "server",
    );

    createPayload = { id: "vid_null" };
    await assert.rejects(
      () =>
        instance.videoGeneration!.generate({
          model: "Wan-AI/Wan2.1",
          prompt: "river",
          signal: new AbortController().signal,
        }),
      (err: unknown) =>
        err instanceof ProviderContractError &&
        err.kind === "server" &&
        /non-object payload/u.test(err.message),
    );
  });
});
