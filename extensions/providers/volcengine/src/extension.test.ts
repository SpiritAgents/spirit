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
import { activate, VOLCENGINE_PROVIDER_ID } from "./extension.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "ark-test-key" },
  savedAssets: Array<{ bytes: Uint8Array; mimeType: string; ref: ProviderAssetRef }> = [],
): ProviderInstanceContext {
  return {
    instanceId: "volcengine",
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

describe("volcengine provider extension", () => {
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

  it("streams Chat Completions, lists Ark models, and generates Ark videos", async () => {
    const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
    let rootUrlRef = "";

    const { baseUrl, rootUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));

      if (req.url === "/api/v3/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                id: "doubao-seed-1-6",
                name: "Doubao Seed 1.6",
                domain: "VLM",
                status: "Active",
                modalities: { input_modalities: ["text", "image"] },
                token_limits: { context_window: 256000 },
              },
              {
                id: "doubao-seedance-1-0-pro",
                domain: "VideoGeneration",
                status: "Active",
              },
            ],
          }),
        );
        return;
      }

      if (req.url === "/api/v3/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const chunk1 = {
          id: "chatcmpl-ark-1",
          object: "chat.completion.chunk",
          created: 1700000000,
          model: "doubao-seed-1-6",
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "Hello from Ark." },
              finish_reason: null,
            },
          ],
        };
        const chunk2 = {
          id: "chatcmpl-ark-1",
          object: "chat.completion.chunk",
          created: 1700000000,
          model: "doubao-seed-1-6",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
        };
        res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
        res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      if (req.url === "/api/v3/contents/generations/tasks" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "task-ark-1" }));
        return;
      }

      if (req.url === "/api/v3/contents/generations/tasks/task-ark-1" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            status: "succeeded",
            content: { video_url: `${rootUrlRef}/ark-video.mp4` },
          }),
        );
        return;
      }

      if (req.url === "/ark-video.mp4" && req.method === "GET") {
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
      { protocol: "chat-completions", baseUrl },
      { apiKey: "ark-live-key" },
      savedAssets,
    );
    const instance = await activate().providers[VOLCENGINE_PROVIDER_ID].createInstance(ctx);

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 2);
    assert.ok(models[0]?.capabilities.includes("image"));
    assert.deepEqual(models[1]?.capabilities, ["videoGeneration"]);

    await instance.testConnection!(new AbortController().signal);

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "doubao-seed-1-6", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    const text = events
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "Hello from Ark.");

    const fastVideo = createArkVideoCapability(ctx, {
      baseUrl,
      requireApiKey: async () => "ark-live-key",
      pollOptions: { initialDelayMs: 5, maxDelayMs: 10 },
    });
    const vidResult = await fastVideo.generate({
      model: "doubao-seedance-1-0-pro",
      prompt: "bamboo forest wind",
      signal: new AbortController().signal,
    });
    assert.equal(vidResult.videos.length, 1);
    assert.equal(savedAssets[0]?.mimeType, "video/mp4");
  });

  it("parses Ark payloads", () => {
    const parsed = parseArkCatalogPayload({
      data: [{ id: "shutdown-model", status: "shutdown" }],
    });
    assert.equal(parsed.length, 0);
  });

  it("supports imageGeneration capability and Responses forceReasoning for non-OpenAI model IDs", async () => {
    const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
    const responsesBodies: Array<Record<string, unknown>> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rawBody = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/api/v3/images/generations" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ b64_json: pngBase64 }] }));
        return;
      }

      if (req.url === "/api/v3/responses" && req.method === "POST") {
        responsesBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `event: response.completed\ndata: ${JSON.stringify({
            type: "response.completed",
            response: {
              id: "resp_ark_1",
              status: "completed",
              usage: { input_tokens: 4, output_tokens: 2 },
            },
          })}\n\n`,
        );
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const manifest = JSON.parse(
      readFileSync(join(import.meta.dirname, "..", "spirit-extension.json"), "utf8"),
    ) as {
      manifest: { contributes: { providers: Array<{ capabilities: string[] }> } };
    };
    assert.ok(manifest.manifest.contributes.providers[0]?.capabilities.includes("imageGeneration"));

    const savedAssets: Array<{ bytes: Uint8Array; mimeType: string; ref: ProviderAssetRef }> = [];
    const instance = await activate().providers[VOLCENGINE_PROVIDER_ID].createInstance(
      createTestContext(
        { protocol: "responses", baseUrl },
        { apiKey: "ark-live-key" },
        savedAssets,
      ),
    );

    const imgResult = await instance.imageGeneration!.generate({
      model: "doubao-seedream-3-0-t2i",
      prompt: "misty mountains",
      signal: new AbortController().signal,
    });
    assert.equal(imgResult.images.length, 1);
    assert.equal(savedAssets.length, 1);

    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "doubao-seed-1-6", profile: undefined },
      knobs: { effort: "high" },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Reason" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      assert.notEqual(event.type, "error");
    }
    const reasoning = responsesBodies[0]?.reasoning as Record<string, unknown> | undefined;
    assert.equal(reasoning?.effort, "high");
  });
});
