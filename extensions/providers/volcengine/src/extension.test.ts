import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type {
  ProviderAssetRef,
  ProviderInstanceContext,
  ProviderStreamEvent,
} from "@spiritagent/provider";

import { activate, VOLCENGINE_PROVIDER_ID } from "./extension.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "ark-test-key" },
  savedAssets: Array<{ bytes: Uint8Array; mimeType: string; ref: ProviderAssetRef }> = [],
): ProviderInstanceContext {
  return {
    instanceId: "volcengine",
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
      async save(data, mimeType) {
        const ref: ProviderAssetRef = {
          id: `asset-${savedAssets.length + 1}`,
          mimeType,
          byteLength: data.byteLength,
        };
        savedAssets.push({ bytes: data, mimeType, ref });
        return ref;
      },
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    signal: new AbortController().signal,
  };
}

describe("volcengine provider extension", () => {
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
    return {
      baseUrl: `http://127.0.0.1:${port}/api/v3`,
    };
  }

  it("streams Chat Completions and lists Ark models", async () => {
    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));

      if (req.url === "/api/v3/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                id: "doubao-seed-1-6",
                name: "Doubao Seed 1.6",
                domain: "VLM",
                status: "Active",
                modalities: { input_modalities: ["text", "image"] },
                token_limits: { context_window: 256000 },
              },
              {
                id: "doubao-seedance-1-0-pro",
                domain: "VideoGeneration",
                status: "Active",
              },
            ],
          }),
        );
        return;
      }

      if (req.url === "/api/v3/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const chunk1 = {
          id: "chatcmpl-ark-1",
          object: "chat.completion.chunk",
          created: 1700000000,
          model: "doubao-seed-1-6",
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "Hello from Ark." },
              finish_reason: null,
            },
          ],
        };
        const chunk2 = {
          id: "chatcmpl-ark-1",
          object: "chat.completion.chunk",
          created: 1700000000,
          model: "doubao-seed-1-6",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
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

    const ctx = createTestContext(
      { protocol: "chat-completions", baseUrl },
      { apiKey: "ark-live-key" },
    );
    const instance = await activate().providers[VOLCENGINE_PROVIDER_ID].createInstance(ctx);

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 2);
    assert.ok(models[0]?.capabilities.includes("image"));
    assert.deepEqual(models[1]?.capabilities, ["videoGeneration"]);

    await instance.testConnection!(new AbortController().signal);

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "doubao-seed-1-6", profile: undefined },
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
    assert.equal(text, "Hello from Ark.");
  });

  it("supports imageGeneration capability and Responses forceReasoning for non-OpenAI model IDs", async () => {
    const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
    const responsesBodies: Array<Record<string, unknown>> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rawBody = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/api/v3/images/generations" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ b64_json: pngBase64 }] }));
        return;
      }

      if (req.url === "/api/v3/responses" && req.method === "POST") {
        responsesBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `event: response.completed\ndata: ${JSON.stringify({
            type: "response.completed",
            response: {
              id: "resp_ark_1",
              status: "completed",
              usage: { input_tokens: 4, output_tokens: 2 },
            },
          })}\n\n`,
        );
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const savedAssets: Array<{ bytes: Uint8Array; mimeType: string; ref: ProviderAssetRef }> = [];
    const instance = await activate().providers[VOLCENGINE_PROVIDER_ID].createInstance(
      createTestContext(
        { protocol: "responses", baseUrl },
        { apiKey: "ark-live-key" },
        savedAssets,
      ),
    );

    const imgResult = await instance.imageGeneration!.generate({
      model: "doubao-seedream-3-0-t2i",
      prompt: "misty mountains",
      signal: new AbortController().signal,
    });
    assert.equal(imgResult.images.length, 1);
    assert.equal(savedAssets.length, 1);

    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "doubao-seed-1-6", profile: undefined },
      knobs: { effort: "high" },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Reason" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      assert.notEqual(event.type, "error");
    }
    assert.equal(responsesBodies[0]?.store, false);
    const reasoning = responsesBodies[0]?.reasoning as Record<string, unknown> | undefined;
    assert.equal(reasoning?.effort, "high");
  });
});
