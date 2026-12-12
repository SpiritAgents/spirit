import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import {
  ProviderContractError,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";

import { activate, FIREWORKS_PROVIDER_ID, parseFireworksCatalogPayload } from "./extension.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "fw-test-key" },
): ProviderInstanceContext {
  return {
    instanceId: "fireworks-ai",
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

describe("fireworks-ai provider extension", () => {
  const servers: Array<ReturnType<typeof createServer>> = [];

  afterEach(() => {
    for (const server of servers.splice(0)) {
      server.close();
      server.closeIdleConnections();
    }
  });

  async function startServer(handler: RequestListener): Promise<{ origin: string }> {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return { origin: `http://127.0.0.1:${port}` };
  }

  it("paginates serverless models and streams chat-completions, responses, and messages protocols", async () => {
    const { origin } = await startServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (url.pathname === "/v1/accounts/fireworks/models" && req.method === "GET") {
        assert.equal(url.searchParams.get("filter"), "supports_serverless=true");
        const pageToken = url.searchParams.get("pageToken");
        res.writeHead(200, { "content-type": "application/json" });
        if (!pageToken) {
          res.end(
            JSON.stringify({
              models: [
                {
                  name: "accounts/fireworks/models/example-chat",
                  displayName: "Example Chat",
                  contextLength: 131072,
                  supportsImageInput: true,
                  conversationConfig: { style: "jinja" },
                },
                {
                  name: "accounts/fireworks/models/example-embed",
                  kind: "EMBEDDING_MODEL",
                  conversationConfig: {},
                },
              ],
              nextPageToken: "tok-2",
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            models: [
              {
                name: "accounts/fireworks/models/example-fast",
                displayName: "Example Fast",
                conversationConfig: { style: "jinja" },
              },
            ],
          }),
        );
        return;
      }

      if (url.pathname === "/inference/v1/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-fw-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Chat OK." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-fw-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }

      if (url.pathname === "/inference/v1/responses" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events = [
          {
            type: "response.created",
            response: { id: "resp_fw_1", created_at: 1700000000, model: "example-chat" },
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
            delta: "Responses OK.",
          },
          {
            type: "response.completed",
            response: {
              id: "resp_fw_1",
              status: "completed",
              usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
            },
          },
        ];
        for (const ev of events) {
          res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
        }
        res.end();
        return;
      }

      if (url.pathname === "/inference/messages" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events = [
          {
            type: "message_start",
            message: {
              id: "msg_fw_ant_1",
              type: "message",
              role: "assistant",
              model: "example-chat",
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 4, output_tokens: 0 },
            },
          },
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "Anthropic OK." },
          },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 2 },
          },
          { type: "message_stop" },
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

    const chatInstance = await activate().providers[FIREWORKS_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "chat-completions", baseUrl: `${origin}/inference/v1` }),
    );
    const models = await chatInstance.catalog!.list(new AbortController().signal);
    assert.deepEqual(
      models.map((m) => m.name),
      ["accounts/fireworks/models/example-chat", "accounts/fireworks/models/example-fast"],
    );
    assert.ok(models[0]?.capabilities.includes("image"));

    const collectText = async (instance: ProviderInstance): Promise<string> => {
      const deltas: string[] = [];
      for await (const event of instance.chat!.streamTurn({
        purpose: "agent",
        model: { name: "accounts/fireworks/models/example-chat", profile: undefined },
        knobs: {},
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        tools: [],
        signal: new AbortController().signal,
      })) {
        if (event.type === "text-delta") {
          deltas.push(event.delta);
        }
      }
      return deltas.join("");
    };

    assert.equal(await collectText(chatInstance), "Chat OK.");

    const responsesInstance = await activate().providers[FIREWORKS_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "responses", baseUrl: `${origin}/inference/v1` }),
    );
    assert.equal(await collectText(responsesInstance), "Responses OK.");

    const anthropicInstance = await activate().providers[FIREWORKS_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "messages", baseUrl: `${origin}/inference` }),
    );
    assert.equal(await collectText(anthropicInstance), "Anthropic OK.");
  });

  it("preserves raw minimal/xhigh/max reasoning_effort in chat-completions without @ai-sdk/fireworks clamping", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const { origin } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      capturedBodies.push(
        JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
      );
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-fw-effort",
          object: "chat.completion.chunk",
          choices: [
            { index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" },
          ],
        })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    });

    const instance = await activate().providers[FIREWORKS_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "chat-completions", baseUrl: `${origin}/inference/v1` }),
    );

    for (const effort of ["minimal", "xhigh", "max"] as const) {
      for await (const _ of instance.chat!.streamTurn({
        purpose: "agent",
        model: { name: "accounts/fireworks/models/deepseek-v4-pro", profile: undefined },
        knobs: { effort },
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        tools: [],
        signal: new AbortController().signal,
      })) {
        // drain
      }
    }

    assert.deepEqual(
      capturedBodies.map((b) => b.reasoning_effort),
      ["minimal", "xhigh", "max"],
    );
  });

  it("validates catalog payloads and rejects repeated pagination tokens", async () => {
    assert.deepEqual(parseFireworksCatalogPayload({ models: [] }), []);
    assert.deepEqual(parseFireworksCatalogPayload({}), []);
    assert.deepEqual(parseFireworksCatalogPayload({ nextPageToken: "", totalSize: 0 }), []);
    for (const malformed of [null, "bad", 42, [], { error: "bad" }, { models: "invalid" }]) {
      assert.throws(
        () => parseFireworksCatalogPayload(malformed),
        (err: unknown) =>
          err instanceof ProviderContractError && err.kind === "server" && err.retryable === true,
      );
    }

    const { origin } = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          models: [
            {
              name: "accounts/fireworks/models/example-chat",
              conversationConfig: { style: "jinja" },
            },
          ],
          nextPageToken: "loop-tok",
        }),
      );
    });

    const instance = await activate().providers[FIREWORKS_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "chat-completions", baseUrl: `${origin}/inference/v1` }),
    );
    await assert.rejects(
      () => instance.catalog!.list(new AbortController().signal),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "server",
    );
  });
});
