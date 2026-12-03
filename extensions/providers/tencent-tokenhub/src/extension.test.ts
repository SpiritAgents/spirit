import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import {
  activate,
  parseTencentTokenHubCatalogPayload,
  TENCENT_TOKENHUB_PROVIDER_ID,
} from "./extension.js";
import {
  migrateLegacyTencentTokenHubConfig,
  resolveTencentTokenHubBaseUrl,
  TENCENT_TOKENHUB_CN_BASE_URL,
  TENCENT_TOKENHUB_INTL_BASE_URL,
} from "./migrate.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "th-test-key" },
): ProviderInstanceContext {
  return {
    instanceId: "tencent-tokenhub",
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

describe("tencent-tokenhub provider extension", () => {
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

  it("filters pre-offline models and streams chat completions", async () => {
    const { baseUrl } = await startServer((req, res) => {
      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              { id: "example-chat", name: "Example Chat", status: "online" },
              { id: "retiring-model", name: "Retiring", status: "pre-offline" },
            ],
          }),
        );
        return;
      }

      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-th-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "TokenHub ready." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-th-1",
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

    const instance = await activate().providers[TENCENT_TOKENHUB_PROVIDER_ID].createInstance(
      createTestContext({ site: "cn", baseUrl }, { apiKey: "th-live" }),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.name, "example-chat");
    assert.equal(models[0]?.displayName, "Example Chat");

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "example-chat", profile: undefined },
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
    assert.equal(text, "TokenHub ready.");
  });

  it("routes cn/intl sites and migrates legacy Tencent TokenHub configs", () => {
    assert.equal(resolveTencentTokenHubBaseUrl({}), TENCENT_TOKENHUB_CN_BASE_URL);
    assert.equal(resolveTencentTokenHubBaseUrl({ site: "cn" }), TENCENT_TOKENHUB_CN_BASE_URL);
    assert.equal(resolveTencentTokenHubBaseUrl({ site: "intl" }), TENCENT_TOKENHUB_INTL_BASE_URL);

    assert.deepEqual(
      parseTencentTokenHubCatalogPayload({
        data: [{ id: "m-1", status: "pre-offline" }],
      }),
      [],
    );

    assert.deepEqual(
      migrateLegacyTencentTokenHubConfig({
        id: "tencent-tokenhub",
        apiBase: TENCENT_TOKENHUB_INTL_BASE_URL,
      }),
      { config: { site: "intl" } },
    );

    assert.deepEqual(
      migrateLegacyTencentTokenHubConfig({
        id: "tencent-tokenhub",
        apiBase: "https://custom.tokenhub.example/v1",
      }),
      { config: { site: "cn", baseUrl: "https://custom.tokenhub.example/v1" } },
    );
  });
});
