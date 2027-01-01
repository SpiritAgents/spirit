import assert from "node:assert/strict";
import { json as readJson } from "node:stream/consumers";
import { GoogleAuth } from "google-auth-library";
import { afterEach, describe, it, vi } from "vitest";

import { ProviderContractError, type ProviderStreamEvent } from "@spiritagent/provider";

import { providerFixture } from "../../../../packages/provider/test/fixture.js";
import { buildVertexAuthCacheKey, clearVertexGoogleAuthCache } from "./auth-cache.js";
import { listVertexPublisherModels, parseVertexCatalogPayload } from "./catalog.js";
import { vertexApiBaseFromProjectAndLocation } from "./endpoints.js";
import { activate, GOOGLE_VERTEX_AI_PROVIDER_ID } from "./extension.js";
import {
  buildGeminiThinkingConfigForEffort,
  buildVertexModelMessages,
  buildVertexTurnProviderOptions,
  classifyVertexError,
} from "./vertex-stream.js";

describe("google-vertex-ai provider extension", () => {
  const { startServer, createTestContext } = providerFixture("google-vertex-ai", "");

  afterEach(() => {
    vi.restoreAllMocks();
    clearVertexGoogleAuthCache();
  });

  it("streams Gemini in Express mode and disables tool selection only for predictions", async () => {
    const capturedRequests: Array<{
      url: string;
      headers: Record<string, unknown>;
      body: unknown;
    }> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      capturedRequests.push({
        url: req.url ?? "",
        headers: req.headers,
        body: await readJson(req),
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

    for (const purpose of ["agent", "composer-prediction"] as const) {
      let text = "";
      for await (const event of instance.chat!.streamTurn({
        purpose,
        model: { name: "gemini-2.5-pro", profile: undefined },
        knobs: { effort: "high" },
        system: ["Be brief."],
        messages: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
        tools: [
          {
            name: "inspect",
            description: "Inspect a file",
            inputSchema: { type: "object", properties: {} },
          },
        ],
        signal: new AbortController().signal,
      })) {
        if (event.type === "text-delta") text += event.delta;
      }
      assert.equal(text, "Vertex express reply.");
    }

    assert.equal(capturedRequests[0]?.headers["x-goog-api-key"], "vertex-express-key");

    const [agent, prediction] = capturedRequests.map(({ body }) => body) as Array<{
      generationConfig?: {
        thinkingConfig?: { thinkingBudget?: number; includeThoughts?: boolean };
      };
      tools?: { functionDeclarations?: { name: string }[] }[];
      toolConfig?: { functionCallingConfig?: { mode?: string } };
    }>;
    assert.equal(agent.generationConfig?.thinkingConfig?.thinkingBudget, 8192);
    assert.equal(agent.generationConfig?.thinkingConfig?.includeThoughts, true);
    assert.equal(agent.tools?.[0]?.functionDeclarations?.[0]?.name, "inspect");
    assert.deepEqual(prediction.tools, agent.tools);
    assert.equal(agent.toolConfig?.functionCallingConfig?.mode, "AUTO");
    assert.equal(prediction.toolConfig?.functionCallingConfig?.mode, "NONE");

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
    assert.deepEqual(
      buildGeminiThinkingConfigForEffort("publishers/google/models/gemini-helium", "minimal"),
      { thinkingLevel: "minimal" },
    );
    assert.deepEqual(buildGeminiThinkingConfigForEffort("gemini-helium", "xhigh"), {
      thinkingLevel: "xhigh",
      includeThoughts: true,
    });

    const parsed = parseVertexCatalogPayload({
      publisherModels: [{ name: "publishers/google/models/gemini-2.5-pro" }],
    });
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]?.name, "gemini-2.5-pro");
  });

  it("selects lowest allowed effort when thinking is off, replays producer-scoped thoughtSignature, and avoids undeclared serviceAccountJson slot", async () => {
    const turnFor = (modelName: string) =>
      buildVertexTurnProviderOptions({
        purpose: "agent",
        model: { name: modelName, profile: undefined },
        knobs: { thinking: false },
        system: [],
        messages: [],
        tools: [],
        signal: new AbortController().signal,
      });

    assert.deepEqual(turnFor("gemini-2.5-flash"), {
      vertex: { thinkingConfig: { thinkingBudget: 0 } },
    });
    assert.deepEqual(turnFor("gemini-2.5-pro"), {
      vertex: { thinkingConfig: { thinkingBudget: 1024, includeThoughts: true } },
    });
    assert.deepEqual(turnFor("gemini-3-flash-preview"), {
      vertex: { thinkingConfig: { thinkingLevel: "minimal" } },
    });
    assert.deepEqual(turnFor("gemini-3.7-flash"), {
      vertex: { thinkingConfig: { thinkingLevel: "low", includeThoughts: true } },
    });
    assert.deepEqual(turnFor("gemini-3.1-pro-preview"), {
      vertex: { thinkingConfig: { thinkingLevel: "low", includeThoughts: true } },
    });
    assert.deepEqual(turnFor("gemini-4-neon"), {
      vertex: { thinkingConfig: { thinkingLevel: "low", includeThoughts: true } },
    });
    assert.deepEqual(turnFor("gemini-helium"), {
      vertex: { thinkingConfig: { thinkingLevel: "minimal" } },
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

  it("distinguishes empty pages from invalid responses and rejects pagination cycles", async () => {
    assert.deepEqual(parseVertexCatalogPayload({ publisherModels: [] }), []);
    assert.deepEqual(parseVertexCatalogPayload({}), []);
    assert.deepEqual(parseVertexCatalogPayload({ nextPageToken: "" }), []);
    for (const malformed of [{ error: "bad" }, { publisherModels: "invalid" }]) {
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

  it("caches GoogleAuth clients across turns and catalog calls, invalidates on credential rotation or 401, and replays multi-tool state without O(K^2) copies", async () => {
    let clientInits = 0;
    let tokenSeq = 0;
    vi.spyOn(GoogleAuth.prototype, "getClient").mockImplementation(async function (
      this: GoogleAuth,
    ) {
      if (this.cachedCredential) {
        return this.cachedCredential;
      }
      clientInits += 1;
      const issued = `ya29.cached-${++tokenSeq}`;
      const fakeClient = {
        async getAccessToken() {
          return { token: issued };
        },
      };
      this.cachedCredential = fakeClient as never;
      return fakeClient as never;
    });

    const seenAuthHeaders: string[] = [];
    let return401Next = false;
    const { baseUrl } = await startServer(async (req, res) => {
      seenAuthHeaders.push(req.headers.authorization ?? "");
      for await (const chunk of req) {
        void chunk;
      }
      if (return401Next) {
        return401Next = false;
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: 401, message: "Unauthorized" } }));
        return;
      }
      if (req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            publisherModels: [{ name: "publishers/google/models/gemini-2.5-pro" }],
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        `data: ${JSON.stringify({
          candidates: [
            { content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" },
          ],
          usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
        })}\n\n`,
      );
    });

    let activePrivateKey = "-----BEGIN PRIVATE KEY-----\nKEY_ONE\n-----END PRIVATE KEY-----\n";
    const ctx = createTestContext({
      authMode: "service-account",
      project: "cache-proj",
      location: "us-central1",
      baseUrl: `${baseUrl}/v1/projects/cache-proj/locations/us-central1`,
    });
    ctx.credentials.get = async (slot) => {
      if (slot === "clientEmail") return "svc@cache-proj.iam.gserviceaccount.com";
      if (slot === "privateKey") return activePrivateKey;
      return undefined;
    };

    const instance = await activate().providers[GOOGLE_VERTEX_AI_PROVIDER_ID].createInstance(ctx);
    const runTurn = async () => {
      for await (const _ of instance.chat!.streamTurn({
        purpose: "agent",
        model: { name: "gemini-2.5-pro", profile: undefined },
        knobs: {},
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        tools: [],
        signal: new AbortController().signal,
      })) {
        // drain
      }
    };

    // 2 turns + 1 catalog call share a single GoogleAuth client initialization
    await runTurn();
    await runTurn();
    await instance.catalog!.list(new AbortController().signal);
    assert.equal(clientInits, 1);
    assert.deepEqual(seenAuthHeaders, [
      "Bearer ya29.cached-1",
      "Bearer ya29.cached-1",
      "Bearer ya29.cached-1",
    ]);

    // 401 response evicts the cached auth client so the next turn re-initializes
    return401Next = true;
    await runTurn();
    await runTurn();
    assert.equal(clientInits, 2);
    assert.equal(seenAuthHeaders.at(-1), "Bearer ya29.cached-2");

    // 401 on catalog.list also invalidates the cached streamTurn provider (no stale AuthClient reuse)
    return401Next = true;
    await assert.rejects(
      () => instance.catalog!.list(new AbortController().signal),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "auth",
    );
    await runTurn();
    assert.equal(clientInits, 3);
    assert.equal(seenAuthHeaders.at(-1), "Bearer ya29.cached-3");

    // Rotating the private key produces a new cache key and re-initializes immediately
    activePrivateKey = "-----BEGIN PRIVATE KEY-----\nKEY_TWO\n-----END PRIVATE KEY-----\n";
    await runTurn();
    assert.equal(clientInits, 4);
    assert.equal(seenAuthHeaders.at(-1), "Bearer ya29.cached-4");

    // ADC cache key tracks CLOUDSDK_CONFIG and GOOGLE_CLOUD_QUOTA_PROJECT changes
    const prevCloudSdk = process.env.CLOUDSDK_CONFIG;
    const prevQuotaProj = process.env.GOOGLE_CLOUD_QUOTA_PROJECT;
    try {
      process.env.CLOUDSDK_CONFIG = "/cfg-a";
      process.env.GOOGLE_CLOUD_QUOTA_PROJECT = "quota-a";
      const k1 = buildVertexAuthCacheKey({ project: "p1" });
      process.env.CLOUDSDK_CONFIG = "/cfg-b";
      const k2 = buildVertexAuthCacheKey({ project: "p1" });
      process.env.GOOGLE_CLOUD_QUOTA_PROJECT = "quota-b";
      const k3 = buildVertexAuthCacheKey({ project: "p1" });
      assert.notEqual(k1, k2);
      assert.notEqual(k2, k3);
    } finally {
      if (prevCloudSdk === undefined) delete process.env.CLOUDSDK_CONFIG;
      else process.env.CLOUDSDK_CONFIG = prevCloudSdk;
      if (prevQuotaProj === undefined) delete process.env.GOOGLE_CLOUD_QUOTA_PROJECT;
      else process.env.GOOGLE_CLOUD_QUOTA_PROJECT = prevQuotaProj;
    }

    // Multi-tool providerState replay preserves each signature and ignores prototype properties
    const multiToolAssistant = {
      role: "assistant" as const,
      content: [
        {
          type: "tool-call" as const,
          toolCallId: "tc_a",
          toolName: "read_file",
          arguments: { path: "a" },
        },
        {
          type: "tool-call" as const,
          toolCallId: "tc_b",
          toolName: "read_file",
          arguments: { path: "b" },
        },
        {
          type: "tool-call" as const,
          toolCallId: "toString",
          toolName: "read_file",
          arguments: { path: "c" },
        },
      ],
      providerState: {
        producer: { instanceId: "google-vertex-ai", model: "gemini-3.1-pro-preview" },
        data: {
          toolCallSignatures: { tc_a: "sig-a", tc_b: "sig-b" },
          reasoningParts: [{ type: "reasoning", text: "Step", thoughtSignature: "sig-r" }],
        },
      },
    };
    const built = await buildVertexModelMessages({
      messages: [multiToolAssistant],
      assets: ctx.assets,
      producerScope: { instanceId: "google-vertex-ai", model: "gemini-3.1-pro-preview" },
    });
    const parts = (built[0] as { content: Array<Record<string, unknown>> }).content;
    assert.deepEqual(parts[0]?.providerOptions, { vertex: { thoughtSignature: "sig-r" } });
    assert.deepEqual(parts[1]?.providerOptions, { vertex: { thoughtSignature: "sig-a" } });
    assert.deepEqual(parts[2]?.providerOptions, { vertex: { thoughtSignature: "sig-b" } });
    assert.equal(parts[3]?.providerOptions, undefined);
  });
});
