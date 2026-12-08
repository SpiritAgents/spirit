import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import {
  activate,
  MOONSHOT_PROVIDER_ID,
  moonshotSupportedReasoningEfforts,
  parseMoonshotCatalogPayload,
} from "./extension.js";
import { uploadMoonshotAsset } from "./file-upload.js";
import {
  createMoonshotSearchMcpServer,
  executeMoonshotWebSearch,
  MOONSHOT_SEARCH_MCP_SERVER_NAME,
} from "./mcp-search.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "sk-moonshot-test" },
  assetBytes: Record<string, { bytes: Uint8Array; mimeType: string; filename?: string }> = {},
): ProviderInstanceContext {
  return {
    instanceId: "moonshot-ai",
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

describe("moonshot-ai provider extension", () => {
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

  it("parses Moonshot catalog with modalities, context length, and model-knowledge rules", async () => {
    const profiles = parseMoonshotCatalogPayload({
      data: [
        {
          id: "kimi-k2.6",
          supports_image_in: true,
          supports_video_in: true,
          supports_reasoning: true,
          context_length: 262144,
        },
        {
          id: "kimi-k3",
          supports_image_in: true,
          supports_reasoning: true,
          context_length: 262144,
        },
      ],
    });

    const k26 = profiles.find((p) => p.name === "kimi-k2.6");
    assert.ok(k26);
    assert.deepEqual(k26.capabilities, ["languageModel", "image", "video"]);
    assert.equal(k26.contextLength, 262144);
    assert.deepEqual(k26.thinking, { switchable: true });
    assert.equal(k26.effort, undefined);

    const k3 = profiles.find((p) => p.name === "kimi-k3");
    assert.ok(k3);
    assert.deepEqual(k3.effort?.values, ["low", "high", "max"]);
    assert.deepEqual(moonshotSupportedReasoningEfforts(true, "future-moonshot"), [
      "low",
      "high",
      "max",
    ]);
  });

  it("clears invalid reasoningEffort on code-completion/medium effort and preserves video mimeType", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/v1/files" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "file_vid_99" }));
        return;
      }

      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        capturedBodies.push(JSON.parse(body) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-ms-2",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "ok" } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-ms-2",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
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
      { apiKey: "sk-ms-key" },
      {
        "vid-no-part-mime": {
          bytes: new Uint8Array([1, 2, 3, 4]),
          mimeType: "video/mp4",
          filename: "clip.mp4",
        },
      },
    );
    const instance = await activate().providers[MOONSHOT_PROVIDER_ID].createInstance(ctx);

    const runTurn = async (
      request: Parameters<NonNullable<typeof instance.chat>["streamTurn"]>[0],
    ) => {
      const events: ProviderStreamEvent[] = [];
      for await (const event of instance.chat!.streamTurn(request)) {
        events.push(event);
      }
      assert.equal(
        events.some((e) => e.type === "error"),
        false,
        `Unexpected stream error: ${JSON.stringify(events)}`,
      );
    };

    // code-completion must clear reasoningEffort even when profile lists "none"
    await runTurn({
      purpose: "code-completion",
      model: {
        name: "kimi-k2.6",
        profile: {
          name: "kimi-k2.6",
          source: "catalog",
          capabilities: ["languageModel"],
          effort: { values: ["none", "low", "high"] },
        },
      },
      knobs: { effort: "high" },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "complete" }] }],
      tools: [],
      signal: new AbortController().signal,
    });
    assert.deepEqual(capturedBodies[0]?.thinking, { type: "disabled" });
    assert.equal(capturedBodies[0]?.reasoning_effort, undefined);

    // Non-low|high|max effort must be cleared instead of throwing AI_InvalidArgumentError
    await runTurn({
      purpose: "agent",
      model: { name: "kimi-k3", profile: undefined },
      knobs: { effort: "medium" },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    });
    assert.equal(capturedBodies[1]?.reasoning_effort, undefined);

    // Valid effort ("high") + video asset without part.mimeType must succeed cleanly
    await runTurn({
      purpose: "agent",
      model: { name: "kimi-k3", profile: undefined },
      knobs: { effort: "high" },
      system: [],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Describe video" },
            { type: "video", asset: { id: "vid-no-part-mime" } },
          ],
        },
      ],
      tools: [],
      signal: new AbortController().signal,
    });
    assert.equal(capturedBodies[2]?.reasoning_effort, "high");
    const wireMessages = capturedBodies[2]?.messages as Array<{
      content?: Array<{ type?: string; video_url?: { url?: string } }>;
    }>;
    const videoPart = wireMessages
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .find((p) => p.type === "video_url");
    assert.equal(videoPart?.video_url?.url, "ms://file_vid_99");
  });

  it("uploads video assets strictly via ctx.assets.read and streams chat via @ai-sdk/moonshotai", async () => {
    let uploadedBody = "";
    let uploadedAuth = "";
    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/v1/files" && req.method === "POST") {
        uploadedAuth = String(req.headers.authorization ?? "");
        uploadedBody = body;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "file_vid_42" }));
        return;
      }

      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-ms-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Kimi ready." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-ms-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 15, completion_tokens: 4, total_tokens: 19 },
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
      { apiKey: "sk-ms-key" },
      {
        "vid-1": {
          bytes: new Uint8Array([1, 2, 3, 4]),
          mimeType: "video/mp4",
          filename: "clip.mp4",
        },
      },
    );

    const uri = await uploadMoonshotAsset({ id: "vid-1", mimeType: "video/mp4" }, "video", {
      baseUrl,
      apiKey: "sk-ms-key",
      fetch: ctx.fetch,
      assets: ctx.assets,
      signal: new AbortController().signal,
    });
    assert.equal(uri, "ms://file_vid_42");
    assert.equal(uploadedAuth, "Bearer sk-ms-key");
    assert.match(uploadedBody, /name="purpose"\r\n\r\nvideo/);
    assert.match(uploadedBody, /filename="clip\.mp4"/);

    const instance = await activate().providers[MOONSHOT_PROVIDER_ID].createInstance(ctx);
    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "kimi-k2.6", profile: undefined },
      knobs: { thinking: true },
      system: ["Be helpful."],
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
    assert.equal(text, "Kimi ready.");
  });

  it("exposes moonshot-search MCP server calling /tools/search_pro with providerInstances credentials", async () => {
    let seenBody: Record<string, unknown> | undefined;
    let seenAuth: string | undefined;
    const { baseUrl } = await startServer(async (req, res) => {
      if (req.url === "/v1/tools/search_pro" && req.method === "POST") {
        seenAuth = req.headers.authorization;
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        seenBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            results: [{ title: "Spirit Docs", url: "https://spirit.dev" }],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const ext = activate();
    assert.equal(typeof ext.mcpServers[MOONSHOT_SEARCH_MCP_SERVER_NAME], "function");

    const accessor = {
      async listInstances() {
        return [
          {
            instanceId: "moonshot-ai",
            provider: "moonshot-ai",
            config: { site: "intl", baseUrl },
          },
        ];
      },
      async getInstanceConfig() {
        return { site: "intl", baseUrl };
      },
      async getCredential() {
        return "sk-ms-search";
      },
    };
    const server = createMoonshotSearchMcpServer({ providerInstances: accessor });
    assert.ok(server);
    const out = await executeMoonshotWebSearch(
      { query: "Spirit provider extensions", max_results: 3 },
      { providerInstances: accessor },
    );

    assert.equal(seenAuth, "Bearer sk-ms-search");
    assert.deepEqual(seenBody, { text_query: "Spirit provider extensions", limit: 3 });
    assert.deepEqual(out.structuredContent, {
      results: [{ title: "Spirit Docs", url: "https://spirit.dev" }],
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
          { instanceId: "moonshot-primary", provider: "moonshot-ai", config: { baseUrl } },
          { instanceId: "moonshot-secondary", provider: "moonshot-ai", config: { baseUrl } },
        ];
      },
      async getInstanceConfig() {
        return { baseUrl };
      },
      async getCredential(instanceId: string) {
        return instanceId === "moonshot-secondary" ? "sk-ms-secondary" : "sk-ms-primary";
      },
    };
    const mcpServer = createMoonshotSearchMcpServer({ providerInstances: accessor });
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
        provider: "moonshot-ai",
      });
      transport.onmessage?.({ jsonrpc: "2.0", method: "notifications/initialized" });

      const listed = await rpc(2, "tools/list");
      const tools = (listed.result as { tools: Array<Record<string, unknown>> }).tools;
      assert.deepEqual(tools[0]?.["_meta"], { "spirit/provider": { provider: "moonshot-ai" } });

      await rpc(3, "tools/call", {
        name: "web_search",
        arguments: { query: "test" },
        _meta: { "spirit/provider": { instanceId: "moonshot-secondary" } },
      });
      assert.equal(seenAuth, "Bearer sk-ms-secondary");

      await executeMoonshotWebSearch(
        { query: "test" },
        { providerInstances: accessor, instanceId: "   " },
      );
      assert.equal(seenAuth, "Bearer sk-ms-primary");

      await executeMoonshotWebSearch(
        { query: "test" },
        { providerInstances: accessor, instanceId: " moonshot-secondary " },
      );
      assert.equal(seenAuth, "Bearer sk-ms-secondary");

      await assert.rejects(
        () =>
          executeMoonshotWebSearch(
            { query: "test" },
            { providerInstances: accessor, instanceId: "missing-instance" },
          ),
        /Moonshot AI instance "missing-instance" does not have an API key configured\./,
      );

      await assert.rejects(
        () =>
          executeMoonshotWebSearch(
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
        /No Moonshot AI instance with an API key is configured\./,
      );
    } finally {
      await mcpServer.close();
    }
  });
});
