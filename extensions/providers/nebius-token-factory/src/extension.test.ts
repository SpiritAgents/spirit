import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstance, ProviderInstanceContext } from "@spiritagent/provider";

import { activate, NEBIUS_PROVIDER_ID, parseNebiusCatalogPayload } from "./extension.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "nebius-test-key" },
): ProviderInstanceContext {
  return {
    instanceId: "nebius-token-factory",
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

describe("nebius-token-factory provider extension", () => {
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

  it("queries /models?verbose=true, filters non-chat roles, and streams chat and responses", async () => {
    const { baseUrl } = await startServer((req, res) => {
      if (req.url === "/v1/models?verbose=true" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: [
              {
                id: "example/multimodal-chat",
                name: "Example Multimodal Chat",
                status: "active",
                context_length: 131072,
                architecture: { modality: "text+image+video->text" },
                pricing: { prompt: "0.00000003", completion: "0.00000009" },
              },
              {
                id: "example/embedding",
                status: "active",
                architecture: { modality: "text->embedding" },
              },
              {
                id: "example/deleted",
                status: "deleted",
                architecture: { modality: "text->text" },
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
            id: "chatcmpl-nb-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Nebius chat." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-nb-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }

      if (req.url === "/v1/responses" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events = [
          {
            type: "response.created",
            response: { id: "resp_nb_1", created_at: 1700000000, model: "example/multimodal-chat" },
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
            delta: "Nebius responses.",
          },
          {
            type: "response.completed",
            response: {
              id: "resp_nb_1",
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

      res.writeHead(404);
      res.end();
    });

    const collectText = async (instance: ProviderInstance): Promise<string> => {
      const deltas: string[] = [];
      for await (const event of instance.chat!.streamTurn({
        purpose: "agent",
        model: { name: "example/multimodal-chat", profile: undefined },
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

    const chatInstance = await activate().providers[NEBIUS_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "chat-completions", baseUrl }),
    );
    const models = await chatInstance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.name, "example/multimodal-chat");
    assert.deepEqual(models[0]?.capabilities, ["languageModel", "image", "video"]);
    assert.equal(models[0]?.effort, undefined);
    assert.equal(models[0]?.thinking, undefined);

    assert.equal(await collectText(chatInstance), "Nebius chat.");

    const responsesInstance = await activate().providers[NEBIUS_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "responses", baseUrl }),
    );
    assert.equal(await collectText(responsesInstance), "Nebius responses.");
  });

  it("rejects non-text outputs", () => {
    assert.deepEqual(
      parseNebiusCatalogPayload({
        data: [{ id: "example/img", architecture: { modality: "text->image" } }],
      }),
      [],
    );
  });

  it("forces reasoning on Responses for non-bare-OpenAI model IDs when effort is requested", async () => {
    const responsesBodies: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      if (req.url === "/v1/responses" && req.method === "POST") {
        responsesBodies.push(
          JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
        );
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `event: response.completed\ndata: ${JSON.stringify({
            type: "response.completed",
            response: {
              id: "resp_nb_reason",
              status: "completed",
              usage: { input_tokens: 3, output_tokens: 2 },
            },
          })}\n\n`,
        );
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[NEBIUS_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "responses", baseUrl }),
    );
    for await (const _event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "openai/gpt-5.4", profile: undefined },
      knobs: { effort: "high" },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Think" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      // drain
    }
    const reasoning = responsesBodies[0]?.reasoning as Record<string, unknown> | undefined;
    assert.equal(reasoning?.effort, "high");
    assert.deepEqual(responsesBodies[0]?.include, ["reasoning.encrypted_content"]);
  });
});
