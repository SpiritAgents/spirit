import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import {
  resolveZhipuAiBaseUrl,
  ZHIPU_AI_CODING_PLAN_BASE_URL,
  ZHIPU_AI_STANDARD_BASE_URL,
} from "./endpoints.js";
import { activate, parseZhipuAiCatalogPayload, ZHIPU_AI_PROVIDER_ID } from "./extension.js";
import {
  createZhipuAiSearchMcpServer,
  executeZhipuAiWebSearch,
  ZHIPU_AI_SEARCH_MCP_SERVER_NAME,
} from "./mcp-search.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "zhipu-test-key" },
): ProviderInstanceContext {
  return {
    instanceId: "zhipu-ai",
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
      async save() {
        throw new Error("Unexpected asset save");
      },
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    signal: new AbortController().signal,
  };
}

describe("zhipu-ai provider extension", () => {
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
    return { baseUrl: `http://127.0.0.1:${port}/api/paas/v4` };
  }

  it("resolves billing plan URLs and parses catalog", () => {
    assert.equal(resolveZhipuAiBaseUrl({}), ZHIPU_AI_STANDARD_BASE_URL);
    assert.equal(
      resolveZhipuAiBaseUrl({ billingPlan: "glm-coding-plan" }),
      ZHIPU_AI_CODING_PLAN_BASE_URL,
    );

    const profiles = parseZhipuAiCatalogPayload({ data: [{ id: "glm-4.5" }] });
    assert.equal(profiles.length, 1);
    assert.equal(profiles[0]?.name, "glm-4.5");
  });

  it("streams chat completions and exposes zhipu-ai-search MCP with search_std", async () => {
    let seenBody: Record<string, unknown> | undefined;
    const { baseUrl } = await startServer(async (req, res) => {
      if (req.url === "/api/paas/v4/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-zhipu-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Zhipu ready." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-zhipu-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 9, completion_tokens: 3, total_tokens: 12 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }
      if (req.url === "/api/paas/v4/web_search" && req.method === "POST") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        seenBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            search_result: [
              {
                title: "BigModel Docs",
                link: "https://docs.bigmodel.cn",
                media: "bigmodel.cn",
                publish_date: "2026-01-03",
                content: "GLM API reference",
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const ctx = createTestContext({ baseUrl });
    const instance = await activate().providers[ZHIPU_AI_PROVIDER_ID].createInstance(ctx);
    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "glm-4.5", profile: undefined },
      knobs: {},
      system: ["Be helpful."],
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
    assert.equal(text, "Zhipu ready.");

    const ext = activate();
    assert.equal(typeof ext.mcpServers[ZHIPU_AI_SEARCH_MCP_SERVER_NAME], "function");
    const accessor = {
      async listInstances() {
        return [{ instanceId: "zhipu-ai", provider: "zhipu-ai", config: { baseUrl } }];
      },
      async getInstanceConfig() {
        return { baseUrl };
      },
      async getCredential() {
        return "zhipu-search-key";
      },
    };
    assert.ok(createZhipuAiSearchMcpServer({ providerInstances: accessor }));
    const out = await executeZhipuAiWebSearch(
      { query: "BigModel GLM", max_results: 8 },
      { providerInstances: accessor },
    );
    assert.deepEqual(seenBody, {
      search_engine: "search_std",
      search_intent: false,
      search_query: "BigModel GLM",
      count: 8,
    });
    assert.deepEqual(out.structuredContent, {
      results: [
        {
          title: "BigModel Docs",
          url: "https://docs.bigmodel.cn",
          site: "bigmodel.cn",
          time: "2026-01-03",
          content: "GLM API reference",
        },
      ],
    });
  });

  it("advertises spirit/provider scope and honors _meta['spirit/provider'].instanceId over MCP", async () => {
    let seenAuth: string | undefined;
    const { baseUrl } = await startServer(async (req, res) => {
      seenAuth = req.headers.authorization;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ search_result: [] }));
    });

    const accessor = {
      async listInstances() {
        return [
          { instanceId: "zhipu-primary", provider: "zhipu-ai", config: { baseUrl } },
          { instanceId: "zhipu-secondary", provider: "zhipu-ai", config: { baseUrl } },
        ];
      },
      async getInstanceConfig() {
        return { baseUrl };
      },
      async getCredential(instanceId: string) {
        return instanceId === "zhipu-secondary" ? "zhipu-secondary-key" : "zhipu-primary-key";
      },
    };
    const mcpServer = createZhipuAiSearchMcpServer({ providerInstances: accessor });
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
        provider: "zhipu-ai",
      });
      transport.onmessage?.({ jsonrpc: "2.0", method: "notifications/initialized" });

      const listed = await rpc(2, "tools/list");
      const tools = (listed.result as { tools: Array<Record<string, unknown>> }).tools;
      assert.deepEqual(tools[0]?.["_meta"], { "spirit/provider": { provider: "zhipu-ai" } });

      await rpc(3, "tools/call", {
        name: "web_search",
        arguments: { query: "test" },
        _meta: { "spirit/provider": { instanceId: "zhipu-secondary" } },
      });
      assert.equal(seenAuth, "Bearer zhipu-secondary-key");

      await executeZhipuAiWebSearch(
        { query: "test" },
        { providerInstances: accessor, instanceId: "   " },
      );
      assert.equal(seenAuth, "Bearer zhipu-primary-key");

      await executeZhipuAiWebSearch(
        { query: "test" },
        { providerInstances: accessor, instanceId: " zhipu-secondary " },
      );
      assert.equal(seenAuth, "Bearer zhipu-secondary-key");

      await assert.rejects(
        () =>
          executeZhipuAiWebSearch(
            { query: "test" },
            { providerInstances: accessor, instanceId: "missing-instance" },
          ),
        /Zhipu AI instance "missing-instance" does not have an API key configured\./,
      );

      await assert.rejects(
        () =>
          executeZhipuAiWebSearch(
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
        /No Zhipu AI instance with an API key is configured\./,
      );
    } finally {
      await mcpServer.close();
    }
  });

  it("injects thinking enabled/disabled and disables on code-completion for switchable GLM models", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      if (req.url === "/api/paas/v4/chat/completions" && req.method === "POST") {
        capturedBodies.push(
          JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
        );
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-zhipu-2",
            object: "chat.completion.chunk",
            choices: [
              { index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" },
            ],
            usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[ZHIPU_AI_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl }),
    );
    const runTurn = async (
      modelName: string,
      purpose: "agent" | "code-completion",
      thinking?: boolean,
    ) => {
      for await (const event of instance.chat!.streamTurn({
        purpose,
        model: { name: modelName, profile: undefined },
        knobs: thinking === undefined ? {} : { thinking },
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
        tools: [],
        signal: new AbortController().signal,
      })) {
        assert.notEqual(event.type, "error");
      }
    };

    await runTurn("glm-4.5", "agent", true);
    await runTurn("glm-4.5", "agent", false);
    await runTurn("glm-4.5", "code-completion");
    await runTurn("glm-4", "code-completion");

    assert.deepEqual(capturedBodies[0]?.thinking, { type: "enabled" });
    assert.deepEqual(capturedBodies[1]?.thinking, { type: "disabled" });
    assert.deepEqual(capturedBodies[2]?.thinking, { type: "disabled" });
    assert.equal(capturedBodies[3]?.thinking, undefined);
  });
});
