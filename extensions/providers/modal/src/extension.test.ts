import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstance, ProviderInstanceContext } from "@spiritagent/provider";

import { activate, MODAL_PROVIDER_ID, parseModalCatalogPayload } from "./extension.js";
import { migrateLegacyModalConfig } from "./migrate.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "modal-test-key" },
): ProviderInstanceContext {
  return {
    instanceId: "modal",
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

describe("modal provider extension", () => {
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

  it("lists deployment-keyed Modal models and streams chat, responses, and anthropic protocols", async () => {
    const { baseUrl } = await startServer((req, res) => {
      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: [
              {
                id: "example--ep-reasoning-server.us-west.modal.direct",
                base_model_id: "example/reasoning-model",
                name: "Example Reasoning",
                context_length: 1048576,
                max_output_length: 65536,
                input_modalities: ["text", "image"],
                reasoning_options: [{ type: "effort", values: ["low", "high", "max"] }],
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
            id: "chatcmpl-md-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Modal chat." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-md-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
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
            response: { id: "resp_md_1", created_at: 1700000000, model: "m" },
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
            delta: "Modal responses.",
          },
          {
            type: "response.completed",
            response: {
              id: "resp_md_1",
              status: "completed",
              usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
            },
          },
        ];
        for (const ev of events) {
          res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
        }
        res.end();
        return;
      }

      if (req.url === "/v1/messages" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events = [
          {
            type: "message_start",
            message: {
              id: "msg_md_ant_1",
              type: "message",
              role: "assistant",
              model: "m",
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 4, output_tokens: 0 },
            },
          },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "Modal anthropic." },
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

    const collectText = async (instance: ProviderInstance): Promise<string> => {
      const deltas: string[] = [];
      for await (const event of instance.chat!.streamTurn({
        purpose: "agent",
        model: { name: "example--ep-reasoning-server.us-west.modal.direct", profile: undefined },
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

    const chatInstance = await activate().providers[MODAL_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "openai-chat", baseUrl }),
    );
    const models = await chatInstance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.name, "example--ep-reasoning-server.us-west.modal.direct");
    assert.equal(models[0]?.displayName, "Example Reasoning");
    assert.equal(models[0]?.contextLength, 1048576);
    assert.equal(models[0]?.outputLimit, 65536);
    assert.deepEqual(models[0]?.capabilities, ["languageModel", "image"]);
    assert.deepEqual(models[0]?.effort, { values: ["low", "high", "max"] });

    assert.equal(await collectText(chatInstance), "Modal chat.");

    const responsesInstance = await activate().providers[MODAL_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "openai-responses", baseUrl }),
    );
    assert.equal(await collectText(responsesInstance), "Modal responses.");

    const anthropicInstance = await activate().providers[MODAL_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "anthropic", baseUrl }),
    );
    assert.equal(await collectText(anthropicInstance), "Modal anthropic.");
  });

  it("ignores malformed entries and migrates legacy Modal config", () => {
    assert.deepEqual(parseModalCatalogPayload({ data: [null, { id: "  " }] }), []);

    const migrated = migrateLegacyModalConfig({
      id: "modal",
      apiBase: "https://inference.us-west.modal.direct/v1",
      transportKind: "open-responses",
    });
    assert.deepEqual(migrated, {
      config: {
        protocol: "openai-responses",
        baseUrl: "https://inference.us-west.modal.direct/v1",
      },
    });
  });
});
