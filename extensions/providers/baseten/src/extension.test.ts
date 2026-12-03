import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import { activate, BASETEN_PROVIDER_ID, parseBasetenCatalogPayload } from "./extension.js";
import { migrateLegacyBasetenConfig } from "./migrate.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "baseten-test-key" },
): ProviderInstanceContext {
  return {
    instanceId: "baseten",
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

describe("baseten provider extension", () => {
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

  it("lists Baseten chat models with pricing/efforts and streams chat completions", async () => {
    const { baseUrl } = await startServer((req, res) => {
      if (req.url === "/v1/models" && req.method === "GET") {
        assert.equal(req.headers.authorization, "Bearer baseten-live");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                id: "example/reasoning-chat",
                object: "model",
                type: "chat",
                name: "Example Reasoning Chat",
                context_length: 131072,
                max_completion_tokens: 16384,
                supported_features: ["reasoning", "vision"],
                pricing: { prompt: 2, completion: "6" },
              },
              {
                id: "example/embedding",
                object: "model",
                type: "embedding",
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
            id: "chatcmpl-bt-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Baseten ready." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-bt-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[BASETEN_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl }, { apiKey: "baseten-live" }),
    );

    await instance.testConnection!(new AbortController().signal);
    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.name, "example/reasoning-chat");
    assert.equal(models[0]?.displayName, "Example Reasoning Chat");
    assert.equal(models[0]?.contextLength, 131072);
    assert.equal(models[0]?.outputLimit, 16384);
    assert.deepEqual(models[0]?.effort, { values: ["low", "medium", "high"] });
    assert.deepEqual(models[0]?.pricing, {
      inputPerTokenUsd: "0.000002",
      outputPerTokenUsd: "0.000006",
    });

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "example/reasoning-chat", profile: undefined },
      knobs: { effort: "high" },
      system: ["Be brief."],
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
    assert.equal(text, "Baseten ready.");
  });

  it("parses Baseten catalog payloads and migrates legacy config", () => {
    const models = parseBasetenCatalogPayload([
      { id: "org/kimi-k3-preview", supported_features: ["reasoning_effort"] },
      { id: "org/non-model", object: "checkpoint" },
    ]);
    assert.equal(models.length, 1);
    assert.deepEqual(models[0]?.effort, { values: ["low", "high", "max"] });

    const migrated = migrateLegacyBasetenConfig({
      id: "baseten",
      apiBase: "https://inference.baseten.co/v1/",
      headers: { "X-Team": "alpha" },
    });
    assert.deepEqual(migrated, {
      config: { baseUrl: "https://inference.baseten.co/v1" },
      unmappedFields: ["headers"],
    });
  });
});
