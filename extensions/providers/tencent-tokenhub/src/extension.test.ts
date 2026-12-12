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
  resolveTencentTokenHubBaseUrl,
  TENCENT_TOKENHUB_CN_BASE_URL,
  TENCENT_TOKENHUB_INTL_BASE_URL,
} from "./endpoints.js";
import {
  activate,
  parseTencentTokenHubCatalogPayload,
  TENCENT_TOKENHUB_PROVIDER_ID,
} from "./extension.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "tokenhub-test-key" },
  customFetch: typeof globalThis.fetch = globalThis.fetch,
): ProviderInstanceContext {
  return {
    instanceId: "tencent-tokenhub",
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

describe("tencent-tokenhub provider extension", () => {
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

  describe("resolveTencentTokenHubBaseUrl", () => {
    it("defaults to CN endpoint and selects INTL endpoint for site='intl'", () => {
      assert.equal(resolveTencentTokenHubBaseUrl({}), TENCENT_TOKENHUB_CN_BASE_URL);
      assert.equal(resolveTencentTokenHubBaseUrl({ site: "cn" }), TENCENT_TOKENHUB_CN_BASE_URL);
      assert.equal(resolveTencentTokenHubBaseUrl({ site: "intl" }), TENCENT_TOKENHUB_INTL_BASE_URL);
    });

    it("prefers trimmed custom baseUrl with trailing slashes stripped over site", () => {
      assert.equal(
        resolveTencentTokenHubBaseUrl({
          site: "intl",
          baseUrl: "  https://proxy.example/tokenhub/v1/// ",
        }),
        "https://proxy.example/tokenhub/v1",
      );
      assert.equal(
        resolveTencentTokenHubBaseUrl({ site: "intl", baseUrl: "   " }),
        TENCENT_TOKENHUB_INTL_BASE_URL,
      );
    });
  });

  describe("parseTencentTokenHubCatalogPayload", () => {
    it("returns an empty array for a valid empty catalog payload", () => {
      assert.deepEqual(parseTencentTokenHubCatalogPayload({ data: [] }), []);
    });

    it("throws ProviderContractError for malformed payloads", () => {
      for (const malformed of [
        null,
        {},
        { data: "invalid" },
        { error: { message: "bad gateway" } },
      ]) {
        assert.throws(
          () => parseTencentTokenHubCatalogPayload(malformed),
          (err: unknown) =>
            isProviderContractError(err) &&
            err.providerError.kind === "server" &&
            err.providerError.retryable === true,
        );
      }
    });

    it("skips pre-offline entries, maps display names, and deduplicates by trimmed id", () => {
      const profiles = parseTencentTokenHubCatalogPayload({
        data: [
          null,
          { id: "   " },
          { id: "example-retiring", name: "Retiring", status: "pre-offline" },
          { id: "example-retiring-mixed", name: "Retiring Mixed", status: "Pre-Offline" },
          { id: " example-active ", name: "Example Active", status: "online" },
          { id: "example-active", name: "Duplicate Should Be Ignored", status: "online" },
          { id: "example-no-status", name: "   " },
        ],
      });

      assert.equal(profiles.length, 2);
      assert.equal(profiles[0]?.name, "example-active");
      assert.equal(profiles[0]?.displayName, "Example Active");
      assert.deepEqual(profiles[0]?.capabilities, ["languageModel"]);

      assert.equal(profiles[1]?.name, "example-no-status");
      assert.equal(profiles[1]?.displayName, undefined);
      assert.deepEqual(profiles[1]?.capabilities, ["languageModel"]);
    });
  });

  describe("credentials and HTTP error classification", () => {
    it("throws a non-retryable auth error when API key is missing or blank", async () => {
      const instance = await activate().providers[TENCENT_TOKENHUB_PROVIDER_ID]!.createInstance(
        createTestContext({ baseUrl: "http://127.0.0.1:1/v1" }, { apiKey: "" }),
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

    it("classifies 401, 429, and 502 HTTP errors into ProviderContractError", async () => {
      let nextStatus = 401;
      let nextBody = "Unauthorized key";

      const { baseUrl } = await startServer((_req, res) => {
        res.writeHead(nextStatus, { "content-type": "text/plain" });
        res.end(nextBody);
      });

      const instance = await activate().providers[TENCENT_TOKENHUB_PROVIDER_ID]!.createInstance(
        createTestContext({ baseUrl }),
      );

      await assert.rejects(
        () => instance.testConnection!(new AbortController().signal),
        (err: unknown) =>
          isProviderContractError(err) &&
          err.providerError.kind === "auth" &&
          err.providerError.retryable === false &&
          err.providerError.message === "Unauthorized key" &&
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

      nextStatus = 502;
      nextBody = "Bad gateway";
      await assert.rejects(
        () => instance.catalog!.list(new AbortController().signal),
        (err: unknown) =>
          isProviderContractError(err) &&
          err.providerError.kind === "server" &&
          err.providerError.retryable === true &&
          err.providerError.message === "Bad gateway" &&
          err.providerError.detail?.status === 502,
      );
    });

    it("classifies network, abort, and non-JSON errors", async () => {
      const failingInstance = await activate().providers[
        TENCENT_TOKENHUB_PROVIDER_ID
      ]!.createInstance(
        createTestContext({ baseUrl: "http://127.0.0.1:1/v1" }, { apiKey: "k" }, async () => {
          throw new Error("dns lookup failed");
        }),
      );

      await assert.rejects(
        () => failingInstance.catalog!.list(new AbortController().signal),
        (err: unknown) =>
          isProviderContractError(err) &&
          err.providerError.kind === "network" &&
          err.providerError.retryable === true,
      );

      const aborted = new AbortController();
      aborted.abort();
      await assert.rejects(
        () => failingInstance.testConnection!(aborted.signal),
        (err: unknown) =>
          isProviderContractError(err) &&
          err.providerError.kind === "aborted" &&
          err.providerError.retryable === false,
      );

      const { baseUrl } = await startServer((_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{invalid");
      });
      const badJsonInstance = await activate().providers[
        TENCENT_TOKENHUB_PROVIDER_ID
      ]!.createInstance(createTestContext({ baseUrl }));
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
              { id: "example-chat", name: "Example Chat", status: "online" },
              { id: "example-offline", name: "Example Offline", status: "pre-offline" },
            ],
          }),
        );
        return;
      }

      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-th-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "example-chat",
            choices: [{ index: 0, delta: { role: "assistant", content: "TokenHub reply." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-th-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "example-chat",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[TENCENT_TOKENHUB_PROVIDER_ID]!.createInstance(
      createTestContext({ site: "cn", baseUrl }, { apiKey: "secret-th-token" }),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.name, "example-chat");
    assert.equal(models[0]?.displayName, "Example Chat");

    await instance.testConnection!(new AbortController().signal);

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "example-chat", profile: undefined },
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
    assert.equal(text, "TokenHub reply.");
    assert.ok(authHeaders.every((header) => header === "Bearer secret-th-token"));
    assert.equal(authHeaders.length, 3);
  });
});
