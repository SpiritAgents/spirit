import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import {
  isProviderContractError,
  type ProviderAssetRef,
  type ProviderInstanceContext,
} from "@spiritagent/provider";

import { createXaiImageGeneration, resolveXaiImageAspectRatio } from "./image-generation.js";

// Valid minimal 1x1 PNG bytes so AI SDK media-type detection recognizes `image/png`.
const TINY_PNG_BYTES = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
    "base64",
  ),
);
const TINY_PNG_BASE64 = Buffer.from(TINY_PNG_BYTES).toString("base64");

// Minimal valid JPEG SOI + EOI bytes.
const TINY_JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

function createImageTestContext(options: {
  assetsById?: Record<string, { bytes: Uint8Array; mimeType: string }>;
  apiKey?: string;
}): {
  ctx: ProviderInstanceContext;
  saved: Array<{ bytes: Uint8Array; mimeType: string; asset: ProviderAssetRef }>;
} {
  const saved: Array<{ bytes: Uint8Array; mimeType: string; asset: ProviderAssetRef }> = [];
  const assetsById = options.assetsById ?? {};
  const ctx: ProviderInstanceContext = {
    instanceId: "xai",
    config: {},
    credentials: {
      async get(slot) {
        return slot === "apiKey" ? (options.apiKey ?? "xai-test") : undefined;
      },
      async update() {
        return undefined;
      },
    },
    fetch: globalThis.fetch,
    assets: {
      async read(ref) {
        const hit = assetsById[ref.id];
        if (!hit) {
          throw new Error(`Missing test asset: ${ref.id}`);
        }
        return hit;
      },
      async save(bytes, mimeType) {
        const asset: ProviderAssetRef = {
          id: `asset_${saved.length + 1}`,
          mimeType,
        };
        saved.push({ bytes, mimeType, asset });
        return asset;
      },
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    signal: new AbortController().signal,
  };
  return { ctx, saved };
}

describe("SpaceXSI image generation via AI SDK", () => {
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

  it("maps explicit aspectRatio and WxH pixel sizes to SpaceXSI aspect ratios", () => {
    assert.deepEqual(resolveXaiImageAspectRatio({ aspectRatio: "16:9", size: "1024x1024" }), {
      aspectRatio: "16:9",
    });
    assert.deepEqual(resolveXaiImageAspectRatio({ aspectRatio: "auto" }), {
      providerAspectRatio: "auto",
    });
    assert.deepEqual(resolveXaiImageAspectRatio({ aspectRatio: "19.5:9" }), {
      aspectRatio: "19.5:9",
    });
    assert.deepEqual(resolveXaiImageAspectRatio({ size: "1024x1024" }), { aspectRatio: "1:1" });
    assert.deepEqual(resolveXaiImageAspectRatio({ size: "1536x1024" }), { aspectRatio: "3:2" });
    assert.deepEqual(resolveXaiImageAspectRatio({ size: "1024x1536" }), { aspectRatio: "2:3" });
    assert.deepEqual(resolveXaiImageAspectRatio({ size: "1792x1024" }), { aspectRatio: "16:9" });
    assert.deepEqual(resolveXaiImageAspectRatio({ size: "1024x1792" }), { aspectRatio: "9:16" });
    assert.deepEqual(resolveXaiImageAspectRatio({ size: "1024x768" }), { aspectRatio: "4:3" });
    assert.deepEqual(resolveXaiImageAspectRatio({ size: "2048x1024" }), { aspectRatio: "2:1" });
    assert.deepEqual(resolveXaiImageAspectRatio({}), {});
  });

  it("generates images via /images/generations with mapped aspect_ratio, output_format, and revisedPrompt", async () => {
    const requests: Array<{
      url: string;
      auth: string | undefined;
      body: Record<string, unknown>;
    }> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      requests.push({ url: req.url ?? "", auth: req.headers.authorization, body });

      if (req.url === "/v1/images/generations" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                b64_json: TINY_PNG_BASE64,
                revised_prompt: "A bright studio render of a red cube",
                respect_moderation: true,
              },
              {
                b64_json: TINY_PNG_BASE64,
                respect_moderation: true,
              },
            ],
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const { ctx, saved } = createImageTestContext({});
    const capability = createXaiImageGeneration(ctx, {
      baseUrl,
      apiKey: async () => "xai-key-gen",
    });

    const result = await capability.generate({
      model: "grok-imagine-image-2.0",
      prompt: "A red cube",
      size: "1536x1024",
      count: 2,
      outputFormat: "png",
      signal: new AbortController().signal,
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.url, "/v1/images/generations");
    assert.equal(requests[0]?.auth, "Bearer xai-key-gen");
    assert.deepEqual(requests[0]?.body, {
      model: "grok-imagine-image-2.0",
      prompt: "A red cube",
      n: 2,
      response_format: "b64_json",
      aspect_ratio: "3:2",
      output_format: "png",
    });

    assert.equal(result.images.length, 2);
    assert.equal(result.images[0]?.asset.id, "asset_1");
    assert.equal(result.images[0]?.revisedPrompt, "A bright studio render of a red cube");
    assert.equal(result.images[1]?.asset.id, "asset_2");
    assert.equal(result.images[1]?.revisedPrompt, undefined);
    assert.equal(saved[0]?.mimeType, "image/png");
    assert.deepEqual(saved[0]?.bytes, TINY_PNG_BYTES);
  });

  it("preserves per-image revisedPrompt across batched requests when count exceeds maxImagesPerCall", async () => {
    const batchSizes: number[] = [];
    let batchNumber = 0;

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { n?: number };

      if (req.url === "/v1/images/generations" && req.method === "POST") {
        const n = body.n ?? 1;
        batchSizes.push(n);
        batchNumber += 1;
        const currentBatch = batchNumber;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: Array.from({ length: n }, (_, idx) => ({
              b64_json: TINY_PNG_BASE64,
              revised_prompt: `batch-${currentBatch}-image-${idx + 1}`,
            })),
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const { ctx } = createImageTestContext({});
    const capability = createXaiImageGeneration(ctx, {
      baseUrl,
      apiKey: async () => "xai-key-batch",
    });

    const result = await capability.generate({
      model: "grok-imagine-image-2.0",
      prompt: "Four variations",
      count: 4,
      signal: new AbortController().signal,
    });

    assert.deepEqual(
      [...batchSizes].sort((a, b) => b - a),
      [3, 1],
    );
    assert.equal(result.images.length, 4);
    const prompts = result.images.map((item) => item.revisedPrompt);
    assert.equal(new Set(prompts).size, 4);
    assert.ok(prompts.every((prompt) => typeof prompt === "string" && prompt.startsWith("batch-")));
  });

  it("edits a single reference image via /images/edits using body.image", async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      requests.push({ url: req.url ?? "", body });

      if (req.url === "/v1/images/edits" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ b64_json: TINY_PNG_BASE64, revised_prompt: "Edited single reference" }],
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const { ctx } = createImageTestContext({
      assetsById: {
        ref_1: { bytes: TINY_PNG_BYTES, mimeType: "image/png" },
      },
    });
    const capability = createXaiImageGeneration(ctx, {
      baseUrl,
      apiKey: async () => "xai-key-edit",
    });

    const result = await capability.generate({
      model: "grok-imagine-image-2.0",
      prompt: "Make the background blue",
      aspectRatio: "auto",
      referenceImages: [{ id: "ref_1", mimeType: "image/png" }],
      signal: new AbortController().signal,
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.url, "/v1/images/edits");
    assert.equal(requests[0]?.body.aspect_ratio, "auto");
    assert.deepEqual(requests[0]?.body.image, {
      url: `data:image/png;base64,${TINY_PNG_BASE64}`,
      type: "image_url",
    });
    assert.equal(requests[0]?.body.images, undefined);
    assert.equal(result.images[0]?.revisedPrompt, "Edited single reference");
  });

  it("edits multiple reference images via /images/edits using body.images", async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      requests.push({ url: req.url ?? "", body });

      if (req.url === "/v1/images/edits" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ b64_json: TINY_PNG_BASE64 }],
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const { ctx } = createImageTestContext({
      assetsById: {
        ref_1: { bytes: TINY_PNG_BYTES, mimeType: "image/png" },
        ref_2: { bytes: TINY_JPEG_BYTES, mimeType: "image/jpeg" },
      },
    });
    const capability = createXaiImageGeneration(ctx, {
      baseUrl,
      apiKey: async () => "xai-key-multi",
    });

    await capability.generate({
      model: "grok-imagine-image",
      prompt: "Combine both subjects",
      referenceImages: [
        { id: "ref_1", mimeType: "image/png" },
        { id: "ref_2", mimeType: "image/jpeg" },
      ],
      signal: new AbortController().signal,
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.url, "/v1/images/edits");
    assert.equal(requests[0]?.body.image, undefined);
    assert.deepEqual(requests[0]?.body.images, [
      { url: `data:image/png;base64,${TINY_PNG_BASE64}`, type: "image_url" },
      {
        url: `data:image/jpeg;base64,${Buffer.from(TINY_JPEG_BYTES).toString("base64")}`,
        type: "image_url",
      },
    ]);
  });

  it("downloads url-only image responses and classifies API and validation errors", async () => {
    let baseUrl = "";
    const started = await startServer((req, res) => {
      if (req.url === "/v1/images/generations" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ url: `${baseUrl}/downloads/img-1.png` }],
          }),
        );
        return;
      }
      if (req.url === "/v1/downloads/img-1.png" && req.method === "GET") {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(TINY_PNG_BYTES);
        return;
      }
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: "unauthenticated", error: "Invalid API key." }));
    });
    baseUrl = started.baseUrl;

    const { ctx, saved } = createImageTestContext({});
    const capability = createXaiImageGeneration(ctx, {
      baseUrl,
      apiKey: async () => "xai-key-url",
    });

    const result = await capability.generate({
      model: "grok-imagine-image",
      prompt: "URL fallback image",
      signal: new AbortController().signal,
    });
    assert.equal(result.images.length, 1);
    assert.deepEqual(saved[0]?.bytes, TINY_PNG_BYTES);

    await assert.rejects(
      () =>
        capability.generate({
          model: "grok-imagine-image",
          prompt: "Invalid count",
          count: 11,
          signal: new AbortController().signal,
        }),
      (error: unknown) =>
        isProviderContractError(error) && error.providerError.kind === "invalid-request",
    );

    const failingServer = await startServer((_req, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: "unauthenticated", error: "Invalid API key." }));
    });
    const failingCapability = createXaiImageGeneration(ctx, {
      baseUrl: failingServer.baseUrl,
      apiKey: async () => "bad-key",
    });
    await assert.rejects(
      () =>
        failingCapability.generate({
          model: "grok-imagine-image",
          prompt: "Should fail auth",
          signal: new AbortController().signal,
        }),
      (error: unknown) =>
        isProviderContractError(error) &&
        error.providerError.kind === "auth" &&
        error.providerError.detail?.status === 401,
    );
  });
});
