import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import {
  resolveZAiBaseUrl,
  Z_AI_CODING_PLAN_BASE_URL,
  Z_AI_STANDARD_BASE_URL,
} from "./endpoints.js";
import { activate, parseZAiCatalogPayload, Z_AI_PROVIDER_ID } from "./extension.js";
import {
  createZAiSearchMcpServer,
  executeZAiWebSearch,
  Z_AI_SEARCH_MCP_SERVER_NAME,
} from "./mcp-search.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "zai-test-key" },
): ProviderInstanceContext {
  return {
    instanceId: "z-ai",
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

describe("z-ai provider extension", () => {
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
    assert.equal(resolveZAiBaseUrl({}), Z_AI_STANDARD_BASE_URL);
    assert.equal(resolveZAiBaseUrl({ billingPlan: "glm-coding-plan" }), Z_AI_CODING_PLAN_BASE_URL);

    const profiles = parseZAiCatalogPayload({ data: [{ id: "glm-4.5" }] });
    assert.equal(profiles.length, 1);
    assert.equal(profiles[0]?.name, "glm-4.5");
  });

  it("streams chat completions and exposes z-ai-search MCP with search-prime", async () => {
    let seenBody: Record<string, unknown> | undefined;
    const { baseUrl } = await startServer(async (req, res) => {
      if (req.url === "/api/paas/v4/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-zai-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Z.ai ready." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-zai-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 },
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
                title: "Z.ai Docs",
                link: "https://docs.z.ai",
                media: "z.ai",
                publish_date: "2026-01-02",
                content: "GLM API documentation",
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
    const instance = await activate().providers[Z_AI_PROVIDER_ID].createInstance(ctx);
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
    assert.equal(text, "Z.ai ready.");

    const ext = activate();
    assert.equal(typeof ext.mcpServers[Z_AI_SEARCH_MCP_SERVER_NAME], "function");
    const accessor = {
      async listInstances() {
        return [{ instanceId: "z-ai", provider: "z-ai", config: { baseUrl } }];
      },
      async getInstanceConfig() {
        return { baseUrl };
      },
      async getCredential() {
        return "zai-search-key";
      },
    };
    assert.ok(createZAiSearchMcpServer({ providerInstances: accessor }));
    const out = await executeZAiWebSearch(
      { query: "GLM Coding Plan", max_results: 6 },
      { providerInstances: accessor },
    );
    assert.deepEqual(seenBody, {
      search_engine: "search-prime",
      search_query: "GLM Coding Plan",
      count: 6,
    });
    assert.deepEqual(out.structuredContent, {
      results: [
        {
          title: "Z.ai Docs",
          url: "https://docs.z.ai",
          site: "z.ai",
          time: "2026-01-02",
          content: "GLM API documentation",
        },
      ],
    });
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
            id: "chatcmpl-zai-2",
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

    const instance = await activate().providers[Z_AI_PROVIDER_ID].createInstance(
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
