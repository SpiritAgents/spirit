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
  DEFAULT_MODAL_BASE_URL,
  MODAL_PROVIDER_ID,
  parseModalCatalogPayload,
  readModalProviderConfig,
} from "./extension.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "modal-test-key" },
  customFetch: typeof globalThis.fetch = globalThis.fetch,
): ProviderInstanceContext {
  return {
    instanceId: "modal",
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

describe("modal provider extension", () => {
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

  describe("readModalProviderConfig", () => {
    it("falls back to the default base URL when omitted or blank", () => {
      assert.deepEqual(readModalProviderConfig({}), { baseUrl: DEFAULT_MODAL_BASE_URL });
      assert.deepEqual(readModalProviderConfig({ baseUrl: "   " }), {
        baseUrl: DEFAULT_MODAL_BASE_URL,
      });
    });

    it("trims whitespace and strips trailing slashes from custom base URLs", () => {
      assert.deepEqual(readModalProviderConfig({ baseUrl: " https://custom.modal.direct/v1// " }), {
        baseUrl: "https://custom.modal.direct/v1",
      });
    });
  });

  describe("parseModalCatalogPayload", () => {
    it("returns an empty array for valid empty catalogs and throws ProviderContractError for malformed payloads", () => {
      assert.deepEqual(parseModalCatalogPayload({ data: [] }), []);
      for (const malformed of [null, "bad", 42, [], {}, { error: "bad" }, { data: "invalid" }]) {
        assert.throws(
          () => parseModalCatalogPayload(malformed),
          (err: unknown) =>
            isProviderContractError(err) &&
            err.providerError.kind === "server" &&
            err.providerError.retryable === true,
        );
      }
    });

    it("maps deployment IDs, modalities, context/output limits, reasoning efforts, and deduplicates", () => {
      const profiles = parseModalCatalogPayload({
        data: [
          null,
          { id: "   " },
          {
            id: "endpoint-multimodal.example",
            base_model_id: "org/underlying-model",
            name: "Multimodal Endpoint",
            context_length: 200000.7,
            max_output_length: 16384.2,
            input_modalities: ["text", "image", "video", "image"],
            reasoning_options: [
              { type: "budget", values: ["1024"] },
              { type: "effort", values: ["low", "MEDIUM", "high", "low", "not-a-token"] },
            ],
          },
          {
            id: "endpoint-text-only.example",
            name: "Text Only Endpoint",
            context_length: 0,
            max_output_length: -5,
            input_modalities: ["text"],
            reasoning_options: [{ type: "effort", values: ["invalid-only"] }],
          },
          {
            id: "endpoint-multimodal.example",
            name: "Duplicate Should Be Ignored",
          },
        ],
      });

      assert.equal(profiles.length, 2);

      const multimodal = profiles[0]!;
      assert.equal(multimodal.name, "endpoint-multimodal.example");
      assert.equal(multimodal.displayName, "Multimodal Endpoint");
      assert.equal(multimodal.contextLength, 200000);
      assert.equal(multimodal.outputLimit, 16384);
      assert.deepEqual(multimodal.capabilities, ["languageModel", "image", "video"]);
      assert.deepEqual(multimodal.effort, { values: ["low", "medium", "high"] });

      const textOnly = profiles[1]!;
      assert.equal(textOnly.name, "endpoint-text-only.example");
      assert.equal(textOnly.displayName, "Text Only Endpoint");
      assert.equal(textOnly.contextLength, undefined);
      assert.equal(textOnly.outputLimit, undefined);
      assert.deepEqual(textOnly.capabilities, ["languageModel"]);
      assert.equal(textOnly.effort, undefined);
    });

    it("preserves deployment hostname id when base_model_id is present", () => {
      const profiles = parseModalCatalogPayload({
        data: [
          {
            id: "shared-deploy-1.example",
            base_model_id: "vendor/fallback-base",
            input_modalities: ["text", "image"],
          },
        ],
      });

      assert.equal(profiles.length, 1);
      assert.equal(profiles[0]?.name, "shared-deploy-1.example");
      assert.deepEqual(profiles[0]?.capabilities, ["languageModel", "image"]);
    });
  });

  describe("credentials and HTTP error classification", () => {
    it("throws a non-retryable auth error when API key is missing or blank", async () => {
      const instance = await activate().providers[MODAL_PROVIDER_ID]!.createInstance(
        createTestContext({ baseUrl: "http://127.0.0.1:1/v1" }, {}),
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

    it("classifies 403, 429, and 500 HTTP responses into ProviderContractError", async () => {
      let nextStatus = 403;
      let nextBody = "Forbidden endpoint";

      const { baseUrl } = await startServer((_req, res) => {
        res.writeHead(nextStatus, { "content-type": "text/plain" });
        res.end(nextBody);
      });

      const instance = await activate().providers[MODAL_PROVIDER_ID]!.createInstance(
        createTestContext({ baseUrl }),
      );

      await assert.rejects(
        () => instance.testConnection!(new AbortController().signal),
        (err: unknown) =>
          isProviderContractError(err) &&
          err.providerError.kind === "auth" &&
          err.providerError.retryable === false &&
          err.providerError.message === "Forbidden endpoint" &&
          err.providerError.detail?.status === 403,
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

      nextStatus = 500;
      nextBody = "Internal error";
      await assert.rejects(
        () => instance.catalog!.list(new AbortController().signal),
        (err: unknown) =>
          isProviderContractError(err) &&
          err.providerError.kind === "server" &&
          err.providerError.retryable === true &&
          err.providerError.detail?.status === 500,
      );
    });

    it("classifies network, abort, and non-JSON errors", async () => {
      const failingInstance = await activate().providers[MODAL_PROVIDER_ID]!.createInstance(
        createTestContext({ baseUrl: "http://127.0.0.1:1/v1" }, { apiKey: "k" }, async () => {
          throw new Error("socket hang up");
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
        () => failingInstance.catalog!.list(aborted.signal),
        (err: unknown) =>
          isProviderContractError(err) &&
          err.providerError.kind === "aborted" &&
          err.providerError.retryable === false,
      );

      const { baseUrl } = await startServer((_req, res) => {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("<html>not json</html>");
      });
      const badJsonInstance = await activate().providers[MODAL_PROVIDER_ID]!.createInstance(
        createTestContext({ baseUrl }),
      );
      await assert.rejects(
        () => badJsonInstance.testConnection!(new AbortController().signal),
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
                id: "deploy-alpha.example",
                name: "Deploy Alpha",
                context_length: 65536,
                max_output_length: 8192,
                input_modalities: ["text", "image"],
                reasoning_options: [{ type: "effort", values: ["low", "high"] }],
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
            id: "chatcmpl-modal-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "deploy-alpha.example",
            choices: [{ index: 0, delta: { role: "assistant", content: "Modal reply." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-modal-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "deploy-alpha.example",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 6, completion_tokens: 2, total_tokens: 8 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[MODAL_PROVIDER_ID]!.createInstance(
      createTestContext({ baseUrl }, { apiKey: "secret-modal-token" }),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.name, "deploy-alpha.example");
    assert.deepEqual(models[0]?.effort, { values: ["low", "high"] });

    await instance.testConnection!(new AbortController().signal);

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "deploy-alpha.example", profile: undefined },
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
    assert.equal(text, "Modal reply.");
    assert.ok(authHeaders.every((header) => header === "Bearer secret-modal-token"));
    assert.equal(authHeaders.length, 3);
  });
});
