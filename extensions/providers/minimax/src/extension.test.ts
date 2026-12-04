import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import {
  MINIMAX_CN_ANTHROPIC_BASE_URL,
  MINIMAX_INTL_ANTHROPIC_BASE_URL,
  resolveMiniMaxBaseUrl,
  resolveMiniMaxFileUploadUrl,
} from "./endpoints.js";
import { activate, MINIMAX_PROVIDER_ID, parseMiniMaxCatalogPayload } from "./extension.js";
import { uploadMiniMaxAsset } from "./file-upload.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "mm-test-key" },
  assetBytes: Record<string, { bytes: Uint8Array; mimeType: string; filename?: string }> = {},
): ProviderInstanceContext {
  return {
    instanceId: "minimax",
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
      async read(ref) {
        const found = assetBytes[ref.id];
        if (!found) {
          throw new Error(`Missing asset ${ref.id}`);
        }
        return found;
      },
      async save() {
        throw new Error("Unexpected asset save");
      },
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    signal: new AbortController().signal,
  };
}

describe("minimax provider extension", () => {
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

  it("resolves site defaults, file upload URLs, and M3 multimodal catalog", () => {
    assert.equal(resolveMiniMaxBaseUrl({}), MINIMAX_INTL_ANTHROPIC_BASE_URL);
    assert.equal(resolveMiniMaxBaseUrl({ site: "cn" }), MINIMAX_CN_ANTHROPIC_BASE_URL);
    assert.equal(
      resolveMiniMaxFileUploadUrl({ site: "intl" }),
      "https://api.minimax.io/v1/files/upload",
    );
    assert.equal(
      resolveMiniMaxFileUploadUrl({ site: "cn" }),
      "https://api.minimax.cn/v1/files/upload",
    );

    const profiles = parseMiniMaxCatalogPayload({
      data: [{ id: "MiniMax-M3" }, { id: "MiniMax-M2.7" }],
    });
    const m3 = profiles.find((p) => p.name === "MiniMax-M3");
    assert.ok(m3);
    assert.ok(m3.capabilities.includes("image"));
    assert.ok(m3.capabilities.includes("video"));

    const m27 = profiles.find((p) => p.name === "MiniMax-M2.7");
    assert.ok(m27);
    assert.equal(m27.capabilities.includes("video"), false);
  });

  it("uploads video assets to /v1/files/upload -> mm_file://{id} and injects web_search_20250305", async () => {
    let uploadedBody = "";
    const seenRequestBodies: Array<Record<string, unknown>> = [];

    const { origin } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/v1/files/upload" && req.method === "POST") {
        uploadedBody = body;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ file: { file_id: 987654 } }));
        return;
      }

      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "MiniMax-M3" }] }));
        return;
      }

      if (req.url === "/anthropic/v1/messages" && req.method === "POST") {
        seenRequestBodies.push(JSON.parse(body) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `event: message_start\ndata: ${JSON.stringify({
            type: "message_start",
            message: {
              id: "msg_mm_1",
              type: "message",
              role: "assistant",
              model: "MiniMax-M3",
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 10, output_tokens: 0 },
            },
          })}\n\n`,
        );
        res.write(
          `event: content_block_start\ndata: ${JSON.stringify({
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          })}\n\n`,
        );
        res.write(
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "MiniMax ready." },
          })}\n\n`,
        );
        res.write(
          `event: content_block_stop\ndata: ${JSON.stringify({
            type: "content_block_stop",
            index: 0,
          })}\n\n`,
        );
        res.write(
          `event: message_delta\ndata: ${JSON.stringify({
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 4 },
          })}\n\n`,
        );
        res.end(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`);
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const baseUrl = `${origin}/anthropic/v1`;
    const ctx = createTestContext(
      { site: "intl", baseUrl, webSearchEnabled: true },
      { apiKey: "mm-live-key" },
      {
        "vid-1": {
          bytes: new Uint8Array([4, 5, 6]),
          mimeType: "video/mp4",
          filename: "sample.mp4",
        },
      },
    );

    const uri = await uploadMiniMaxAsset(
      { id: "vid-1", mimeType: "video/mp4" },
      "video_understanding",
      {
        uploadUrl: `${origin}/v1/files/upload`,
        apiKey: "mm-live-key",
        fetch: ctx.fetch,
        assets: ctx.assets,
        signal: new AbortController().signal,
      },
    );
    assert.equal(uri, "mm_file://987654");
    assert.match(uploadedBody, /name="purpose"\r\n\r\nvideo_understanding/);

    const instance = await activate().providers[MINIMAX_PROVIDER_ID].createInstance(ctx);
    const listed = await instance.catalog!.list(new AbortController().signal);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.name, "MiniMax-M3");

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "MiniMax-M3", profile: undefined },
      knobs: {},
      system: ["Be helpful."],
      messages: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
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
    assert.equal(text, "MiniMax ready.");
    assert.ok(
      Array.isArray(seenRequestBodies[0]?.tools) &&
        seenRequestBodies[0].tools.some(
          (t: unknown) =>
            typeof t === "object" &&
            t !== null &&
            (t as Record<string, unknown>).type === "web_search_20250305" &&
            (t as Record<string, unknown>).name === "web_search",
        ),
    );

    // Verify video asset upload + raw Anthropic video block rewrite + M3 adaptive thinking.
    const videoEvents: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "MiniMax-M3", profile: undefined },
      knobs: { thinking: true },
      system: ["Be helpful."],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Describe this clip" },
            { type: "video", asset: { id: "vid-1" } },
          ],
        },
      ],
      tools: [],
      signal: new AbortController().signal,
    })) {
      videoEvents.push(event);
    }
    assert.equal(
      videoEvents.some((e) => e.type === "error"),
      false,
    );
    assert.deepEqual(seenRequestBodies[1]?.thinking, { type: "adaptive" });
    const wireMessages = seenRequestBodies[1]?.messages as Array<{
      role?: string;
      content?: Array<Record<string, unknown>>;
    }>;
    assert.deepEqual(wireMessages?.[0]?.content, [
      { type: "text", text: "Describe this clip" },
      { type: "video", source: { type: "url", url: "mm_file://987654" } },
    ]);

    // Verify thinking: false sends disabled on MiniMax-M3.
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "MiniMax-M3", profile: undefined },
      knobs: { thinking: false },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Quick reply" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      assert.notEqual(event.type, "error");
    }
    assert.deepEqual(seenRequestBodies[2]?.thinking, { type: "disabled" });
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
      ["site", "apiKey"],
    );

    const localesDir = join(rootDir, "locales");
    const localeFiles = readdirSync(localesDir).filter((f) => f.endsWith(".json"));
    assert.equal(localeFiles.length, 10);
    for (const file of localeFiles) {
      const locale = JSON.parse(readFileSync(join(localesDir, file), "utf8")) as {
        provider: { fields: Record<string, unknown> };
      };
      assert.deepEqual(Object.keys(locale.provider.fields), ["site", "apiKey"]);
    }
  });
});
