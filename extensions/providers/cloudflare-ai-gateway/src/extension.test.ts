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
  cloudflareAiGatewayApiBaseFromAccountId,
  extractCloudflareAccountIdFromApiBase,
  isValidCloudflareAccountId,
  isValidCloudflareGatewayId,
} from "./cloudflare-ai-gateway-resource.js";
import { activate, CLOUDFLARE_AI_GATEWAY_PROVIDER_ID } from "./extension.js";
import { migrateLegacyCloudflareGatewayConfig } from "./migrate.js";

const VALID_ACCOUNT_ID = "0123456789abcdef0123456789abcdef";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = {},
): ProviderInstanceContext {
  return {
    instanceId: "cloudflare-ai-gateway",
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

describe("cloudflare-ai-gateway provider extension", () => {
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
    return { baseUrl: `http://127.0.0.1:${port}/ai/v1` };
  }

  it("attaches cf-aig-gateway-id and cf-aig-authorization, forces reasoning_effort=none with tools", async () => {
    const capturedHeaders: Array<Record<string, unknown>> = [];
    const capturedBodies: Array<Record<string, unknown>> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      capturedHeaders.push(req.headers);
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const raw = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/ai/v1/models" && req.method === "GET") {
        res.writeHead(404);
        res.end();
        return;
      }

      if (req.url === "/ai/v1/chat/completions" && req.method === "POST") {
        capturedBodies.push(JSON.parse(raw) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        const chunk1 = {
          id: "chatcmpl-cf-1",
          object: "chat.completion.chunk",
          created: 1700000000,
          model: "openai/gpt-5.4",
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "Routed via CF." },
              finish_reason: null,
            },
          ],
        };
        const chunk2 = {
          id: "chatcmpl-cf-1",
          object: "chat.completion.chunk",
          created: 1700000000,
          model: "openai/gpt-5.4",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 },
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

    const instance = await activate().providers[CLOUDFLARE_AI_GATEWAY_PROVIDER_ID].createInstance(
      createTestContext(
        {
          accountId: VALID_ACCOUNT_ID,
          gatewayId: "prod-gateway",
          protocol: "chat-completions",
          baseUrl,
        },
        { apiKey: "cf-token-1", providerToken: "upstream-key-2" },
      ),
    );

    assert.equal(instance.catalog, undefined);
    await instance.testConnection!(new AbortController().signal);

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "openai/gpt-5.4", profile: undefined },
      knobs: { effort: "high" },
      system: ["Be brief."],
      messages: [{ role: "user", content: [{ type: "text", text: "Ping" }] }],
      tools: [
        {
          name: "ping_tool",
          description: "Ping",
          inputSchema: { type: "object", properties: {} },
        },
      ],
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
    assert.equal(text, "Routed via CF.");

    const chatHeaders = capturedHeaders[1]!;
    assert.equal(chatHeaders["cf-aig-gateway-id"], "prod-gateway");
    assert.equal(chatHeaders["cf-aig-authorization"], "Bearer cf-token-1");
    assert.equal(chatHeaders.authorization, "Bearer upstream-key-2");
    assert.equal(capturedBodies[0]?.reasoning_effort, "none");
  });

  it("validates accountId and gatewayId and migrates legacy configs", () => {
    assert.equal(isValidCloudflareAccountId(VALID_ACCOUNT_ID), true);
    assert.equal(isValidCloudflareAccountId("short"), false);
    assert.equal(isValidCloudflareGatewayId("my_gw-1"), true);
    assert.equal(isValidCloudflareGatewayId("-invalid"), false);
    assert.equal(
      cloudflareAiGatewayApiBaseFromAccountId(VALID_ACCOUNT_ID),
      `https://api.cloudflare.com/client/v4/accounts/${VALID_ACCOUNT_ID}/ai/v1`,
    );
    assert.equal(
      extractCloudflareAccountIdFromApiBase(
        `https://api.cloudflare.com/client/v4/accounts/${VALID_ACCOUNT_ID}/ai/v1`,
      ),
      VALID_ACCOUNT_ID,
    );

    assert.throws(
      () =>
        activate().providers[CLOUDFLARE_AI_GATEWAY_PROVIDER_ID].createInstance(
          createTestContext({ accountId: "bad", protocol: "chat-completions" }),
        ),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "invalid-request",
    );

    const migrated = migrateLegacyCloudflareGatewayConfig({
      id: "cloudflare-ai-gateway",
      apiBase: `https://api.cloudflare.com/client/v4/accounts/${VALID_ACCOUNT_ID}/ai/v1`,
      transportKind: "open-responses",
      headers: { "cf-aig-gateway-id": "gw-main" },
      options: { toolsRejectReasoningEffort: true, reasoningSummary: true },
    });
    assert.deepEqual(migrated, {
      config: {
        protocol: "openai-responses",
        accountId: VALID_ACCOUNT_ID,
        gatewayId: "gw-main",
      },
    });
  });
});
