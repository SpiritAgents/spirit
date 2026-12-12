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
import { vertexApiBaseFromProjectAndLocation } from "./endpoints.js";
import { activate, GOOGLE_VERTEX_AI_PROVIDER_ID } from "./extension.js";
import {
  buildGeminiThinkingConfigForEffort,
  buildVertexModelMessages,
  buildVertexTurnProviderOptions,
  classifyVertexError,
} from "./vertex-stream.js";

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

  it("parses endpoints, thinking config, and catalog payloads", () => {
    assert.equal(
      vertexApiBaseFromProjectAndLocation("my-proj", "global"),
      "https://aiplatform.googleapis.com/v1/projects/my-proj/locations/global",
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
  });

  it("selects lowest allowed effort on code-completion and thinking-off, replays producer-scoped thoughtSignature, and avoids undeclared serviceAccountJson slot", async () => {
    const turnFor = (
      modelName: string,
      purpose: "agent" | "code-completion",
      knobs: { thinking?: boolean } = {},
    ) =>
      buildVertexTurnProviderOptions({
        purpose,
        model: { name: modelName, profile: undefined },
        knobs,
        system: [],
        messages: [],
        tools: [],
        signal: new AbortController().signal,
      });

    assert.deepEqual(turnFor("gemini-2.5-flash", "code-completion"), {
      vertex: { thinkingConfig: { thinkingBudget: 0 } },
    });
    assert.deepEqual(turnFor("gemini-2.5-pro", "code-completion"), {
      vertex: { thinkingConfig: { thinkingBudget: 1024, includeThoughts: true } },
    });
    assert.deepEqual(turnFor("gemini-3-flash-preview", "code-completion"), {
      vertex: { thinkingConfig: { thinkingLevel: "minimal" } },
    });
    assert.deepEqual(turnFor("gemini-3.7-flash", "code-completion"), {
      vertex: { thinkingConfig: { thinkingLevel: "low", includeThoughts: true } },
    });
    assert.deepEqual(turnFor("gemini-3.1-pro-preview", "agent", { thinking: false }), {
      vertex: { thinkingConfig: { thinkingLevel: "low", includeThoughts: true } },
    });
    assert.deepEqual(turnFor("gemini-4-neon", "code-completion"), {
      vertex: { thinkingConfig: { thinkingLevel: "low", includeThoughts: true } },
    });

    const assistantWithSig = {
      role: "assistant" as const,
      content: [
        {
          type: "tool-call" as const,
          toolCallId: "tc_1",
          toolName: "read_file",
          arguments: { path: "a.ts" },
        },
      ],
      providerState: {
        producer: { instanceId: "google-vertex-ai", model: "gemini-3.1-pro-preview" },
        data: {
          toolCallSignatures: { tc_1: "sig-abc" },
          reasoningParts: [{ type: "reasoning", text: "Plan", thoughtSignature: "sig-r1" }],
        },
      },
    };

    const replayedSame = await buildVertexModelMessages({
      messages: [assistantWithSig],
      assets: createTestContext({}).assets,
      producerScope: { instanceId: "google-vertex-ai", model: "gemini-3.1-pro-preview" },
    });
    const sameContent = (replayedSame[0] as { content: Array<Record<string, unknown>> }).content;
    assert.deepEqual(sameContent[0]?.providerOptions, { vertex: { thoughtSignature: "sig-r1" } });
    assert.deepEqual(sameContent[1]?.providerOptions, { vertex: { thoughtSignature: "sig-abc" } });

    const replayedForeign = await buildVertexModelMessages({
      messages: [assistantWithSig],
      assets: createTestContext({}).assets,
      producerScope: { instanceId: "other-instance", model: "gemini-3.1-pro-preview" },
    });
    const foreignContent = (replayedForeign[0] as { content: Array<Record<string, unknown>> })
      .content;
    assert.equal(foreignContent.length, 1);
    assert.equal(foreignContent[0]?.providerOptions, undefined);

    const replayedProviderTool = await buildVertexModelMessages({
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "provider-tool",
              id: "ws_1",
              name: "web_search",
              status: "done",
              output: { action: { type: "search", query: "vertex docs" } },
            },
            { type: "text", text: "Answer." },
          ],
        },
      ],
      assets: createTestContext({}).assets,
    });
    assert.deepEqual((replayedProviderTool[0] as { content: unknown }).content, [
      {
        type: "text",
        text: '<provider_tool_history>\n- web_search [done]: search "vertex docs"\n</provider_tool_history>\n\nAnswer.',
      },
    ]);

    // Ensure service-account resolution never queries undeclared `serviceAccountJson` slot
    const requestedSlots: string[] = [];
    const ctx = createTestContext({
      authMode: "service-account",
      project: "demo-proj",
      location: "us-central1",
    });
    ctx.credentials.get = async (slot) => {
      requestedSlots.push(slot);
      return undefined;
    };
    const instance = await activate().providers[GOOGLE_VERTEX_AI_PROVIDER_ID].createInstance(ctx);
    await assert.rejects(() => instance.testConnection!(new AbortController().signal));
    assert.deepEqual(requestedSlots.sort(), ["clientEmail", "privateKey"]);
  });

  it("extracts thoughtSignature providerState for reasoning and tool calls and normalizes usage via shared stream bridge", async () => {
    const { baseUrl } = await startServer(async (req, res) => {
      for await (const chunk of req) {
        void chunk;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const ssePayload = {
        candidates: [
          {
            content: {
              role: "model",
              parts: [
                { thought: true, text: "Inspecting file.", thoughtSignature: "sig-thought-1" },
                {
                  functionCall: {
                    name: "read_file",
                    args: { path: "README.md" },
                  },
                  thoughtSignature: "sig-tool-1",
                },
              ],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata: {
          promptTokenCount: 80,
          candidatesTokenCount: 20,
          thoughtsTokenCount: 15,
          cachedContentTokenCount: 40,
          totalTokenCount: 115,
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
      model: { name: "gemini-3.1-pro-preview", profile: undefined },
      knobs: { effort: "high" },
      system: ["Be brief."],
      messages: [{ role: "user", content: [{ type: "text", text: "Read README" }] }],
      tools: [
        {
          name: "read_file",
          description: "Read a file",
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
      ],
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    const finish = events.find((e) => e.type === "finish");
    assert.ok(finish && finish.type === "finish");
    assert.equal(finish.result.finishReason, "tool-calls");
    assert.equal(finish.result.usage.inputTokens, 80);
    assert.equal(finish.result.usage.reasoningTokens, 15);
    assert.equal(finish.result.usage.cacheReadTokens, 40);

    const toolCallId = finish.result.assistant.toolCalls?.[0]?.id;
    assert.ok(toolCallId);
    assert.deepEqual(finish.result.providerState?.data.toolCallSignatures, {
      [toolCallId]: "sig-tool-1",
    });
    assert.deepEqual(finish.result.providerState?.data.reasoningParts, [
      { type: "reasoning", text: "Inspecting file.", thoughtSignature: "sig-thought-1" },
    ]);

    const overflow = classifyVertexError(
      new Error("Input token count exceeds the maximum number of tokens allowed."),
      false,
    );
    assert.equal(overflow.kind, "context-overflow");
    assert.equal(overflow.retryable, false);
  });

  it("classifies array-wrapped HTTP 400 stream errors as context-overflow with upstream message", async () => {
    const { baseUrl } = await startServer(async (req, res) => {
      for await (const chunk of req) {
        void chunk;
      }
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify([
          {
            error: {
              code: 400,
              message:
                "The input token count (2000000) exceeds the maximum number of tokens allowed (1048576).",
              status: "INVALID_ARGUMENT",
            },
          },
        ]),
      );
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
      model: { name: "gemini-3.1-pro-preview", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    const errorEvent = events.find((e) => e.type === "error");
    assert.ok(errorEvent && errorEvent.type === "error");
    assert.equal(errorEvent.error.kind, "context-overflow");
    assert.equal(errorEvent.error.retryable, false);
    assert.match(errorEvent.error.message, /exceeds the maximum number of tokens allowed/u);
  });

  it("validates catalog payloads and rejects repeated pagination tokens", async () => {
    assert.deepEqual(parseVertexCatalogPayload({ publisherModels: [] }), []);
    assert.deepEqual(parseVertexCatalogPayload({}), []);
    assert.deepEqual(parseVertexCatalogPayload({ nextPageToken: "" }), []);
    for (const malformed of [
      null,
      "bad",
      42,
      [],
      { error: "bad" },
      { publisherModels: "invalid" },
    ]) {
      assert.throws(
        () => parseVertexCatalogPayload(malformed),
        (err: unknown) =>
          err instanceof ProviderContractError && err.kind === "server" && err.retryable === true,
      );
    }

    const { baseUrl } = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          publisherModels: [{ name: "publishers/google/models/gemini-2.5-pro" }],
          nextPageToken: "loop-tok",
        }),
      );
    });

    await assert.rejects(
      () =>
        listVertexPublisherModels({
          project: "demo-project",
          location: "us-central1",
          baseUrl: `${baseUrl}/v1/projects/demo-project/locations/us-central1`,
          fetch: globalThis.fetch,
          signal: new AbortController().signal,
          getAccessToken: async () => "ya29.test-token",
        }),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "server",
    );
  });
});
