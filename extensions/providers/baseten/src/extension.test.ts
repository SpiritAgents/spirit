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
  activate,
  BASETEN_PROVIDER_ID,
  DEFAULT_BASETEN_BASE_URL,
  parseBasetenCatalogPayload,
  readBasetenProviderConfig,
} from "./extension.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "baseten-test-key" },
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): ProviderInstanceContext {
  return {
    instanceId: BASETEN_PROVIDER_ID,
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
    fetch: fetchImpl,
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

describe("baseten provider extension", () => {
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

  describe("readBasetenProviderConfig", () => {
    it("falls back to DEFAULT_BASETEN_BASE_URL when baseUrl is absent or blank", () => {
      assert.deepEqual(readBasetenProviderConfig({}), { baseUrl: DEFAULT_BASETEN_BASE_URL });
      assert.deepEqual(readBasetenProviderConfig({ baseUrl: "   " }), {
        baseUrl: DEFAULT_BASETEN_BASE_URL,
      });
      assert.deepEqual(readBasetenProviderConfig({ baseUrl: 42 }), {
        baseUrl: DEFAULT_BASETEN_BASE_URL,
      });
    });

    it("trims and strips trailing slashes from a custom baseUrl", () => {
      assert.deepEqual(
        readBasetenProviderConfig({ baseUrl: "  http://127.0.0.1:8080/custom/v1///  " }),
        { baseUrl: "http://127.0.0.1:8080/custom/v1" },
      );
    });
  });

  describe("parseBasetenCatalogPayload", () => {
    it("parses { data } payloads, filters non-chat models, deduplicates, and sorts by id", () => {
      const profiles = parseBasetenCatalogPayload({
        data: [
          {
            id: "org/zebra-chat",
            object: "model",
            type: "chat",
            name: "Zebra Chat",
            description: "General chat model",
            context_length: 131072.8,
            max_completion_tokens: 16384,
          },
          {
            id: "org/alpha-chat",
            name: "Alpha Chat",
            context_length: 65536,
            max_completion_tokens: 0,
          },
          {
            id: "org/alpha-chat",
            name: "Duplicate Alpha",
          },
          {
            id: "org/embed-v1",
            object: "model",
            type: "embedding",
          },
          {
            id: "org/not-a-model",
            object: "endpoint",
            type: "chat",
          },
          { id: "   ", object: "model", type: "chat" },
          null,
        ],
      });

      assert.deepEqual(
        profiles.map((p) => p.name),
        ["org/alpha-chat", "org/zebra-chat"],
      );
      assert.equal(profiles[0]?.displayName, "Alpha Chat");
      assert.equal(profiles[0]?.contextLength, 65536);
      assert.equal(profiles[0]?.outputLimit, undefined);
      assert.deepEqual(profiles[0]?.capabilities, ["languageModel", "image"]);

      assert.equal(profiles[1]?.displayName, "Zebra Chat");
      assert.equal(profiles[1]?.description, "General chat model");
      assert.equal(profiles[1]?.contextLength, 131072);
      assert.equal(profiles[1]?.outputLimit, 16384);
    });

    it("accepts bare array payloads, returns empty for valid empty catalogs, and throws ProviderContractError for malformed inputs", () => {
      assert.deepEqual(parseBasetenCatalogPayload([]), []);
      assert.deepEqual(parseBasetenCatalogPayload({ data: [] }), []);
      for (const malformed of [
        null,
        "invalid",
        42,
        {},
        { error: "bad" },
        { data: "not-an-array" },
      ]) {
        assert.throws(
          () => parseBasetenCatalogPayload(malformed),
          (err: unknown) =>
            err instanceof ProviderContractError && err.kind === "server" && err.retryable === true,
        );
      }

      const profiles = parseBasetenCatalogPayload([
        { id: "bare/model-1", type: "CHAT", object: "MODEL" },
      ]);
      assert.equal(profiles.length, 1);
      assert.equal(profiles[0]?.name, "bare/model-1");
    });

    it("maps reasoning features to effort levels including kimi-k3 overrides", () => {
      const profiles = parseBasetenCatalogPayload({
        data: [
          {
            id: "org/plain-chat",
            supported_features: ["tools", "structured_outputs"],
          },
          {
            id: "org/reasoning-chat",
            supported_features: ["Reasoning", "tools"],
          },
          {
            id: "org/effort-chat",
            supported_features: ["reasoning_effort"],
          },
          {
            id: "moonshot/kimi-k3-preview",
            supported_features: ["reasoning"],
          },
          {
            id: "kimi-k3",
            supported_features: ["reasoning_effort"],
          },
        ],
      });

      const byId = new Map(profiles.map((p) => [p.name, p]));
      assert.equal(byId.get("org/plain-chat")?.effort, undefined);
      assert.deepEqual(byId.get("org/reasoning-chat")?.effort, {
        values: ["low", "medium", "high"],
      });
      assert.deepEqual(byId.get("org/effort-chat")?.effort, {
        values: ["low", "medium", "high"],
      });
      assert.deepEqual(byId.get("moonshot/kimi-k3-preview")?.effort, {
        values: ["low", "high", "max"],
      });
      assert.deepEqual(byId.get("kimi-k3")?.effort, {
        values: ["low", "high", "max"],
      });
    });

    it("normalizes per-million and per-token pricing strings and numbers", () => {
      const profiles = parseBasetenCatalogPayload({
        data: [
          {
            id: "org/per-million-numbers",
            pricing: {
              prompt: 1.5,
              completion: 6,
              input_cache_read: 0.0000003,
            },
          },
          {
            id: "org/per-token-strings",
            pricing: {
              prompt: "0.00000025",
              completion: "2.5",
              input_cache_read: "0",
            },
          },
          {
            id: "org/invalid-pricing",
            pricing: {
              prompt: -1,
              completion: "not-a-number",
              input_cache_read: "",
            },
          },
        ],
      });

      const byId = new Map(profiles.map((p) => [p.name, p]));
      assert.deepEqual(byId.get("org/per-million-numbers")?.pricing, {
        inputPerTokenUsd: "0.0000015",
        outputPerTokenUsd: "0.000006",
        cachedInputPerTokenUsd: "0.0000003",
      });
      assert.deepEqual(byId.get("org/per-token-strings")?.pricing, {
        inputPerTokenUsd: "0.00000025",
        outputPerTokenUsd: "0.0000025",
      });
      assert.equal(byId.get("org/invalid-pricing")?.pricing, undefined);
    });
  });

  describe("runtime instance, catalog, and error classification", () => {
    it("throws a non-retryable auth error when apiKey is missing or whitespace", async () => {
      const instance = await activate().providers[BASETEN_PROVIDER_ID].createInstance(
        createTestContext({ baseUrl: "http://127.0.0.1:9/v1" }, { apiKey: "   " }),
      );

      await assert.rejects(
        () => instance.catalog!.list(new AbortController().signal),
        (err: unknown) =>
          err instanceof ProviderContractError &&
          err.kind === "auth" &&
          err.retryable === false &&
          /Baseten API key is not configured/u.test(err.message),
      );
      await assert.rejects(
        () => instance.testConnection!(new AbortController().signal),
        (err: unknown) => err instanceof ProviderContractError && err.kind === "auth",
      );
    });

    it("lists models, tests connection, and streams chat turns against a local server", async () => {
      const authHeaders: string[] = [];
      const { baseUrl } = await startServer(async (req, res) => {
        if (req.headers.authorization) {
          authHeaders.push(req.headers.authorization);
        }
        if (req.url === "/v1/models" && req.method === "GET") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              data: [
                {
                  id: "org/test-chat",
                  object: "model",
                  type: "chat",
                  name: "Test Chat",
                  context_length: 32768,
                  supported_features: ["reasoning"],
                  pricing: { prompt: 1, completion: 2 },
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
              id: "chatcmpl-bt-1",
              object: "chat.completion.chunk",
              choices: [{ index: 0, delta: { role: "assistant", content: "Baseten ok." } }],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              id: "chatcmpl-bt-1",
              object: "chat.completion.chunk",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
            })}\n\n`,
          );
          res.end("data: [DONE]\n\n");
          return;
        }
        res.writeHead(404);
        res.end();
      });

      const instance = await activate().providers[BASETEN_PROVIDER_ID].createInstance(
        createTestContext({ baseUrl }, { apiKey: "secret-bt" }),
      );

      await instance.testConnection!(new AbortController().signal);
      const models = await instance.catalog!.list(new AbortController().signal);
      assert.equal(models.length, 1);
      assert.equal(models[0]?.name, "org/test-chat");
      assert.equal(models[0]?.displayName, "Test Chat");
      assert.deepEqual(models[0]?.effort, { values: ["low", "medium", "high"] });
      assert.deepEqual(models[0]?.pricing, {
        inputPerTokenUsd: "0.000001",
        outputPerTokenUsd: "0.000002",
      });

      const events: ProviderStreamEvent[] = [];
      for await (const event of instance.chat!.streamTurn({
        purpose: "agent",
        model: { name: "org/test-chat", profile: undefined },
        knobs: {},
        system: [],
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
      assert.equal(text, "Baseten ok.");
      assert.ok(authHeaders.every((h) => h === "Bearer secret-bt"));
      assert.ok(authHeaders.length >= 3);
    });

    it("classifies HTTP 401, 429, 500, invalid JSON, network, and abort errors", async () => {
      let nextResponse: { status: number; body: string; contentType?: string } = {
        status: 401,
        body: "Unauthorized token",
      };
      const { baseUrl } = await startServer((_req, res) => {
        res.writeHead(nextResponse.status, {
          "content-type": nextResponse.contentType ?? "text/plain",
        });
        res.end(nextResponse.body);
      });

      const instance = await activate().providers[BASETEN_PROVIDER_ID].createInstance(
        createTestContext({ baseUrl }),
      );

      await assert.rejects(
        () => instance.catalog!.list(new AbortController().signal),
        (err: unknown) =>
          err instanceof ProviderContractError &&
          err.kind === "auth" &&
          err.retryable === false &&
          err.message === "Unauthorized token" &&
          err.detail?.status === 401,
      );

      nextResponse = { status: 429, body: "" };
      await assert.rejects(
        () => instance.catalog!.list(new AbortController().signal),
        (err: unknown) =>
          err instanceof ProviderContractError &&
          err.kind === "rate-limit" &&
          err.retryable === true &&
          err.detail?.status === 429,
      );

      nextResponse = { status: 503, body: "Service overloaded" };
      await assert.rejects(
        () => instance.testConnection!(new AbortController().signal),
        (err: unknown) =>
          err instanceof ProviderContractError &&
          err.kind === "server" &&
          err.retryable === true &&
          err.detail?.status === 503,
      );

      nextResponse = { status: 200, body: "not-json", contentType: "text/plain" };
      await assert.rejects(
        () => instance.catalog!.list(new AbortController().signal),
        (err: unknown) =>
          err instanceof ProviderContractError && err.kind === "server" && err.retryable === true,
      );

      const failingFetch: typeof globalThis.fetch = async () => {
        throw new TypeError("socket hang up");
      };
      const networkInstance = await activate().providers[BASETEN_PROVIDER_ID].createInstance(
        createTestContext({ baseUrl }, { apiKey: "secret-bt" }, failingFetch),
      );

      await assert.rejects(
        () => networkInstance.catalog!.list(new AbortController().signal),
        (err: unknown) =>
          err instanceof ProviderContractError &&
          err.kind === "network" &&
          err.retryable === true &&
          /socket hang up/u.test(err.message),
      );

      const aborted = new AbortController();
      aborted.abort();
      await assert.rejects(
        () => networkInstance.catalog!.list(aborted.signal),
        (err: unknown) =>
          err instanceof ProviderContractError && err.kind === "aborted" && err.retryable === false,
      );
    });
  });
});
