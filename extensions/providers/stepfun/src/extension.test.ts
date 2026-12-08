import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import {
  resolveStepFunBaseUrl,
  STEPFUN_CN_OPENAI_BASE_URL,
  STEPFUN_INTL_OPENAI_BASE_URL,
  STEPFUN_PLAN_OPENAI_BASE_URL,
} from "./endpoints.js";
import { activate, parseStepFunCatalogPayload, STEPFUN_PROVIDER_ID } from "./extension.js";
import { STEPFUN_FILE_UPLOAD_MAX_BYTES, uploadStepFunAsset } from "./file-upload.js";
import { mapStepFunImageSize } from "./image-generation.js";
import {
  createStepFunSearchMcpServer,
  executeStepFunWebSearch,
  STEPFUN_SEARCH_MCP_SERVER_NAME,
} from "./mcp-search.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "sk-step-test" },
  assetBytes: Record<string, { bytes: Uint8Array; mimeType: string; filename?: string }> = {},
  savedAssets: Array<{ bytes: Uint8Array; mimeType: string }> = [],
): ProviderInstanceContext {
  return {
    instanceId: "stepfun",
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
      async read(ref) {
        const found = assetBytes[ref.id];
        if (!found) {
          throw new Error(`Missing asset ${ref.id}`);
        }
        return found;
      },
      async save(bytes, mimeType) {
        savedAssets.push({ bytes, mimeType });
        return { id: `saved-${savedAssets.length}`, mimeType, byteLength: bytes.byteLength };
      },
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    signal: new AbortController().signal,
  };
}

describe("stepfun provider extension", () => {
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

  it("resolves site/billingPlan defaults and parses StepFun catalog", () => {
    assert.equal(resolveStepFunBaseUrl({}), STEPFUN_INTL_OPENAI_BASE_URL);
    assert.equal(resolveStepFunBaseUrl({ site: "cn" }), STEPFUN_CN_OPENAI_BASE_URL);
    assert.equal(resolveStepFunBaseUrl({ billingPlan: "step-plan" }), STEPFUN_PLAN_OPENAI_BASE_URL);

    const profiles = parseStepFunCatalogPayload({
      data: [{ id: "step-3.7-flash" }, { id: "step-image-edit-2" }],
    });
    const vision = profiles.find((p) => p.name === "step-3.7-flash");
    assert.ok(vision);
    assert.ok(vision.capabilities.includes("image"));
    assert.ok(vision.capabilities.includes("video"));

    const img = profiles.find((p) => p.name === "step-image-edit-2");
    assert.ok(img);
    assert.ok(img.capabilities.includes("imageGeneration"));
    assert.equal(mapStepFunImageSize("step-image-edit-2", "1024x768"), "768x1024");
    assert.equal(mapStepFunImageSize("step-2x-large", "1024x768"), "1024x768");
  });

  it("uploads video assets with purpose storage and generates images via ctx.assets.save", async () => {
    let uploadedBody = "";
    let seenImageBody: Record<string, unknown> | undefined;
    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString("utf8");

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

    const savedAssets: Array<{ bytes: Uint8Array; mimeType: string }> = [];
    const ctx = createTestContext(
      { baseUrl },
      { apiKey: "sk-step-live" },
      {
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
    const result = await instance.imageGeneration!.generate({
      model: "step-image-edit-2",
      prompt: "A minimal lighthouse",
      size: "1024x768",
      signal: new AbortController().signal,
    });
    assert.equal(result.images.length, 1);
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
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString("utf8");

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
        "vid-asset-only": {
          bytes: new Uint8Array([1, 2, 3]),
          mimeType: "video/mp4",
          filename: "clip.mp4",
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
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        seenBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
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

  it("advertises spirit/provider scope and honors _meta['spirit/provider'].instanceId over MCP", async () => {
    let seenAuth: string | undefined;
    const { baseUrl } = await startServer(async (req, res) => {
      seenAuth = req.headers.authorization;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ results: [] }));
    });

    const accessor = {
      async listInstances() {
        return [
          { instanceId: "stepfun-primary", provider: "stepfun", config: { baseUrl } },
          { instanceId: "stepfun-secondary", provider: "stepfun", config: { baseUrl } },
        ];
      },
      async getInstanceConfig() {
        return { baseUrl };
      },
      async getCredential(instanceId: string) {
        return instanceId === "stepfun-secondary" ? "sk-step-secondary" : "sk-step-primary";
      },
    };
    const mcpServer = createStepFunSearchMcpServer({ providerInstances: accessor });
    const responses = new Map<number, Record<string, unknown>>();
    const waiters = new Map<number, (msg: Record<string, unknown>) => void>();
    const transport: {
      start(): Promise<void>;
      send(message: Record<string, unknown>): Promise<void>;
      close(): Promise<void>;
      onmessage?: (message: Record<string, unknown>) => void;
    } = {
      async start() {},
      async close() {},
      async send(message) {
        if (typeof message.id === "number") {
          const waiter = waiters.get(message.id);
          if (waiter) {
            waiters.delete(message.id);
            waiter(message);
          } else {
            responses.set(message.id, message);
          }
        }
      },
    };
    await mcpServer.connect(transport as never);
    const rpc = (id: number, method: string, params?: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((resolve) => {
        const existing = responses.get(id);
        if (existing) {
          responses.delete(id);
          resolve(existing);
          return;
        }
        waiters.set(id, resolve);
        transport.onmessage?.({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
      });

    try {
      const init = await rpc(1, "initialize", {
        protocolVersion: "2025-11-25",
        capabilities: { experimental: { "spirit/provider": {} } },
        clientInfo: { name: "test", version: "1.0.0" },
      });
      const initResult = init.result as {
        capabilities?: { experimental?: Record<string, unknown> };
      };
      assert.deepEqual(initResult.capabilities?.experimental?.["spirit/provider"], {
        provider: "stepfun",
      });
      transport.onmessage?.({ jsonrpc: "2.0", method: "notifications/initialized" });

      const listed = await rpc(2, "tools/list");
      const tools = (listed.result as { tools: Array<Record<string, unknown>> }).tools;
      assert.deepEqual(tools[0]?.["_meta"], { "spirit/provider": { provider: "stepfun" } });

      await rpc(3, "tools/call", {
        name: "web_search",
        arguments: { query: "test" },
        _meta: { "spirit/provider": { instanceId: "stepfun-secondary" } },
      });
      assert.equal(seenAuth, "Bearer sk-step-secondary");

      await executeStepFunWebSearch(
        { query: "test" },
        { providerInstances: accessor, instanceId: "   " },
      );
      assert.equal(seenAuth, "Bearer sk-step-primary");

      await executeStepFunWebSearch(
        { query: "test" },
        { providerInstances: accessor, instanceId: " stepfun-secondary " },
      );
      assert.equal(seenAuth, "Bearer sk-step-secondary");

      await assert.rejects(
        () =>
          executeStepFunWebSearch(
            { query: "test" },
            { providerInstances: accessor, instanceId: "missing-instance" },
          ),
        /StepFun instance "missing-instance" does not have an API key configured\./,
      );

      await assert.rejects(
        () =>
          executeStepFunWebSearch(
            { query: "test" },
            {
              providerInstances: {
                ...accessor,
                async getCredential() {
                  return undefined;
                },
              },
            },
          ),
        /No StepFun instance with an API key is configured\./,
      );
    } finally {
      await mcpServer.close();
    }
  });
});
