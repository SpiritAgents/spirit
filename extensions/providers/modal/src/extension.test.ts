import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstance, ProviderInstanceContext } from "@spiritagent/provider";

import { activate, MODAL_PROVIDER_ID, parseModalCatalogPayload } from "./extension.js";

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

  it("lists deployment-keyed Modal models and streams OpenAI Chat Completions", async () => {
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
      createTestContext({ baseUrl }),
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
  });

  it("ignores malformed entries", () => {
    assert.deepEqual(parseModalCatalogPayload({ data: [null, { id: "  " }] }), []);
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
});
