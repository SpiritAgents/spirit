import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import { parseMeituanModelDetailPayload } from "./catalog.js";
import { activate, MEITUAN_PROVIDER_ID } from "./extension.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "longcat-test-key" },
): ProviderInstanceContext {
  return {
    instanceId: "meituan",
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

describe("meituan provider extension", () => {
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
    return { baseUrl: `http://127.0.0.1:${port}/openai/v1` };
  }

  it("injects thinking toggle on Chat Completions and fetches per-model /models/{id} details", async () => {
    const chatBodies: Array<Record<string, unknown>> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rawBody = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/openai/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ id: "LongCat-Flash-Thinking" }, { id: "LongCat-Flash-Chat" }],
          }),
        );
        return;
      }

      if (req.url === "/openai/v1/models/LongCat-Flash-Thinking" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: "LongCat-Flash-Thinking",
            name: "LongCat Flash Thinking",
            context_length: 128000,
            architecture: {
              input_modalities: ["text", "image"],
              output_modalities: ["text"],
            },
            supported_parameters: ["thinking", "temperature"],
            pricing: { prompt: "0.2", completion: "0.8" },
          }),
        );
        return;
      }

      if (req.url === "/openai/v1/models/LongCat-Flash-Chat" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: "LongCat-Flash-Chat",
            name: "LongCat Flash Chat",
            context_length: 128000,
          }),
        );
        return;
      }

      if (req.url === "/openai/v1/chat/completions" && req.method === "POST") {
        chatBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        const chunk1 = {
          id: "chatcmpl-mt-1",
          object: "chat.completion.chunk",
          created: 1700000000,
          model: "LongCat-Flash-Thinking",
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "LongCat reply." },
              finish_reason: null,
            },
          ],
        };
        const chunk2 = {
          id: "chatcmpl-mt-1",
          object: "chat.completion.chunk",
          created: 1700000000,
          model: "LongCat-Flash-Thinking",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 },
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

    const instance = await activate().providers[MEITUAN_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl }),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 2);
    const thinkingModel = models.find((m) => m.name === "LongCat-Flash-Thinking");
    assert.equal(thinkingModel?.contextLength, 128000);
    assert.ok(thinkingModel?.capabilities.includes("image"));
    assert.deepEqual(thinkingModel?.thinking, { switchable: true });

    await instance.testConnection!(new AbortController().signal);

    const eventsOn: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "LongCat-Flash-Thinking", profile: undefined },
      knobs: { thinking: true },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Think" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      eventsOn.push(event);
    }

    for await (const _event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "LongCat-Flash-Thinking", profile: undefined },
      knobs: { thinking: false },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Fast" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      // consume
    }

    assert.deepEqual(chatBodies[0]?.thinking, { type: "enabled" });
    assert.deepEqual(chatBodies[1]?.thinking, { type: "disabled" });

    const text = eventsOn
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "LongCat reply.");
  });

  it("parses Meituan detail payloads", () => {
    const detail = parseMeituanModelDetailPayload({
      id: "LongCat-Image",
      name: "LongCat Image",
      architecture: { output_modalities: ["image"] },
      pricing: { prompt: "1.0", completion: "2.0" },
    });
    assert.deepEqual(detail?.capabilities, ["imageGeneration"]);
    assert.deepEqual(detail?.pricing, {
      inputPerTokenUsd: "0.000001",
      outputPerTokenUsd: "0.000002",
    });
  });

  it("ships a valid manifest and complete locales without removed fields", () => {
    const rootDir = join(import.meta.dirname, "..");
    const manifest = JSON.parse(readFileSync(join(rootDir, "spirit-extension.json"), "utf8")) as {
      manifest: {
        contributes: {
          providers: Array<{
            configSchema: { properties: Record<string, unknown>; required?: string[] };
            connectForm: { fields: Array<{ key: string }> };
          }>;
        };
      };
    };
    const provider = manifest.manifest.contributes.providers[0]!;
    assert.equal("protocol" in provider.configSchema.properties, false);
    assert.equal(provider.configSchema.required, undefined);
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
});
