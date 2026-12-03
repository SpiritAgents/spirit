import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import {
  activate,
  buildGeminiThinkingConfigForEffort,
  GOOGLE_PROVIDER_ID,
  parseGoogleCatalogPayload,
} from "./extension.js";
import { migrateLegacyGoogleConfig } from "./migrate.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "AIza-test" },
): ProviderInstanceContext {
  return {
    instanceId: "google",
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

describe("google provider extension", () => {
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
    return { baseUrl: `http://127.0.0.1:${port}/v1beta` };
  }

  it("streams Gemini with generation-aware thinkingConfig and lists native models", async () => {
    const generateBodies: Array<Record<string, unknown>> = [];
    const seenKeys: Array<string | string[] | undefined> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (url.pathname === "/v1beta/models" && req.method === "GET") {
        seenKeys.push(req.headers["x-goog-api-key"]);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            models: [
              {
                name: "models/gemini-2.5-pro",
                displayName: "Gemini 2.5 Pro",
                inputTokenLimit: 1048576,
                outputTokenLimit: 65536,
                supportedGenerationMethods: ["generateContent"],
              },
              {
                name: "models/text-embedding-004",
                displayName: "Embedding",
                supportedGenerationMethods: ["embedContent"],
              },
            ],
          }),
        );
        return;
      }

      if (url.pathname.includes(":streamGenerateContent") && req.method === "POST") {
        generateBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            candidates: [
              {
                content: {
                  role: "model",
                  parts: [{ text: "Gemini ready." }],
                },
                finishReason: "STOP",
              },
            ],
            usageMetadata: {
              promptTokenCount: 12,
              candidatesTokenCount: 4,
              totalTokenCount: 16,
            },
          })}\n\n`,
        );
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[GOOGLE_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl }, { apiKey: "AIza-live" }),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.name, "gemini-2.5-pro");
    assert.equal(models[0]?.contextLength, 1048576);
    assert.equal(models[0]?.outputLimit, 65536);
    assert.equal(seenKeys[0], "AIza-live");

    const events: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "gemini-2.5-pro", profile: undefined },
      knobs: { effort: "high" },
      system: ["Be helpful."],
      messages: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(ev);
    }

    const genConfig = generateBodies[0]?.generationConfig as
      | { thinkingConfig?: { thinkingBudget?: number; includeThoughts?: boolean } }
      | undefined;
    assert.equal(genConfig?.thinkingConfig?.thinkingBudget, 8192);
    assert.equal(genConfig?.thinkingConfig?.includeThoughts, true);

    const text = events
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "Gemini ready.");

    // Code completion suppresses thinking
    const ccEvents: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn({
      purpose: "code-completion",
      model: { name: "gemini-2.5-flash", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "const x =" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      ccEvents.push(ev);
    }
    assert.ok(ccEvents.some((e) => e.type === "finish"));
    const ccConfig = generateBodies[1]?.generationConfig as
      | { thinkingConfig?: { thinkingBudget?: number } }
      | undefined;
    assert.equal(ccConfig?.thinkingConfig?.thinkingBudget, 0);
  });

  it("maps Gemini 3 thinkingLevel vs Gemini 2.5 thinkingBudget and migrates legacy config", () => {
    assert.deepEqual(buildGeminiThinkingConfigForEffort("gemini-3-flash", "minimal"), {
      thinkingLevel: "minimal",
    });
    assert.deepEqual(buildGeminiThinkingConfigForEffort("gemini-3.5-pro", "xhigh"), {
      thinkingLevel: "xhigh",
      includeThoughts: true,
    });
    assert.deepEqual(buildGeminiThinkingConfigForEffort("gemini-2.5-flash", "none"), {
      thinkingBudget: 0,
    });

    const parsed = parseGoogleCatalogPayload({
      models: [
        {
          name: "models/gemini-2.5-flash-001",
          baseModelId: "gemini-2.5-flash",
          supportedGenerationMethods: ["generateContent"],
        },
      ],
    });
    assert.equal(parsed[0]?.name, "gemini-2.5-flash");

    assert.deepEqual(
      migrateLegacyGoogleConfig({
        id: "google",
        apiBase: "https://generativelanguage.googleapis.com/v1beta/openai",
      }),
      { config: { baseUrl: "https://generativelanguage.googleapis.com/v1beta" } },
    );
  });
});
