import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import { activate, KIMI_CODE_PROVIDER_ID, parseKimiCodeCatalogPayload } from "./extension.js";
import { uploadKimiCodeAsset } from "./file-upload.js";
import {
  createKimiCodeSearchMcpServer,
  executeKimiCodeWebSearch,
  KIMI_CODE_SEARCH_MCP_SERVER_NAME,
} from "./mcp-search.js";
import {
  KIMI_CODE_CN_OPENAI_BASE_URL,
  KIMI_CODE_INTL_OPENAI_BASE_URL,
  resolveKimiCodeBaseUrl,
} from "./endpoints.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "sk-kimi-test" },
  assetBytes: Record<string, { bytes: Uint8Array; mimeType: string; filename?: string }> = {},
): ProviderInstanceContext {
  return {
    instanceId: "kimi-code",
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
      async save() {
        throw new Error("Unexpected asset save");
      },
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    signal: new AbortController().signal,
  };
}

describe("kimi-code provider extension", () => {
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
    return { baseUrl: `http://127.0.0.1:${port}/coding/v1` };
  }

  it("resolves site defaults and parses Kimi Code catalog", () => {
    assert.equal(resolveKimiCodeBaseUrl({ site: "intl" }), KIMI_CODE_INTL_OPENAI_BASE_URL);
    assert.equal(resolveKimiCodeBaseUrl({ site: "cn" }), KIMI_CODE_CN_OPENAI_BASE_URL);

    const profiles = parseKimiCodeCatalogPayload({
      data: [
        {
          id: "kimi-for-coding",
          display_name: "Kimi For Coding",
          modalities: { input: ["text", "image", "video"] },
          limit: { context: 262144 },
          reasoning: {
            type: "only",
            effort: { valid: ["low", "high", "max"], default: "high" },
          },
        },
      ],
    });

    assert.equal(profiles.length, 1);
    const model = profiles[0]!;
    assert.equal(model.displayName, "Kimi For Coding");
    assert.deepEqual(model.capabilities, ["languageModel", "image", "video"]);
    assert.equal(model.contextLength, 262144);
    assert.deepEqual(model.thinking, { always: true });
    assert.deepEqual(model.effort, { values: ["low", "high", "max"], default: "high" });
  });

  it("uploads video assets via ctx.assets.read and streams chat completions", async () => {
    let uploadedBody = "";
    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/coding/v1/files" && req.method === "POST") {
        uploadedBody = body;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "kc_vid_99" }));
        return;
      }

      if (req.url === "/coding/v1/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-kc-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Kimi Code ready." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-kc-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const ctx = createTestContext(
      { site: "intl", baseUrl },
      { apiKey: "sk-kimi-live" },
      {
        "vid-1": {
          bytes: new Uint8Array([9, 8, 7]),
          mimeType: "video/mp4",
          filename: "demo.mp4",
        },
      },
    );

    const uri = await uploadKimiCodeAsset({ id: "vid-1", mimeType: "video/mp4" }, "video", {
      baseUrl,
      apiKey: "sk-kimi-live",
      fetch: ctx.fetch,
      assets: ctx.assets,
      signal: new AbortController().signal,
    });
    assert.equal(uri, "ms://kc_vid_99");
    assert.match(uploadedBody, /name="purpose"\r\n\r\nvideo/);

    const instance = await activate().providers[KIMI_CODE_PROVIDER_ID].createInstance(ctx);
    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "kimi-for-coding", profile: undefined },
      knobs: {},
      system: ["Be concise."],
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
    assert.equal(text, "Kimi Code ready.");
  });

  it("exposes kimi-code-search MCP server calling /search", async () => {
    let seenBody: Record<string, unknown> | undefined;
    const { baseUrl } = await startServer(async (req, res) => {
      if (req.url === "/coding/v1/search" && req.method === "POST") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        seenBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            search_results: [
              {
                title: "Kimi Code Docs",
                url: "https://www.kimi.com/coding",
                site_name: "kimi.com",
                date: "2026-01-01",
                snippet: "Coding endpoint docs",
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const ext = activate();
    assert.equal(typeof ext.mcpServers[KIMI_CODE_SEARCH_MCP_SERVER_NAME], "function");

    const accessor = {
      async listInstances() {
        return [{ instanceId: "kimi-code", provider: "kimi-code", config: { baseUrl } }];
      },
      async getInstanceConfig() {
        return { baseUrl };
      },
      async getCredential() {
        return "sk-kimi-search";
      },
    };
    assert.ok(createKimiCodeSearchMcpServer({ providerInstances: accessor }));
    const out = await executeKimiCodeWebSearch(
      { query: "Kimi Code API" },
      { providerInstances: accessor },
    );

    assert.deepEqual(seenBody, { text_query: "Kimi Code API" });
    assert.deepEqual(out.structuredContent, {
      results: [
        {
          title: "Kimi Code Docs",
          url: "https://www.kimi.com/coding",
          site: "kimi.com",
          time: "2026-01-01",
          snippet: "Coding endpoint docs",
        },
      ],
    });
  });

  it("advertises spirit/provider scope and honors _meta['spirit/provider'].instanceId over MCP", async () => {
    let seenAuth: string | undefined;
    const { baseUrl } = await startServer(async (req, res) => {
      seenAuth = req.headers.authorization;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ search_results: [] }));
    });

    const accessor = {
      async listInstances() {
        return [
          { instanceId: "kimi-primary", provider: "kimi-code", config: { baseUrl } },
          { instanceId: "kimi-secondary", provider: "kimi-code", config: { baseUrl } },
        ];
      },
      async getInstanceConfig() {
        return { baseUrl };
      },
      async getCredential(instanceId: string) {
        return instanceId === "kimi-secondary" ? "sk-kimi-secondary" : "sk-kimi-primary";
      },
    };
    const mcpServer = createKimiCodeSearchMcpServer({ providerInstances: accessor });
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
        provider: "kimi-code",
      });
      transport.onmessage?.({ jsonrpc: "2.0", method: "notifications/initialized" });

      const listed = await rpc(2, "tools/list");
      const tools = (listed.result as { tools: Array<Record<string, unknown>> }).tools;
      assert.deepEqual(tools[0]?.["_meta"], { "spirit/provider": { provider: "kimi-code" } });

      await rpc(3, "tools/call", {
        name: "web_search",
        arguments: { query: "test" },
        _meta: { "spirit/provider": { instanceId: "kimi-secondary" } },
      });
      assert.equal(seenAuth, "Bearer sk-kimi-secondary");

      await executeKimiCodeWebSearch(
        { query: "test" },
        { providerInstances: accessor, instanceId: "   " },
      );
      assert.equal(seenAuth, "Bearer sk-kimi-primary");

      await executeKimiCodeWebSearch(
        { query: "test" },
        { providerInstances: accessor, instanceId: " kimi-secondary " },
      );
      assert.equal(seenAuth, "Bearer sk-kimi-secondary");

      await assert.rejects(
        () =>
          executeKimiCodeWebSearch(
            { query: "test" },
            { providerInstances: accessor, instanceId: "missing-instance" },
          ),
        /Kimi Code instance "missing-instance" does not have an API key configured\./,
      );

      await assert.rejects(
        () =>
          executeKimiCodeWebSearch(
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
        /No Kimi Code instance with an API key is configured\./,
      );
    } finally {
      await mcpServer.close();
    }
  });

  it("uploads video assets without explicit part.mimeType and emits ms:// video_url without fetching ms://", async () => {
    const capturedChatBodies: Array<Record<string, unknown>> = [];
    let uploadCount = 0;

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rawBody = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/coding/v1/files" && req.method === "POST") {
        uploadCount += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "kc_vid_e2e" }));
        return;
      }

      if (req.url === "/coding/v1/chat/completions" && req.method === "POST") {
        capturedChatBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-kc-vid",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Saw video." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-kc-vid",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const ctx = createTestContext(
      { site: "intl", baseUrl },
      { apiKey: "sk-kimi-vid" },
      {
        "vid-e2e": {
          bytes: new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]),
          mimeType: "video/mp4",
          filename: "clip.mp4",
        },
      },
    );

    const instance = await activate().providers[KIMI_CODE_PROVIDER_ID].createInstance(ctx);
    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "kimi-for-coding", profile: undefined },
      knobs: {},
      system: [],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Describe this clip" },
            // Omit part.mimeType so MIME resolution relies on ctx.assets.read().mimeType
            { type: "video", asset: { id: "vid-e2e", mimeType: "video/mp4" } },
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
    );
    assert.equal(uploadCount, 1);
    const messages = capturedChatBodies[0]?.messages as Array<{
      role: string;
      content: Array<{ type: string; video_url?: { url: string } }>;
    }>;
    const videoPart = messages
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .find((part) => part.type === "video_url");
    assert.deepEqual(videoPart, {
      type: "video_url",
      video_url: { url: "ms://kc_vid_e2e" },
    });
  });
});
