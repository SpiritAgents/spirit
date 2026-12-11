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

import { createTogetherInstance } from "./extension.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "tgp_v1_test" },
  savedAssets: Array<{ bytes: Uint8Array; mimeType: string; ref: ProviderAssetRef }> = [],
): ProviderInstanceContext {
  return {
    instanceId: "together-ai",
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

describe("together-ai provider extension", () => {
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

  it("streams chat, generates images & v2 videos, and parses Together catalog", async () => {
    const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
    const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18]);
    let pollCalls = 0;
    let videoCreateBody: Record<string, unknown> | undefined;
    let origin = "";

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rawBody = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify([
            {
              id: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
              display_name: "Llama 3.3 70B",
              type: "chat",
              context_length: 131072,
              pricing: { input: 0.88, output: 0.88 },
            },
            { id: "black-forest-labs/FLUX.1-schnell", type: "image" },
            { id: "google/veo-3", type: "video" },
            { id: "BAAI/bge-large-en-v1.5", type: "embedding" },
          ]),
        );
        return;
      }

      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-tg-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: "Together OK." },
                finish_reason: null,
              },
            ],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-tg-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 6, completion_tokens: 2, total_tokens: 8 },
          })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      if (req.url === "/v1/images/generations" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ b64_json: pngBase64 }] }));
        return;
      }

      if (req.url === "/v2/videos" && req.method === "POST") {
        videoCreateBody = JSON.parse(rawBody) as Record<string, unknown>;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "tg_vid_1" }));
        return;
      }

      if (req.url === "/v2/videos/tg_vid_1" && req.method === "GET") {
        pollCalls += 1;
        res.writeHead(200, { "content-type": "application/json" });
        if (pollCalls === 1) {
          res.end(JSON.stringify({ status: "in_progress" }));
        } else {
          res.end(
            JSON.stringify({
              status: "completed",
              outputs: { video_url: `${origin}/download/tg.mp4` },
            }),
          );
        }
        return;
      }

      if (req.url === "/download/tg.mp4" && req.method === "GET") {
        res.writeHead(200, { "content-type": "video/mp4" });
        res.end(mp4Bytes);
        return;
      }

      res.writeHead(404);
      res.end();
    });
    origin = new URL(baseUrl).origin;

    const savedAssets: Array<{ bytes: Uint8Array; mimeType: string; ref: ProviderAssetRef }> = [];
    const instance = createTogetherInstance(
      createTestContext({ baseUrl }, { apiKey: "tgp_v1_live" }, savedAssets),
      { videoPollTiming: { initialDelayMs: 5, maxDelayMs: 10, timeoutMs: 2000 } },
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 3);
    assert.deepEqual(
      models.find((m) => m.name === "black-forest-labs/FLUX.1-schnell")?.capabilities,
      ["imageGeneration"],
    );
    assert.deepEqual(models.find((m) => m.name === "google/veo-3")?.capabilities, [
      "videoGeneration",
    ]);

    const events: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "meta-llama/Llama-3.3-70B-Instruct-Turbo", profile: undefined },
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
    assert.equal(text, "Together OK.");

    const img = await instance.imageGeneration!.generate({
      model: "black-forest-labs/FLUX.1-schnell",
      prompt: "cat",
      size: "1024x1024",
      signal: new AbortController().signal,
    });
    assert.equal(img.images.length, 1);

    const vid = await instance.videoGeneration!.generate({
      model: "google/veo-3",
      prompt: "stars",
      durationSeconds: 5,
      aspectRatio: "16:9",
      signal: new AbortController().signal,
    });
    assert.equal(vid.videos.length, 1);
    assert.equal(videoCreateBody?.seconds, "5");
    assert.equal(videoCreateBody?.ratio, "16:9");
    assert.equal(savedAssets.length, 2);
  });

  it("throws ProviderContractError on null video create or poll payloads", async () => {
    let createPayload: unknown = null;
    const { baseUrl } = await startServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url === "/v2/videos" && req.method === "POST") {
        res.end(JSON.stringify(createPayload));
        return;
      }
      if (req.url === "/v2/videos/tg_null" && req.method === "GET") {
        res.end("null");
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const instance = createTogetherInstance(createTestContext({ baseUrl }), {
      videoPollTiming: { initialDelayMs: 5, maxDelayMs: 10, timeoutMs: 2000 },
    });

    await assert.rejects(
      () =>
        instance.videoGeneration!.generate({
          model: "google/veo-3",
          prompt: "stars",
          signal: new AbortController().signal,
        }),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "server",
    );

    createPayload = { id: "tg_null" };
    await assert.rejects(
      () =>
        instance.videoGeneration!.generate({
          model: "google/veo-3",
          prompt: "stars",
          signal: new AbortController().signal,
        }),
      (err: unknown) =>
        err instanceof ProviderContractError &&
        err.kind === "server" &&
        /non-object payload/u.test(err.message),
    );
  });
});
