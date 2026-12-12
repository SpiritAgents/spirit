import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import {
  isProviderContractError,
  type ProviderInstanceContext,
  type ProviderStreamEvent,
} from "@spiritagent/provider";

import {
  activate,
  DEFAULT_MISTRAL_BASE_URL,
  MISTRAL_PROVIDER_ID,
  parseMistralCatalogPayload,
  readMistralProviderConfig,
} from "./extension.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "mistral-test-key" },
  customFetch: typeof globalThis.fetch = globalThis.fetch,
): ProviderInstanceContext {
  return {
    instanceId: "mistral",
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
    fetch: customFetch,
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

describe("mistral provider extension", () => {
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

  describe("readMistralProviderConfig", () => {
    it("falls back to the default base URL when omitted or blank", () => {
      assert.deepEqual(readMistralProviderConfig({}), { baseUrl: DEFAULT_MISTRAL_BASE_URL });
      assert.deepEqual(readMistralProviderConfig({ baseUrl: "   " }), {
        baseUrl: DEFAULT_MISTRAL_BASE_URL,
      });
    });

    it("trims whitespace and strips trailing slashes from custom base URLs", () => {
      assert.deepEqual(readMistralProviderConfig({ baseUrl: "  https://proxy.example/v1///  " }), {
        baseUrl: "https://proxy.example/v1",
      });
    });
  });

  describe("parseMistralCatalogPayload", () => {
    it("returns an empty array for valid empty catalogs and throws ProviderContractError for malformed payloads", () => {
      assert.deepEqual(parseMistralCatalogPayload({ data: [] }), []);
      for (const malformed of [null, "bad", 42, [], {}, { error: "bad" }, { data: "invalid" }]) {
        assert.throws(
          () => parseMistralCatalogPayload(malformed),
          (err: unknown) =>
            isProviderContractError(err) &&
            err.providerError.kind === "server" &&
            err.providerError.retryable === true,
        );
      }
    });

    it("filters non-chat models, maps vision and metadata, deduplicates, and sorts by name", () => {
      const profiles = parseMistralCatalogPayload({
        data: [
          null,
          { id: "   ", capabilities: { completion_chat: true } },
          {
            id: "example-embed",
            name: "Example Embed",
            capabilities: { completion_chat: false },
          },
          {
            id: "example-no-caps",
            name: "No Capabilities",
          },
          {
            id: "example-vision",
            name: "Example Vision",
            description: "Multimodal chat model",
            max_context_length: 128000.9,
            capabilities: { completion_chat: true, vision: true },
          },
          {
            id: " example-chat ",
            name: "Example Chat",
            description: "   ",
            max_context_length: -10,
            capabilities: { completion_chat: true, vision: false },
          },
          {
            id: "example-chat",
            name: "Duplicate Should Be Ignored",
            max_context_length: 64000,
            capabilities: { completion_chat: true, vision: true },
          },
        ],
      });

      assert.equal(profiles.length, 2);
      assert.deepEqual(
        profiles.map((p) => p.name),
        ["example-chat", "example-vision"],
      );

      const chat = profiles[0]!;
      assert.equal(chat.displayName, "Example Chat");
      assert.equal(chat.description, undefined);
      assert.equal(chat.contextLength, undefined);
      assert.deepEqual(chat.capabilities, ["languageModel"]);

      const vision = profiles[1]!;
      assert.equal(vision.displayName, "Example Vision");
      assert.equal(vision.description, "Multimodal chat model");
      assert.equal(vision.contextLength, 128000);
      assert.deepEqual(vision.capabilities, ["languageModel", "image"]);
    });
  });

  describe("credentials and HTTP error classification", () => {
    it("throws a non-retryable auth error when API key is missing or blank", async () => {
      const instance = await activate().providers[MISTRAL_PROVIDER_ID]!.createInstance(
        createTestContext({ baseUrl: "http://127.0.0.1:1/v1" }, { apiKey: "   " }),
      );

      await assert.rejects(
        () => instance.catalog!.list(new AbortController().signal),
        (err: unknown) =>
          isProviderContractError(err) &&
          err.providerError.kind === "auth" &&
          err.providerError.retryable === false,
      );

      await assert.rejects(
        () => instance.testConnection!(new AbortController().signal),
        (err: unknown) =>
          isProviderContractError(err) &&
          err.providerError.kind === "auth" &&
          err.providerError.retryable === false,
      );
    });

    it("classifies 401, 429, and 503 HTTP errors and preserves response details", async () => {
      let nextStatus = 401;
      let nextBody = "Invalid token";

      const { baseUrl } = await startServer((_req, res) => {
        res.writeHead(nextStatus, { "content-type": "text/plain" });
        res.end(nextBody);
      });

      const instance = await activate().providers[MISTRAL_PROVIDER_ID]!.createInstance(
        createTestContext({ baseUrl }),
      );

      await assert.rejects(
        () => instance.testConnection!(new AbortController().signal),
        (err: unknown) =>
          isProviderContractError(err) &&
          err.providerError.kind === "auth" &&
          err.providerError.retryable === false &&
          err.providerError.message === "Invalid token" &&
          err.providerError.detail?.status === 401,
      );

      nextStatus = 429;
      nextBody = "";
      await assert.rejects(
        () => instance.catalog!.list(new AbortController().signal),
        (err: unknown) =>
          isProviderContractError(err) &&
          err.providerError.kind === "rate-limit" &&
          err.providerError.retryable === true &&
          err.providerError.detail?.status === 429,
      );

      nextStatus = 503;
      nextBody = "Upstream overloaded";
      await assert.rejects(
        () => instance.catalog!.list(new AbortController().signal),
        (err: unknown) =>
          isProviderContractError(err) &&
          err.providerError.kind === "server" &&
          err.providerError.retryable === true &&
          err.providerError.message === "Upstream overloaded" &&
          err.providerError.detail?.status === 503,
      );
    });

    it("classifies transport errors, aborted requests, and invalid JSON responses", async () => {
      const networkInstance = await activate().providers[MISTRAL_PROVIDER_ID]!.createInstance(
        createTestContext({ baseUrl: "http://127.0.0.1:1/v1" }, { apiKey: "k" }, async () => {
          throw new Error("connection refused");
        }),
      );

      await assert.rejects(
        () => networkInstance.testConnection!(new AbortController().signal),
        (err: unknown) =>
          isProviderContractError(err) &&
          err.providerError.kind === "network" &&
          err.providerError.retryable === true,
      );

      const abortedController = new AbortController();
      abortedController.abort();
      await assert.rejects(
        () => networkInstance.testConnection!(abortedController.signal),
        (err: unknown) =>
          isProviderContractError(err) &&
          err.providerError.kind === "aborted" &&
          err.providerError.retryable === false,
      );

      const { baseUrl } = await startServer((_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("not-json");
      });
      const badJsonInstance = await activate().providers[MISTRAL_PROVIDER_ID]!.createInstance(
        createTestContext({ baseUrl }),
      );
      await assert.rejects(
        () => badJsonInstance.catalog!.list(new AbortController().signal),
        (err: unknown) =>
          isProviderContractError(err) &&
          err.providerError.kind === "server" &&
          err.providerError.retryable === true,
      );
    });
  });

  it("lists models, tests connection, and streams chat over Chat Completions", async () => {
    const authHeaders: string[] = [];

    const { baseUrl } = await startServer((req, res) => {
      if (req.headers.authorization) {
        authHeaders.push(req.headers.authorization);
      }

      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                id: "example-chat-model",
                name: "Example Chat Model",
                max_context_length: 32768,
                capabilities: { completion_chat: true, vision: true },
              },
              {
                id: "example-embed-model",
                capabilities: { completion_chat: false },
              },
            ],
          }),
        );
        return;
      }

      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-m-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "example-chat-model",
            choices: [{ index: 0, delta: { role: "assistant", content: "Mistral reply." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-m-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "example-chat-model",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[MISTRAL_PROVIDER_ID]!.createInstance(
      createTestContext({ baseUrl }, { apiKey: "secret-mistral-token" }),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.name, "example-chat-model");
    assert.deepEqual(models[0]?.capabilities, ["languageModel", "image"]);

    await instance.testConnection!(new AbortController().signal);

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "example-chat-model", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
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
    assert.equal(text, "Mistral reply.");
    assert.ok(authHeaders.every((header) => header === "Bearer secret-mistral-token"));
    assert.equal(authHeaders.length, 3);
  });
});
