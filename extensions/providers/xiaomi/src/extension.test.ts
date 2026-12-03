import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import { activate, parseXiaomiCatalogPayload, XIAOMI_PROVIDER_ID } from "./extension.js";
import { DEFAULT_XIAOMI_ANTHROPIC_BASE_URL, migrateLegacyXiaomiConfig } from "./migrate.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "mimo-test-key" },
): ProviderInstanceContext {
  return {
    instanceId: "xiaomi",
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

describe("xiaomi provider extension", () => {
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

  it("streams Chat Completions, lists Xiaomi models with multimodal allowlist, and tests connection", async () => {
    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));

      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ id: "mimo-v2-omni" }, { id: "mimo-v2-flash" }],
          }),
        );
        return;
      }

      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const chunk1 = {
          id: "chatcmpl-xm-1",
          object: "chat.completion.chunk",
          created: 1700000000,
          model: "mimo-v2-omni",
          choices: [
            { index: 0, delta: { role: "assistant", content: "MiMo reply." }, finish_reason: null },
          ],
        };
        const chunk2 = {
          id: "chatcmpl-xm-1",
          object: "chat.completion.chunk",
          created: 1700000000,
          model: "mimo-v2-omni",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 },
        };
        res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
        res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[XIAOMI_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "openai-chat", baseUrl }),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    const omni = models.find((m) => m.name === "mimo-v2-omni");
    const flash = models.find((m) => m.name === "mimo-v2-flash");
    assert.ok(omni?.capabilities.includes("image"));
    assert.ok(omni?.capabilities.includes("video"));
    assert.ok(flash?.capabilities.includes("languageModel"));
    assert.equal(flash?.capabilities.includes("image"), false);

    await instance.testConnection!(new AbortController().signal);

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "mimo-v2-omni", profile: undefined },
      knobs: {},
      system: [],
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
    assert.equal(text, "MiMo reply.");
  });

  it("streams OpenAI Responses and migrates legacy Xiaomi configs", async () => {
    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));

      if (req.url === "/v1/responses" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events = [
          {
            type: "response.created",
            response: { id: "resp_xm_1", created_at: 1700000000, model: "mimo-v2.5" },
          },
          {
            type: "response.output_item.added",
            output_index: 0,
            item: { id: "msg_1", type: "message", role: "assistant", content: [] },
          },
          {
            type: "response.output_text.delta",
            item_id: "msg_1",
            output_index: 0,
            content_index: 0,
            delta: "MiMo Responses.",
          },
          {
            type: "response.completed",
            response: {
              id: "resp_xm_1",
              status: "completed",
              usage: { input_tokens: 6, output_tokens: 3, total_tokens: 9 },
            },
          },
        ];
        for (const ev of events) {
          res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
        }
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[XIAOMI_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "openai-responses", baseUrl }),
    );
    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "mimo-v2.5", profile: undefined },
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
    assert.equal(text, "MiMo Responses.");

    const parsed = parseXiaomiCatalogPayload({ data: [{ id: "mimo-v2.5" }] });
    assert.ok(parsed[0]?.capabilities.includes("image"));
    assert.ok(parsed[0]?.capabilities.includes("video"));

    const migrated = migrateLegacyXiaomiConfig({
      id: "xiaomi",
      apiBase: DEFAULT_XIAOMI_ANTHROPIC_BASE_URL,
      transportKind: "anthropic",
      options: { maxInlineMediaBytes: 52428800, reasoningSummary: true },
    });
    assert.deepEqual(migrated, {
      config: { protocol: "anthropic" },
    });
  });
});
