import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import {
  ProviderContractError,
  type ProviderInstanceContext,
  type ProviderStreamEvent,
} from "@spiritagent/provider";

import { listVertexPublisherModels, parseVertexCatalogPayload } from "./catalog.js";
import {
  DEFAULT_VERTEX_EXPRESS_BASE_URL,
  extractVertexProjectAndLocationFromApiBase,
  vertexApiBaseFromProjectAndLocation,
} from "./endpoints.js";
import { activate, GOOGLE_VERTEX_AI_PROVIDER_ID } from "./extension.js";
import { migrateLegacyVertexConfig } from "./migrate.js";
import { buildGeminiThinkingConfigForEffort } from "./vertex-stream.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = {},
): ProviderInstanceContext {
  return {
    instanceId: "google-vertex-ai",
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

describe("google-vertex-ai provider extension", () => {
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
    return { baseUrl: `http://127.0.0.1:${port}` };
  }

  it("streams Gemini in Express mode with thinkingConfig and rejects catalog listing", async () => {
    const capturedRequests: Array<{
      url: string;
      headers: Record<string, unknown>;
      body: unknown;
    }> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      capturedRequests.push({
        url: req.url ?? "",
        headers: req.headers,
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
      });

      res.writeHead(200, { "content-type": "text/event-stream" });
      const ssePayload = {
        candidates: [
          {
            content: {
              role: "model",
              parts: [{ text: "Vertex express reply." }],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata: {
          promptTokenCount: 12,
          candidatesTokenCount: 4,
          totalTokenCount: 16,
        },
      };
      res.write(`data: ${JSON.stringify(ssePayload)}\n\n`);
      res.end();
    });

    const instance = await activate().providers[GOOGLE_VERTEX_AI_PROVIDER_ID].createInstance(
      createTestContext(
        { authMode: "express", baseUrl: `${baseUrl}/v1/publishers/google` },
        { apiKey: "vertex-express-key" },
      ),
    );

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "gemini-2.5-pro", profile: undefined },
      knobs: { effort: "high" },
      system: ["Be brief."],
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
    assert.equal(text, "Vertex express reply.");
    assert.equal(capturedRequests[0]?.headers["x-goog-api-key"], "vertex-express-key");

    const sentBody = capturedRequests[0]?.body as {
      generationConfig?: {
        thinkingConfig?: { thinkingBudget?: number; includeThoughts?: boolean };
      };
    };
    assert.equal(sentBody.generationConfig?.thinkingConfig?.thinkingBudget, 8192);
    assert.equal(sentBody.generationConfig?.thinkingConfig?.includeThoughts, true);

    await instance.testConnection!(new AbortController().signal);

    await assert.rejects(
      () => instance.catalog!.list(new AbortController().signal),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "invalid-request",
    );
  });

  it("paginates publisher models catalog and enriches entries with model knowledge", async () => {
    const requestedUrls: string[] = [];
    const { baseUrl } = await startServer((req, res) => {
      requestedUrls.push(req.url ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      if ((req.url ?? "").includes("pageToken=next-2")) {
        res.end(
          JSON.stringify({
            publisherModels: [
              {
                name: "publishers/google/models/gemini-2.5-flash",
                displayName: "Gemini 2.5 Flash",
                inputTokenLimit: 1048576,
                outputTokenLimit: 65536,
              },
            ],
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          publisherModels: [
            {
              name: "publishers/google/models/gemini-2.5-pro",
              displayName: "Gemini 2.5 Pro",
              inputTokenLimit: 1048576,
              outputTokenLimit: 65536,
            },
          ],
          nextPageToken: "next-2",
        }),
      );
    });

    const models = await listVertexPublisherModels({
      project: "demo-project",
      location: "us-central1",
      baseUrl: `${baseUrl}/v1/projects/demo-project/locations/us-central1`,
      fetch: globalThis.fetch,
      signal: new AbortController().signal,
      getAccessToken: async () => "ya29.test-token",
    });

    assert.equal(requestedUrls.length, 2);
    assert.equal(models.length, 2);
    assert.equal(models[0]?.name, "gemini-2.5-flash");
    assert.equal(models[1]?.name, "gemini-2.5-pro");
    assert.equal(models[1]?.contextLength, 1048576);
  });

  it("parses endpoints, thinking config, catalog payloads, and migrates legacy configs", () => {
    assert.equal(
      vertexApiBaseFromProjectAndLocation("my-proj", "global"),
      "https://aiplatform.googleapis.com/v1/projects/my-proj/locations/global",
    );
    assert.deepEqual(
      extractVertexProjectAndLocationFromApiBase(
        "https://us-central1-aiplatform.googleapis.com/v1/projects/my-proj/locations/us-central1",
      ),
      { project: "my-proj", location: "us-central1" },
    );

    assert.deepEqual(buildGeminiThinkingConfigForEffort("gemini-3-pro-preview", "high"), {
      thinkingLevel: "high",
      includeThoughts: true,
    });

    const parsed = parseVertexCatalogPayload({
      publisherModels: [{ name: "publishers/google/models/gemini-2.5-pro" }],
    });
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]?.name, "gemini-2.5-pro");

    const migratedSa = migrateLegacyVertexConfig({
      id: "google-vertex-ai",
      apiBase:
        "https://europe-west4-aiplatform.googleapis.com/v1/projects/acme-prod/locations/europe-west4",
    });
    assert.deepEqual(migratedSa, {
      config: {
        authMode: "service-account",
        project: "acme-prod",
        location: "europe-west4",
      },
      credentialSlotRename: {
        vertexClientEmail: "clientEmail",
        vertexPrivateKey: "privateKey",
      },
    });

    const migratedExpress = migrateLegacyVertexConfig({
      id: "google-vertex-ai",
      apiBase: DEFAULT_VERTEX_EXPRESS_BASE_URL,
    });
    assert.deepEqual(migratedExpress.config, { authMode: "express" });
  });
});
