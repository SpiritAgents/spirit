import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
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

  it("ships a valid manifest and complete locales without removed fields", () => {
    const rootDir = join(import.meta.dirname, "..");
    const manifest = JSON.parse(readFileSync(join(rootDir, "spirit-extension.json"), "utf8")) as {
      manifest: {
        contributes: {
          providers: Array<{
            configSchema: { properties: Record<string, unknown> };
            connectForm: { fields: Array<{ key: string }> };
          }>;
        };
      };
    };
    const provider = manifest.manifest.contributes.providers[0]!;
    assert.equal("protocol" in provider.configSchema.properties, false);
    assert.deepEqual(
      provider.connectForm.fields.map((f) => f.key),
      ["apiKey"],
    );

    const localesDir = join(rootDir, "locales");
    const localeFiles = readdirSync(localesDir).filter((f) => f.endsWith(".json"));
    assert.equal(localeFiles.length, 10);
    for (const file of localeFiles) {
      const locale = JSON.parse(readFileSync(join(localesDir, file), "utf8")) as {
        provider: { fields: Record<string, unknown> };
      };
      assert.deepEqual(Object.keys(locale.provider.fields), ["apiKey"]);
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
