import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import { activate, CUSTOM_PROVIDER_ID, parseCustomHeadersJson } from "./extension.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = {},
): ProviderInstanceContext {
  return {
    instanceId: "custom-test",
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

describe("custom provider extension", () => {
  const servers: Array<ReturnType<typeof createServer>> = [];

  afterEach(async () => {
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

  it("streams chat over chat-completions with custom headers and provides model-knowledge hints", async () => {
    const seenHeaders: Record<string, string | string[] | undefined>[] = [];
    const { baseUrl } = await startServer((req, res) => {
      seenHeaders.push(req.headers);
      if (req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (req.url === "/v1/chat/completions") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Hello custom!" } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const ext = activate();
    const impl = ext.providers[CUSTOM_PROVIDER_ID];
    const instance = await impl.createInstance(
      createTestContext(
        {
          protocol: "chat-completions",
          baseUrl,
          headersJson: JSON.stringify({ "X-Custom-Tenant": "team-a" }),
        },
        { apiKey: "sk-custom-123" },
      ),
    );

    await instance.testConnection?.(new AbortController().signal);
    assert.equal(seenHeaders[0]?.["x-custom-tenant"], "team-a");
    assert.equal(seenHeaders[0]?.authorization, "Bearer sk-custom-123");

    const described = instance.describeModel?.("gpt-5.4");
    assert.ok(described);
    assert.equal(described.applyPatch, true);

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "local-model", profile: undefined },
      knobs: {},
      system: ["Be brief."],
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    const deltas = events
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(deltas, "Hello custom!");
    const finish = events.find((e) => e.type === "finish");
    assert.ok(finish && finish.type === "finish");
    assert.equal(finish.result.usage.inputTokens, 10);
  });

  it("supports messages protocol header checks and rejects invalid headersJson", async () => {
    const seenHeaders: Record<string, string | string[] | undefined>[] = [];
    const { baseUrl } = await startServer((req, res) => {
      seenHeaders.push(req.headers);
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "bad key" } }));
    });

    const instance = await activate().providers[CUSTOM_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "messages", baseUrl }, { apiKey: "ant-bad" }),
    );
    await assert.rejects(() => instance.testConnection!(new AbortController().signal), /bad key/);
    assert.equal(seenHeaders[0]?.["x-api-key"], "ant-bad");
    assert.equal(seenHeaders[0]?.["anthropic-version"], "2023-06-01");

    assert.throws(() => parseCustomHeadersJson("{not-json}"), /valid JSON/);
    assert.throws(() => parseCustomHeadersJson('["array"]'), /must be an object/);
  });

  it("omits headersJson from connectForm while keeping configSchema support and synced locales", () => {
    const extRoot = path.resolve(import.meta.dirname, "..");
    const manifest = JSON.parse(
      readFileSync(path.join(extRoot, "spirit-extension.json"), "utf8"),
    ) as {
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
    assert.deepEqual(
      provider.connectForm.fields.map((field) => field.key),
      ["protocol", "baseUrl", "apiKey"],
    );
    assert.ok("headersJson" in provider.configSchema.properties);

    const localesDir = path.join(extRoot, "locales");
    const localeFiles = readdirSync(localesDir).filter((file) => file.endsWith(".json"));
    assert.equal(localeFiles.length, 10);
    for (const file of localeFiles) {
      const locale = JSON.parse(readFileSync(path.join(localesDir, file), "utf8")) as {
        provider: { fields: Record<string, unknown> };
      };
      assert.equal(
        "headersJson" in locale.provider.fields,
        false,
        `${file} has unused headersJson`,
      );
    }
  });
});
