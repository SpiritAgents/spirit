import assert from "node:assert/strict";
import { json as readJson, text as readBody } from "node:stream/consumers";
import { describe, it } from "vitest";

import { ProviderContractError, type ProviderStreamEvent } from "@spiritagent/provider";

import { providerFixture, type SavedAsset } from "../../../../packages/provider/test/fixture.js";
import { activate, STEPFUN_PROVIDER_ID } from "./extension.js";
import {
  rewriteStepFunVideoAssets,
  STEPFUN_FILE_UPLOAD_MAX_BYTES,
  STEPFUN_UPLOAD_CACHE_MAX_ENTRIES,
  uploadStepFunAsset,
} from "./file-upload.js";
import {
  createStepFunSearchMcpServer,
  executeStepFunWebSearch,
  STEPFUN_SEARCH_MCP_SERVER_NAME,
} from "./mcp-search.js";

describe("stepfun provider extension", () => {
  const { startServer, createTestContext } = providerFixture("stepfun", "/v1", "sk-step-test");

  it("uploads video assets with purpose storage and generates images via ctx.assets.save", async () => {
    let uploadedBody = "";
    let seenImageBody: Record<string, unknown> | undefined;
    const { baseUrl } = await startServer(async (req, res) => {
      const body = await readBody(req);

      if (req.url === "/v1/files" && req.method === "POST") {
        uploadedBody = body;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "sf_file_7" }));
        return;
      }

      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-sf-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "StepFun ready." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-sf-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }

      if (req.url === "/v1/images/generations" && req.method === "POST") {
        seenImageBody = JSON.parse(body) as Record<string, unknown>;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ b64_json: Buffer.from("PNGDATA").toString("base64") }],
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const savedAssets: SavedAsset[] = [];
    const ctx = createTestContext(
      { baseUrl },
      { apiKey: "sk-step-live" },
      {
        assets: {
          "vid-1": {
            bytes: new Uint8Array([1, 2, 3]),
            mimeType: "video/mp4",
            filename: "clip.mp4",
          },
          "too-big": {
            bytes: new Uint8Array(STEPFUN_FILE_UPLOAD_MAX_BYTES + 1),
            mimeType: "video/mp4",
            filename: "huge.mp4",
          },
        },
        savedAssets,
      },
    );

    const uri = await uploadStepFunAsset({ id: "vid-1", mimeType: "video/mp4" }, "storage", {
      baseUrl,
      apiKey: "sk-step-live",
      fetch: ctx.fetch,
      assets: ctx.assets,
      signal: new AbortController().signal,
    });
    assert.equal(uri, "stepfile://sf_file_7");
    assert.match(uploadedBody, /name="purpose"\r\n\r\nstorage/);

    await assert.rejects(
      uploadStepFunAsset({ id: "too-big", mimeType: "video/mp4" }, "storage", {
        baseUrl,
        apiKey: "sk-step-live",
        fetch: ctx.fetch,
        assets: ctx.assets,
        signal: new AbortController().signal,
      }),
      /128 MiB/,
    );

    const instance = await activate().providers[STEPFUN_PROVIDER_ID].createInstance(ctx);
    const result = await instance.modelCapabilities!.imageGeneration!.invoke({
      model: "step-image-edit-2",
      prompt: "A minimal lighthouse",
      signal: new AbortController().signal,
      options: { size: "1024x768" },
      references: [],
    });
    assert.equal(result.length, 1);
    assert.equal(seenImageBody?.size, "768x1024");
    assert.equal(savedAssets.length, 1);
    assert.equal(Buffer.from(savedAssets[0]!.bytes).toString("utf8"), "PNGDATA");

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "step-3.7-flash", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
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
    assert.equal(text, "StepFun ready.");
  });

  it("streams uploaded video assets without part.mimeType and passes stepfile:// URLs through", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      const body = await readBody(req);

      if (req.url === "/v1/files" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "sf_vid_42" }));
        return;
      }

      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        capturedBodies.push(JSON.parse(body) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-sf-2",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Saw video." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-sf-2",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const ctx = createTestContext(
      { baseUrl },
      { apiKey: "sk-step-live" },
      {
        assets: {
          "vid-asset-only": {
            bytes: new Uint8Array([1, 2, 3]),
            mimeType: "video/mp4",
            filename: "clip.mp4",
          },
        },
      },
    );
    const instance = await activate().providers[STEPFUN_PROVIDER_ID].createInstance(ctx);

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "step-3.7-flash", profile: undefined },
      knobs: {},
      system: [],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Describe both" },
            { type: "video", asset: { id: "vid-asset-only" } },
            { type: "image", url: "stepfile://sf_img_9", mimeType: "image/png" },
          ],
        },
      ],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    assert.equal(
      events.some((e) => e.type === "error"),
      false,
      `Unexpected stream error: ${JSON.stringify(events)}`,
    );
    const wireMessages = capturedBodies[0]?.messages as Array<{
      content?: Array<{
        type?: string;
        video_url?: { url?: string };
        image_url?: { url?: string };
      }>;
    }>;
    const parts = wireMessages.flatMap((m) => (Array.isArray(m.content) ? m.content : []));
    assert.equal(parts.find((p) => p.type === "video_url")?.video_url?.url, "stepfile://sf_vid_42");
    assert.equal(parts.find((p) => p.type === "image_url")?.image_url?.url, "stepfile://sf_img_9");
  });

  it("exposes stepfun-search MCP server calling /search", async () => {
    let seenBody: Record<string, unknown> | undefined;
    const { baseUrl } = await startServer(async (req, res) => {
      if (req.url === "/v1/search" && req.method === "POST") {
        seenBody = (await readJson(req)) as Record<string, unknown>;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            results: [{ title: "StepFun", url: "https://platform.stepfun.com" }],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const ext = activate();
    assert.equal(typeof ext.mcpServers[STEPFUN_SEARCH_MCP_SERVER_NAME], "function");

    const accessor = {
      async listInstances() {
        return [{ instanceId: "stepfun", provider: "stepfun", config: { baseUrl } }];
      },
      async getInstanceConfig() {
        return { baseUrl };
      },
      async getCredential() {
        return "sk-step-search";
      },
    };
    assert.ok(createStepFunSearchMcpServer({ providerInstances: accessor }));
    const out = await executeStepFunWebSearch(
      { query: "StepFun models", max_results: 4 },
      { providerInstances: accessor },
    );

    assert.deepEqual(seenBody, { query: "StepFun models", n: 4 });
    assert.deepEqual(out.structuredContent, {
      results: [{ title: "StepFun", url: "https://platform.stepfun.com" }],
    });
  });

  it("throws ProviderContractError on null image response or null image items", async () => {
    let responsePayload: unknown = null;
    const { baseUrl } = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(responsePayload));
    });

    const instance = await activate().providers[STEPFUN_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl }),
    );

    await assert.rejects(
      () =>
        instance.modelCapabilities!.imageGeneration!.invoke({
          model: "step-image-edit-2",
          prompt: "Test",
          signal: new AbortController().signal,
          options: {},
          references: [],
        }),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "server",
    );

    responsePayload = { data: [null] };
    await assert.rejects(
      () =>
        instance.modelCapabilities!.imageGeneration!.invoke({
          model: "step-image-edit-2",
          prompt: "Test",
          signal: new AbortController().signal,
          options: {},
          references: [],
        }),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "server",
    );
  });

  it("parallelizes multi-message StepFun video uploads with bounded concurrency and preserves order", async () => {
    const assetsMap: Record<string, { bytes: Uint8Array; mimeType: string; filename: string }> = {};
    for (let i = 0; i < 6; i += 1) {
      assetsMap[`sv-${i}`] = {
        bytes: new Uint8Array([i + 1]),
        mimeType: "video/webm",
        filename: `sv-${i}.webm`,
      };
    }
    const ctx = createTestContext({ baseUrl: "http://127.0.0.1:1/v1" }, {}, { assets: assetsMap });

    let inFlight = 0;
    let maxInFlight = 0;
    const cache = new Map<string, string>();
    const mimeTypeCache = new Map<string, string>();
    const rewritten = await rewriteStepFunVideoAssets(
      Array.from({ length: 6 }, (_, i) => ({
        role: "user" as const,
        content: [{ type: "video" as const, asset: { id: `sv-${i}` } }],
      })),
      {
        baseUrl: "http://127.0.0.1:1/v1",
        apiKey: "sf-key",
        fetch: async (_input, init) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          const bodyStr = Buffer.from(init?.body as Uint8Array).toString("utf8");
          const idx = Number(/filename="sv-(\d+)\.webm"/u.exec(bodyStr)?.[1] ?? 0);
          await new Promise((r) => setTimeout(r, (6 - idx) * 4));
          inFlight -= 1;
          return new Response(JSON.stringify({ id: `sf_${idx}` }), { status: 200 });
        },
        assets: ctx.assets,
        signal: new AbortController().signal,
        cache,
        mimeTypeCache,
      },
    );

    assert.ok(maxInFlight > 1 && maxInFlight <= 4);
    for (let i = 0; i < 6; i += 1) {
      const part = rewritten[i]?.role === "user" ? rewritten[i]!.content[0] : undefined;
      assert.deepEqual(part, { type: "video", url: `stepfile://sf_${i}`, mimeType: "video/webm" });
    }
    assert.ok(cache.size <= STEPFUN_UPLOAD_CACHE_MAX_ENTRIES);
  });
});
