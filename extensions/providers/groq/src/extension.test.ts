import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import { activate, GROQ_PROVIDER_ID, parseGroqCatalogPayload } from "./extension.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "gsk-test-key" },
): ProviderInstanceContext {
  return {
    instanceId: "groq",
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

describe("groq provider extension", () => {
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

  it("filters active chat models and streams Groq completions with reasoning_effort", async () => {
    const requestBodies: Array<Record<string, unknown>> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      if (req.url === "/openai/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                id: "openai/gpt-oss-20b",
                object: "model",
                active: true,
                context_window: 131072,
                max_completion_tokens: 32768,
              },
              {
                id: "whisper-large-v3",
                object: "model",
                active: true,
              },
              {
                id: "retired-model",
                object: "model",
                active: false,
              },
            ],
          }),
        );
        return;
      }

      if (req.url === "/openai/v1/chat/completions" && req.method === "POST") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        requestBodies.push(
          JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
        );
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-groq-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Groq fast." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-groq-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[GROQ_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl }, { apiKey: "gsk-live" }),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.name, "openai/gpt-oss-20b");
    assert.equal(models[0]?.contextLength, 131072);
    assert.equal(models[0]?.outputLimit, 32768);
    assert.deepEqual(models[0]?.effort, { values: ["low", "medium", "high"] });

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "openai/gpt-oss-20b", profile: undefined },
      knobs: { effort: "medium" },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    assert.equal(requestBodies[0]?.reasoning_effort, "medium");
    const text = events
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "Groq fast.");
  });

  it("identifies Groq vision/reasoning models", () => {
    const models = parseGroqCatalogPayload({
      data: [{ id: "qwen/qwen3.6-27b", object: "model", active: true }],
    });
    assert.ok(models[0]?.capabilities.includes("image"));
    assert.deepEqual(models[0]?.effort, { values: ["none", "default"] });
  });

  it("never sends invalid reasoning_effort: none on code-completion for non-reasoning or GPT-OSS models", async () => {
    const requestBodies: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      requestBodies.push(
        JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
      );
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-groq-cc",
          object: "chat.completion.chunk",
          choices: [
            { index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" },
          ],
        })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    });

    const instance = await activate().providers[GROQ_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl }),
    );

    const runCodeCompletion = async (modelName: string) => {
      for await (const _ of instance.chat!.streamTurn({
        purpose: "code-completion",
        model: { name: modelName, profile: undefined },
        knobs: {},
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "const x =" }] }],
        tools: [],
        signal: new AbortController().signal,
      })) {
        // drain
      }
    };

    await runCodeCompletion("llama-3.3-70b-versatile");
    await runCodeCompletion("openai/gpt-oss-20b");
    await runCodeCompletion("qwen/qwen3.6-27b");

    assert.equal("reasoning_effort" in (requestBodies[0] ?? {}), false);
    assert.equal(requestBodies[1]?.reasoning_effort, "low");
    assert.equal(requestBodies[2]?.reasoning_effort, "none");
  });
});
