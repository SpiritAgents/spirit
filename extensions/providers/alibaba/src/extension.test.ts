import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import { activate, ALIBABA_PROVIDER_ID, parseAlibabaCatalogPayload } from "./extension.js";
import {
  ALIBABA_LEGACY_OPENAI_BASE_URL,
  ALIBABA_TOKEN_PLAN_OPENAI_BASE_URL,
  ALIBABA_US_VIRGINIA_OPENAI_BASE_URL,
  resolveAlibabaBaseUrl,
} from "./endpoints.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "sk-dashscope-test" },
): ProviderInstanceContext {
  return {
    instanceId: "alibaba",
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

describe("alibaba provider extension", () => {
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
    return { baseUrl: `http://127.0.0.1:${port}/compatible-mode/v1` };
  }

  it("resolves all 4 sites, workspaceId interpolation, and Token Plan endpoints", () => {
    assert.equal(resolveAlibabaBaseUrl({}), ALIBABA_LEGACY_OPENAI_BASE_URL);
    assert.equal(
      resolveAlibabaBaseUrl({ site: "cn-beijing", workspaceId: "ws-123" }),
      "https://ws-123.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
    );
    assert.equal(
      resolveAlibabaBaseUrl({
        site: "ap-southeast-1",
        workspaceId: "ws-sg",
      }),
      "https://ws-sg.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1",
    );
    assert.equal(
      resolveAlibabaBaseUrl({ site: "us-virginia" }),
      ALIBABA_US_VIRGINIA_OPENAI_BASE_URL,
    );
    assert.equal(
      resolveAlibabaBaseUrl({ site: "eu-central-1", workspaceId: "ws-eu" }),
      "https://ws-eu.eu-central-1.maas.aliyuncs.com/compatible-mode/v1",
    );
    assert.equal(
      resolveAlibabaBaseUrl({ billingPlan: "token-plan" }),
      ALIBABA_TOKEN_PLAN_OPENAI_BASE_URL,
    );

    const profiles = parseAlibabaCatalogPayload({ data: [{ id: "qwen3-max" }] });
    assert.equal(profiles.length, 1);
    assert.equal(profiles[0]?.name, "qwen3-max");
  });

  it("injects enable_search and enable_code_interpreter on agent turns via @ai-sdk/alibaba", async () => {
    let seenBody: Record<string, unknown> | undefined;
    const { baseUrl } = await startServer(async (req, res) => {
      if (req.url === "/compatible-mode/v1/chat/completions" && req.method === "POST") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        seenBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-ali-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Qwen ready." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-ali-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const ctx = createTestContext({
      baseUrl,
      webSearchEnabled: true,
      codeInterpreterEnabled: true,
    });
    const instance = await activate().providers[ALIBABA_PROVIDER_ID].createInstance(ctx);
    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "qwen3-max", profile: undefined },
      knobs: { thinking: true },
      system: ["Be helpful."],
      messages: [{ role: "user", content: [{ type: "text", text: "Search and compute" }] }],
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
    assert.equal(text, "Qwen ready.");
    assert.equal(seenBody?.enable_search, true);
    assert.deepEqual(seenBody?.search_options, { search_strategy: "agent_max" });
    assert.equal(seenBody?.enable_code_interpreter, true);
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
      ["billingPlan", "site", "workspaceId", "apiKey"],
    );

    const localesDir = join(rootDir, "locales");
    const localeFiles = readdirSync(localesDir).filter((f) => f.endsWith(".json"));
    assert.equal(localeFiles.length, 10);
    for (const file of localeFiles) {
      const locale = JSON.parse(readFileSync(join(localesDir, file), "utf8")) as {
        provider: {
          fields: Record<string, { description?: string }>;
        };
      };
      assert.deepEqual(Object.keys(locale.provider.fields), [
        "billingPlan",
        "site",
        "workspaceId",
        "apiKey",
      ]);
      const wsDesc = locale.provider.fields.workspaceId?.description ?? "";
      assert.match(wsDesc, /ap-southeast-1/u);
      assert.match(wsDesc, /eu-central-1/u);
    }
  });

  it("applies DashScope cache_control breakpoints on multi-turn chat and skips them on code-completion", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      capturedBodies.push(
        JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
      );
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-ali-cache",
          object: "chat.completion.chunk",
          choices: [
            { index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" },
          ],
        })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    });

    const instance = await activate().providers[ALIBABA_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl, webSearchEnabled: false, codeInterpreterEnabled: false }),
    );

    const multiTurnMessages = [
      { role: "user" as const, content: [{ type: "text" as const, text: "First turn" }] },
      { role: "assistant" as const, content: [{ type: "text" as const, text: "Reply 1" }] },
      { role: "user" as const, content: [{ type: "text" as const, text: "Second turn" }] },
    ];

    for await (const _ of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "qwen3-max", profile: undefined },
      knobs: {},
      system: ["System instructions."],
      messages: multiTurnMessages,
      tools: [],
      signal: new AbortController().signal,
    })) {
      // drain
    }

    for await (const _ of instance.chat!.streamTurn({
      purpose: "code-completion",
      model: { name: "qwen3-max", profile: undefined },
      knobs: {},
      system: ["System instructions."],
      messages: multiTurnMessages,
      tools: [],
      signal: new AbortController().signal,
    })) {
      // drain
    }

    assert.equal(JSON.stringify(capturedBodies[0]).match(/"cache_control"/gu)?.length, 3);
    assert.equal(JSON.stringify(capturedBodies[1]).includes("cache_control"), false);
  });

  it("requires workspaceId for ap-southeast-1 and eu-central-1 while ignoring it on token-plan", () => {
    assert.throws(
      () => resolveAlibabaBaseUrl({ billingPlan: "standard", site: "ap-southeast-1" }),
      /requires a workspaceId/u,
    );
    assert.throws(
      () => resolveAlibabaBaseUrl({ billingPlan: "standard", site: "eu-central-1" }),
      /requires a workspaceId/u,
    );
    assert.equal(
      resolveAlibabaBaseUrl({ billingPlan: "token-plan", site: "ap-southeast-1" }),
      ALIBABA_TOKEN_PLAN_OPENAI_BASE_URL,
    );
  });
});
