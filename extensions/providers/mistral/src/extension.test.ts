import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import { activate, MISTRAL_PROVIDER_ID, parseMistralCatalogPayload } from "./extension.js";
import { migrateLegacyMistralConfig } from "./migrate.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "mistral-test-key" },
): ProviderInstanceContext {
  return {
    instanceId: "mistral",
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

describe("mistral provider extension", () => {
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

  it("filters chat-capable Mistral models and streams completions", async () => {
    const { baseUrl } = await startServer((req, res) => {
      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                id: "mistral-large-latest",
                name: "Mistral Large",
                max_context_length: 131072,
                capabilities: { completion_chat: true, vision: true },
              },
              {
                id: "mistral-embed",
                capabilities: { completion_chat: false },
              },
            ],
          }),
        );
        return;
      }

      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-mi-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Bonjour." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-mi-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[MISTRAL_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl }, { apiKey: "mistral-live" }),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.name, "mistral-large-latest");
    assert.equal(models[0]?.displayName, "Mistral Large");
    assert.equal(models[0]?.contextLength, 131072);
    assert.ok(models[0]?.capabilities.includes("image"));

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "mistral-large-latest", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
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
    assert.equal(text, "Bonjour.");
  });

  it("ignores non-chat entries and migrates legacy Mistral config", () => {
    assert.deepEqual(parseMistralCatalogPayload({ data: [{ id: "no-caps" }] }), []);
    const migrated = migrateLegacyMistralConfig({
      id: "mistral",
      apiBase: "https://api.mistral.ai/v1",
    });
    assert.deepEqual(migrated, { config: { baseUrl: "https://api.mistral.ai/v1" } });
  });
});
