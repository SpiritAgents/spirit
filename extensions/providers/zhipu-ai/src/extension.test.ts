import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import { activate, parseZhipuAiCatalogPayload, ZHIPU_AI_PROVIDER_ID } from "./extension.js";
import {
  createZhipuAiSearchMcpServer,
  executeZhipuAiWebSearch,
  ZHIPU_AI_SEARCH_MCP_SERVER_NAME,
} from "./mcp-search.js";
import {
  migrateLegacyZhipuAiConfig,
  resolveZhipuAiBaseUrl,
  ZHIPU_AI_CODING_PLAN_BASE_URL,
  ZHIPU_AI_STANDARD_BASE_URL,
} from "./migrate.js";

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

    assert.deepEqual(
      migrateLegacyZhipuAiConfig({ id: "zhipu-ai", apiBase: ZHIPU_AI_CODING_PLAN_BASE_URL }),
      { config: { billingPlan: "glm-coding-plan" } },
    );
  });
});
