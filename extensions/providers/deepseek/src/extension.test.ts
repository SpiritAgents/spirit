import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import { activate, DEEPSEEK_PROVIDER_ID, parseDeepSeekCatalogPayload } from "./extension.js";
import {
  createDeepSeekSearchMcpServer,
  DEEPSEEK_SEARCH_MCP_SERVER_NAME,
  executeDeepSeekWebSearch,
} from "./mcp-search.js";
import { DEEPSEEK_OPENAI_CHAT_BASE_URL, resolveDeepSeekBaseUrl } from "./endpoints.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "sk-deepseek-test" },
): ProviderInstanceContext {
  return {
    instanceId: "deepseek",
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

describe("deepseek provider extension", () => {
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

  it("resolves default base URL and parses DeepSeek catalog including vision exp model", () => {
    assert.equal(resolveDeepSeekBaseUrl({}), DEEPSEEK_OPENAI_CHAT_BASE_URL);

    const profiles = parseDeepSeekCatalogPayload({
      data: [{ id: "deepseek-chat" }, { id: "deepseek-v4-flash-vision-exp" }],
    });
    const chat = profiles.find((p) => p.name === "deepseek-chat");
    assert.ok(chat);
    assert.ok(chat.capabilities.includes("languageModel"));

    const vision = profiles.find((p) => p.name === "deepseek-v4-flash-vision-exp");
    assert.ok(vision);
    assert.ok(vision.capabilities.includes("image"));
  });

  it("streams chat completions and lists models", async () => {
    const { baseUrl } = await startServer(async (req, res) => {
      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "deepseek-chat" }] }));
        return;
      }
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-ds-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "DeepSeek ready." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-ds-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const ctx = createTestContext({ baseUrl });
    const instance = await activate().providers[DEEPSEEK_PROVIDER_ID].createInstance(ctx);
    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.name, "deepseek-chat");

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "deepseek-chat", profile: undefined },
      knobs: {},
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
    assert.equal(text, "DeepSeek ready.");
  });

  it("exposes deepseek-search MCP server calling POST /tools/search", async () => {
    let seenBody: Record<string, unknown> | undefined;
    let seenAuth: string | undefined;
    const { baseUrl } = await startServer(async (req, res) => {
      if (req.url === "/v1/tools/search" && req.method === "POST") {
        seenAuth = req.headers.authorization;
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        seenBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            results: [{ title: "DeepSeek API", url: "https://api-docs.deepseek.com" }],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const ext = activate();
    assert.equal(typeof ext.mcpServers[DEEPSEEK_SEARCH_MCP_SERVER_NAME], "function");

    const accessor = {
      async listInstances() {
        return [{ instanceId: "deepseek", provider: "deepseek", config: { baseUrl } }];
      },
      async getInstanceConfig() {
        return { baseUrl };
      },
      async getCredential() {
        return "sk-ds-search";
      },
    };
    assert.ok(createDeepSeekSearchMcpServer({ providerInstances: accessor }));
    const out = await executeDeepSeekWebSearch(
      {
        query: "DeepSeek models",
        max_results: 5,
        ori_question: "What models does DeepSeek offer?",
        need_content: true,
      },
      { providerInstances: accessor },
    );

    assert.equal(seenAuth, "Bearer sk-ds-search");
    assert.deepEqual(seenBody, {
      query: "DeepSeek models",
      count: 5,
      ori_question: "What models does DeepSeek offer?",
      need_content: true,
    });
    assert.deepEqual(out.structuredContent, {
      results: [{ title: "DeepSeek API", url: "https://api-docs.deepseek.com" }],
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
          { instanceId: "deepseek-primary", provider: "deepseek", config: { baseUrl } },
          { instanceId: "deepseek-secondary", provider: "deepseek", config: { baseUrl } },
        ];
      },
      async getInstanceConfig() {
        return { baseUrl };
      },
      async getCredential(instanceId: string) {
        return instanceId === "deepseek-secondary" ? "sk-ds-secondary" : "sk-ds-primary";
      },
    };
    const mcpServer = createDeepSeekSearchMcpServer({ providerInstances: accessor });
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
        provider: "deepseek",
      });
      transport.onmessage?.({ jsonrpc: "2.0", method: "notifications/initialized" });

      const listed = await rpc(2, "tools/list");
      const tools = (listed.result as { tools: Array<Record<string, unknown>> }).tools;
      assert.deepEqual(tools[0]?.["_meta"], { "spirit/provider": { provider: "deepseek" } });

      await rpc(3, "tools/call", {
        name: "web_search",
        arguments: { query: "test" },
        _meta: { "spirit/provider": { instanceId: "deepseek-secondary" } },
      });
      assert.equal(seenAuth, "Bearer sk-ds-secondary");

      await executeDeepSeekWebSearch(
        { query: "test" },
        { providerInstances: accessor, instanceId: "   " },
      );
      assert.equal(seenAuth, "Bearer sk-ds-primary");

      await executeDeepSeekWebSearch(
        { query: "test" },
        { providerInstances: accessor, instanceId: " deepseek-secondary " },
      );
      assert.equal(seenAuth, "Bearer sk-ds-secondary");

      await assert.rejects(
        () =>
          executeDeepSeekWebSearch(
            { query: "test" },
            { providerInstances: accessor, instanceId: "missing-instance" },
          ),
        /DeepSeek instance "missing-instance" does not have an API key configured\./,
      );

      await assert.rejects(
        () =>
          executeDeepSeekWebSearch(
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
        /No DeepSeek instance with an API key is configured\./,
      );
    } finally {
      await mcpServer.close();
    }
  });

  it("injects thinking enabled/disabled for DeepSeek V4 and disables thinking without reasoning_effort on code-completion", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      capturedBodies.push(
        JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
      );
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-ds-think",
          object: "chat.completion.chunk",
          choices: [
            { index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" },
          ],
        })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    });

    const instance = await activate().providers[DEEPSEEK_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl }),
    );

    const runTurn = async (
      purpose: "agent" | "code-completion",
      modelName: string,
      knobs: { thinking?: boolean; effort?: "high" | "max" },
    ) => {
      for await (const _ of instance.chat!.streamTurn({
        purpose,
        model: { name: modelName, profile: undefined },
        knobs,
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        tools: [],
        signal: new AbortController().signal,
      })) {
        // drain
      }
    };

    await runTurn("agent", "deepseek-v4-pro", { thinking: true, effort: "max" });
    await runTurn("agent", "deepseek-v4-pro", { thinking: false, effort: "high" });
    await runTurn("code-completion", "deepseek-v4-pro", {});
    await runTurn("code-completion", "deepseek-chat", {});

    assert.deepEqual(capturedBodies[0]?.thinking, { type: "enabled" });
    assert.equal(capturedBodies[0]?.reasoning_effort, "max");

    assert.deepEqual(capturedBodies[1]?.thinking, { type: "disabled" });
    assert.equal("reasoning_effort" in (capturedBodies[1] ?? {}), false);

    assert.deepEqual(capturedBodies[2]?.thinking, { type: "disabled" });
    assert.equal("reasoning_effort" in (capturedBodies[2] ?? {}), false);

    assert.equal("thinking" in (capturedBodies[3] ?? {}), false);
    assert.equal("reasoning_effort" in (capturedBodies[3] ?? {}), false);
  });
});
