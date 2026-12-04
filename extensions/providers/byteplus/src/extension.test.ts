import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";

import type {
  ProviderAssetRef,
  ProviderInstanceContext,
  ProviderStreamEvent,
} from "@spiritagent/provider";

import { parseArkCatalogPayload } from "./ark-catalog.js";
import { createArkVideoCapability } from "./ark-video.js";
import { activate, BYTEPLUS_PROVIDER_ID } from "./extension.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "bp-test-key" },
  savedAssets: Array<{ bytes: Uint8Array; mimeType: string; ref: ProviderAssetRef }> = [],
): ProviderInstanceContext {
  return {
    instanceId: "byteplus",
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

describe("byteplus provider extension", () => {
  const servers: Array<ReturnType<typeof createServer>> = [];

  afterEach(() => {
    for (const server of servers.splice(0)) {
      server.close();
      server.closeIdleConnections();
    }
  });

  async function startServer(
    handler: RequestListener,
  ): Promise<{ baseUrl: string; rootUrl: string }> {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return {
      rootUrl: `http://127.0.0.1:${port}`,
      baseUrl: `http://127.0.0.1:${port}/api/v3`,
    };
  }

  it("streams Responses with storedState + defaultInputItemStatus, lists Ark models, and generates Ark videos", async () => {
    const responseBodies: Array<Record<string, unknown>> = [];
    let pollCount = 0;
    const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);

    let rootUrlRef = "";
    const { baseUrl, rootUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rawBody = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/api/v3/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                id: "seed-1-6-vision",
                name: "Seed 1.6 Vision",
                domain: "VLM",
                status: "Active",
                modalities: { input_modalities: ["text", "image", "video"] },
                token_limits: { context_window: 256000 },
              },
              {
                id: "seedance-1-0-pro",
                domain: "VideoGeneration",
                status: "Active",
              },
              {
                id: "old-model",
                domain: "LLM",
                status: "Shutdown",
              },
            ],
          }),
        );
        return;
      }

      if (req.url === "/api/v3/responses" && req.method === "POST") {
        responseBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events = [
          {
            type: "response.created",
            response: { id: "resp_bp_1", created_at: 1700000000, model: "seed-1-6-vision" },
          },
          {
            type: "response.output_item.added",
            output_index: 0,
            item: { id: "msg_1", type: "message", role: "assistant", content: [] },
          },
          {
            type: "response.output_text.delta",
            item_id: "msg_1",
            output_index: 0,
            content_index: 0,
            delta: "Hello from BytePlus.",
          },
          {
            type: "response.completed",
            response: {
              id: "resp_bp_1",
              status: "completed",
              usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
            },
          },
        ];
        for (const ev of events) {
          res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
        }
        res.end();
        return;
      }

      if (req.url === "/api/v3/contents/generations/tasks" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "task-bp-1" }));
        return;
      }

      if (req.url === "/api/v3/contents/generations/tasks/task-bp-1" && req.method === "GET") {
        pollCount += 1;
        res.writeHead(200, { "content-type": "application/json" });
        if (pollCount < 2) {
          res.end(JSON.stringify({ status: "running" }));
          return;
        }
        res.end(
          JSON.stringify({
            status: "succeeded",
            content: { video_url: `${rootUrlRef}/video.mp4` },
          }),
        );
        return;
      }

      if (req.url === "/video.mp4" && req.method === "GET") {
        res.writeHead(200, { "content-type": "video/mp4" });
        res.end(mp4Bytes);
        return;
      }

      res.writeHead(404);
      res.end();
    });
    rootUrlRef = rootUrl;

    const savedAssets: Array<{ bytes: Uint8Array; mimeType: string; ref: ProviderAssetRef }> = [];
    const ctx = createTestContext(
      { protocol: "responses", baseUrl },
      { apiKey: "bp-live-key" },
      savedAssets,
    );
    const instance = await activate().providers[BYTEPLUS_PROVIDER_ID].createInstance(ctx);

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 2);
    const vlm = models.find((m) => m.name === "seed-1-6-vision");
    assert.ok(vlm?.capabilities.includes("image"));
    assert.ok(vlm?.capabilities.includes("video"));
    assert.equal(vlm?.contextLength, 256000);
    const vidModel = models.find((m) => m.name === "seedance-1-0-pro");
    assert.deepEqual(vidModel?.capabilities, ["videoGeneration"]);

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "seed-1-6-vision", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    assert.equal(responseBodies[0]?.store, true);
    const inputItems = responseBodies[0]?.input as Array<{ status?: string }> | undefined;
    assert.ok(inputItems?.every((item) => item.status === "completed"));
    const finishEvent = events.find(
      (e): e is Extract<ProviderStreamEvent, { type: "finish" }> => e.type === "finish",
    );
    assert.equal(finishEvent?.result.providerState?.data.responseId, "resp_bp_1");

    const fastVideo = createArkVideoCapability(ctx, {
      baseUrl,
      requireApiKey: async () => "bp-live-key",
      pollOptions: { initialDelayMs: 5, maxDelayMs: 10 },
    });
    const vidResult = await fastVideo.generate({
      model: "seedance-1-0-pro",
      prompt: "city skyline at sunset",
      durationSeconds: 5,
      aspectRatio: "16:9",
      resolution: "720p",
      signal: new AbortController().signal,
    });
    assert.equal(vidResult.videos.length, 1);
    assert.equal(savedAssets[0]?.mimeType, "video/mp4");
    assert.equal(savedAssets[0]?.bytes.byteLength, mp4Bytes.byteLength);
  });

  it("parses Ark catalog payloads and wires OpenAI-compatible imageGeneration", async () => {
    const parsed = parseArkCatalogPayload({
      data: [
        { id: "retiring-m", status: "retiring" },
        { id: "seedream-4-0", domain: "ImageGeneration", status: "Active" },
      ],
    });
    assert.equal(parsed.length, 1);
    assert.deepEqual(parsed[0]?.capabilities, ["imageGeneration"]);

    const manifest = JSON.parse(
      readFileSync(join(import.meta.dirname, "..", "spirit-extension.json"), "utf8"),
    ) as {
      manifest: { contributes: { providers: Array<{ capabilities: string[] }> } };
    };
    assert.ok(manifest.manifest.contributes.providers[0]?.capabilities.includes("imageGeneration"));

    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    let seenImageBody: Record<string, unknown> | undefined;
    const { baseUrl } = await startServer(async (req, res) => {
      if (req.url === "/api/v3/images/generations" && req.method === "POST") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        seenImageBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<
          string,
          unknown
        >;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ b64_json: pngBytes.toString("base64"), revised_prompt: "a crisp logo" }],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const savedAssets: Array<{ bytes: Uint8Array; mimeType: string; ref: ProviderAssetRef }> = [];
    const instance = await activate().providers[BYTEPLUS_PROVIDER_ID].createInstance(
      createTestContext(
        { protocol: "chat-completions", baseUrl },
        { apiKey: "bp-img" },
        savedAssets,
      ),
    );
    assert.ok(instance.imageGeneration);
    const result = await instance.imageGeneration.generate({
      model: "seedream-4-0",
      prompt: "logo",
      signal: new AbortController().signal,
    });
    assert.equal(seenImageBody?.model, "seedream-4-0");
    assert.equal(result.images.length, 1);
    assert.equal(result.images[0]?.revisedPrompt, "a crisp logo");
    assert.equal(savedAssets[0]?.mimeType, "image/png");
  });
});
