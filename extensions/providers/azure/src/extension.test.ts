import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import {
  ProviderContractError,
  type ProviderInstanceContext,
  type ProviderStreamEvent,
} from "@spiritagent/provider";

import {
  azureApiBaseFromResourceName,
  extractAzureResourceNameFromApiBase,
  isValidAzureResourceName,
} from "./azure-resource.js";
import { activate, AZURE_PROVIDER_ID } from "./extension.js";
import { migrateLegacyAzureConfig } from "./migrate.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "azure-key-test" },
): ProviderInstanceContext {
  return {
    instanceId: "azure",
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

describe("azure provider extension", () => {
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

  it("streams Azure OpenAI Responses, sends api-key header, and describes models from knowledge", async () => {
    const capturedHeaders: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      capturedHeaders.push(req.headers);
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));

      if (req.url?.startsWith("/openai/v1/models") && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [] }));
        return;
      }

      if (req.url?.startsWith("/openai/v1/responses") && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events = [
          {
            type: "response.created",
            response: { id: "resp_az_1", created_at: 1700000000, model: "gpt-5.4" },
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
            delta: "Hello from Azure.",
          },
          {
            type: "response.completed",
            response: {
              id: "resp_az_1",
              status: "completed",
              usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 },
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

    const instance = await activate().providers[AZURE_PROVIDER_ID].createInstance(
      createTestContext({ resourceName: "my-azure-res", baseUrl }, { apiKey: "az-live-key" }),
    );

    assert.equal(instance.catalog, undefined);
    const described = instance.describeModel?.("gpt-5.4");
    assert.equal(described?.applyPatch, true);

    await instance.testConnection!(new AbortController().signal);

    const streamEvents: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "gpt-5.4", profile: undefined },
      knobs: { effort: "medium" },
      system: ["Be helpful."],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      streamEvents.push(event);
    }

    const text = streamEvents
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "Hello from Azure.");
    assert.ok(capturedHeaders.some((h) => h["api-key"] === "az-live-key"));
  });

  it("validates resourceName and migrates legacy Azure configs", () => {
    assert.equal(isValidAzureResourceName("my-resource-01"), true);
    assert.equal(isValidAzureResourceName("-bad"), false);
    assert.equal(isValidAzureResourceName("a"), false);
    assert.equal(
      azureApiBaseFromResourceName("acme-ai"),
      "https://acme-ai.openai.azure.com/openai/v1",
    );
    assert.equal(
      extractAzureResourceNameFromApiBase("https://acme-ai.openai.azure.com/openai/v1"),
      "acme-ai",
    );

    assert.throws(
      () =>
        activate().providers[AZURE_PROVIDER_ID].createInstance(
          createTestContext({ resourceName: "-invalid-" }),
        ),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "invalid-request",
    );

    const migrated = migrateLegacyAzureConfig({
      id: "azure",
      apiBase: "https://acme-ai.openai.azure.com/openai/v1",
      options: { reasoningSummary: true },
    });
    assert.deepEqual(migrated, {
      config: { resourceName: "acme-ai" },
    });
  });
});
