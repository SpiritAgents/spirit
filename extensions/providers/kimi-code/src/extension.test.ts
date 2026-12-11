import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import { activate, KIMI_CODE_PROVIDER_ID, parseKimiCodeCatalogPayload } from "./extension.js";
import {
  createKimiCodeSearchMcpServer,
  executeKimiCodeWebSearch,
  KIMI_CODE_SEARCH_MCP_SERVER_NAME,
} from "./mcp-search.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "sk-kimi-test" },
  assetBytes: Record<string, { bytes: Uint8Array; mimeType: string; filename?: string }> = {},
): ProviderInstanceContext {
  return {
    instanceId: "kimi-code",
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

describe("kimi-code provider extension", () => {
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
    return { baseUrl: `http://127.0.0.1:${port}/coding/v1` };
  }

  it("uploads video assets via ctx.assets.read, emits ms:// video_url without fetching ms://, and streams chat completions", async () => {
    const capturedChatBodies: Array<Record<string, unknown>> = [];
    let uploadedBody = "";
    let uploadCount = 0;

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/coding/v1/files" && req.method === "POST") {
        uploadCount += 1;
        uploadedBody = body;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "kc_vid_99" }));
        return;
      }

      if (req.url === "/coding/v1/chat/completions" && req.method === "POST") {
        capturedChatBodies.push(JSON.parse(body) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-kc-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Kimi Code ready." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-kc-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const ctx = createTestContext(
      { site: "intl", baseUrl },
      { apiKey: "sk-kimi-live" },
      {
        "vid-1": {
          bytes: new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]),
          mimeType: "video/mp4",
          filename: "demo.mp4",
        },
      },
    );

    const instance = await activate().providers[KIMI_CODE_PROVIDER_ID].createInstance(ctx);
    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "kimi-for-coding", profile: undefined },
      knobs: {},
      system: ["Be concise."],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Describe this clip" },
            // Omit part.mimeType so MIME resolution relies on ctx.assets.read().mimeType
            { type: "video", asset: { id: "vid-1", mimeType: "video/mp4" } },
          ],
        },
      ],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    assert.equal(
      events.some((e) => e.type === "error"),
      false,
    );
    assert.equal(uploadCount, 1);
    assert.match(uploadedBody, /name="purpose"\r\n\r\nvideo/);
    const messages = capturedChatBodies[0]?.messages as Array<{
      role: string;
      content: Array<{ type: string; video_url?: { url: string } }>;
    }>;
    const videoPart = messages
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .find((part) => part.type === "video_url");
    assert.deepEqual(videoPart, {
      type: "video_url",
      video_url: { url: "ms://kc_vid_99" },
    });
    const text = events
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "Kimi Code ready.");
  });

  it("exposes kimi-code-search MCP server calling /search", async () => {
    let seenBody: Record<string, unknown> | undefined;
    const { baseUrl } = await startServer(async (req, res) => {
      if (req.url === "/coding/v1/search" && req.method === "POST") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        seenBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            search_results: [
              {
                title: "Kimi Code Docs",
                url: "https://www.kimi.com/coding",
                site_name: "kimi.com",
                date: "2026-01-01",
                snippet: "Coding endpoint docs",
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const ext = activate();
    assert.equal(typeof ext.mcpServers[KIMI_CODE_SEARCH_MCP_SERVER_NAME], "function");

    const accessor = {
      async listInstances() {
        return [{ instanceId: "kimi-code", provider: "kimi-code", config: { baseUrl } }];
      },
      async getInstanceConfig() {
        return { baseUrl };
      },
      async getCredential() {
        return "sk-kimi-search";
      },
    };
    assert.ok(createKimiCodeSearchMcpServer({ providerInstances: accessor }));
    const out = await executeKimiCodeWebSearch(
      { query: "Kimi Code API" },
      { providerInstances: accessor },
    );

    assert.deepEqual(seenBody, { text_query: "Kimi Code API" });
    assert.deepEqual(out.structuredContent, {
      results: [
        {
          title: "Kimi Code Docs",
          url: "https://www.kimi.com/coding",
          site: "kimi.com",
          time: "2026-01-01",
          snippet: "Coding endpoint docs",
        },
      ],
    });
  });

  it("relies strictly on dynamic catalog metadata without global model knowledge fallback", async () => {
    const profiles = parseKimiCodeCatalogPayload({
      object: "list",
      data: [
        {
          id: "kimi-k3.1-pro",
          display_name: "Dynamic K3.1",
          modalities: { input: ["text", "image", "video"] },
          limit: { context: 524288 },
          reasoning: { type: "only" },
        },
        {
          id: "kimi-k2.5",
          display_name: "Dynamic K2.5",
          modalities: { input: ["text"] },
          limit: { context: 262144 },
          reasoning: {
            type: "only",
            effort: { valid: ["low", "high"], default: "low" },
          },
        },
      ],
    });

    assert.deepEqual(profiles, [
      {
        name: "kimi-k3.1-pro",
        displayName: "Dynamic K3.1",
        capabilities: ["languageModel", "image", "video"],
        contextLength: 524288,
        thinking: { always: true },
      },
      {
        name: "kimi-k2.5",
        displayName: "Dynamic K2.5",
        capabilities: ["languageModel"],
        contextLength: 262144,
        thinking: { always: true },
        effort: { values: ["low", "high"], default: "low" },
      },
    ]);

    const instance = await activate().providers[KIMI_CODE_PROVIDER_ID].createInstance(
      createTestContext({ site: "intl" }),
    );
    assert.equal(instance.describeModel, undefined);
  });
});
