import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import {
  ProviderContractError,
  type ProviderAssetRef,
  type ProviderInstanceContext,
  type ProviderStreamEvent,
} from "@spiritagent/provider";

import {
  listHuggingFaceCatalog,
  parseHuggingFaceHubMediaCatalogPayload,
  parseHuggingFaceRouterCatalogPayload,
} from "./catalog.js";
import { activate, HUGGING_FACE_PROVIDER_ID } from "./extension.js";
import { resolveHuggingFaceInferenceProvider } from "./inference-provider.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "hf_test_token" },
  savedAssets: Array<{ bytes: Uint8Array; mimeType: string; ref: ProviderAssetRef }> = [],
  customFetch: typeof globalThis.fetch = globalThis.fetch,
): ProviderInstanceContext {
  return {
    instanceId: "hugging-face",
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
      async save(data, mimeType) {
        const ref: ProviderAssetRef = {
          id: `asset-${savedAssets.length + 1}`,
          mimeType,
          byteLength: data.byteLength,
        };
        savedAssets.push({ bytes: data, mimeType, ref });
        return ref;
      },
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    signal: new AbortController().signal,
  };
}

describe("hugging-face provider extension", () => {
  const servers: Array<ReturnType<typeof createServer>> = [];

  afterEach(() => {
    for (const server of servers.splice(0)) {
      server.close();
      server.closeIdleConnections();
    }
  });

  async function startServer(
    handler: RequestListener,
  ): Promise<{ baseUrl: string; rootUrl: string }> {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return {
      rootUrl: `http://127.0.0.1:${port}`,
      baseUrl: `http://127.0.0.1:${port}/v1`,
    };
  }

  it("streams HF Responses and lists router + hub media catalog models", async () => {
    const { baseUrl, rootUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));

      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                id: "deepseek-ai/DeepSeek-R1",
                architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
                providers: [
                  {
                    status: "live",
                    context_length: 128000,
                    pricing: { input: 0.5, output: 2.0 },
                  },
                ],
              },
            ],
          }),
        );
        return;
      }

      if (req.url?.startsWith("/api/models") && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        if (req.url.includes("text-to-image")) {
          res.end(
            JSON.stringify([{ id: "black-forest-labs/FLUX.1-dev", pipeline_tag: "text-to-image" }]),
          );
          return;
        }
        if (req.url.includes("text-to-video")) {
          res.end(JSON.stringify([{ id: "Wan-AI/Wan2.1-T2V", pipeline_tag: "text-to-video" }]));
          return;
        }
        res.end(JSON.stringify([]));
        return;
      }

      if (req.url === "/v1/responses" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events = [
          {
            type: "response.created",
            response: { id: "resp_hf_1", created_at: 1700000000, model: "deepseek-ai/DeepSeek-R1" },
          },
          {
            type: "response.output_item.added",
            output_index: 0,
            item: { id: "msg_1", type: "message", role: "assistant", content: [] },
          },
          {
            type: "response.output_text.delta",
            item_id: "msg_1",
            output_index: 0,
            content_index: 0,
            delta: "Hello from HF.",
          },
          {
            type: "response.completed",
            response: {
              id: "resp_hf_1",
              status: "completed",
              usage: { input_tokens: 9, output_tokens: 4, total_tokens: 13 },
            },
          },
        ];
        for (const ev of events) {
          res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
        }
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[HUGGING_FACE_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl, hubBaseUrl: rootUrl }),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    const chatModel = models.find((m) => m.name === "deepseek-ai/DeepSeek-R1");
    const imgModel = models.find((m) => m.name === "black-forest-labs/FLUX.1-dev");
    const vidModel = models.find((m) => m.name === "Wan-AI/Wan2.1-T2V");
    assert.ok(chatModel?.capabilities.includes("languageModel"));
    assert.ok(chatModel?.capabilities.includes("image"));
    assert.equal(chatModel?.contextLength, 128000);
    assert.deepEqual(imgModel?.capabilities, ["imageGeneration"]);
    assert.deepEqual(vidModel?.capabilities, ["videoGeneration"]);

    await instance.testConnection!(new AbortController().signal);

    const streamEvents: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "deepseek-ai/DeepSeek-R1", profile: undefined },
      knobs: { effort: "medium" },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      streamEvents.push(event);
    }

    const text = streamEvents
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "Hello from HF.");
  });

  it("generates images and videos via @huggingface/inference and saves via ctx.assets.save", async () => {
    const savedAssets: Array<{ bytes: Uint8Array; mimeType: string; ref: ProviderAssetRef }> = [];
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);

    const { rootUrl } = await startServer((req, res) => {
      if (req.url === "/generated.mp4") {
        res.writeHead(200, { "content-type": "video/mp4" });
        res.end(mp4Bytes);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const mockFetch: typeof globalThis.fetch = async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/models/")) {
        if (url.includes("FLUX")) {
          return new Response(
            JSON.stringify({
              id: "black-forest-labs/FLUX.1-dev",
              inferenceProviderMapping: {
                "hf-inference": {
                  status: "live",
                  providerId: "black-forest-labs/FLUX.1-dev",
                  task: "text-to-image",
                },
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            id: "Wan-AI/Wan2.1-T2V",
            inferenceProviderMapping: {
              replicate: {
                status: "live",
                providerId: "wan-ai/wan2.1-t2v",
                task: "text-to-video",
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("FLUX")) {
        return new Response(pngBytes, { status: 200, headers: { "content-type": "image/png" } });
      }
      return new Response(JSON.stringify({ output: `${rootUrl}/generated.mp4` }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const instance = await activate().providers[HUGGING_FACE_PROVIDER_ID].createInstance(
      createTestContext(
        { baseUrl: "http://127.0.0.1:1/v1", inferenceProvider: "hf-inference" },
        { apiKey: "hf_media_token" },
        savedAssets,
        mockFetch,
      ),
    );

    const img = await instance.imageGeneration!.generate({
      model: "black-forest-labs/FLUX.1-dev",
      prompt: "minimal geometric mark",
      signal: new AbortController().signal,
    });
    assert.equal(img.images.length, 1);
    assert.equal(savedAssets[0]?.mimeType, "image/png");

    const vid = await instance.videoGeneration!.generate({
      model: "Wan-AI/Wan2.1-T2V:replicate",
      prompt: "ocean waves",
      signal: new AbortController().signal,
    });
    assert.equal(vid.videos.length, 1);
    assert.equal(savedAssets[1]?.mimeType, "video/mp4");

    assert.equal(resolveHuggingFaceInferenceProvider({ modelId: "org/model:groq" }), "groq");
    assert.equal(resolveHuggingFaceInferenceProvider({ modelId: "org/model:fastest" }), undefined);
  });

  it("validates Router and Hub media catalog payloads, keeps Hub errors best-effort, and rethrows aborts", async () => {
    assert.deepEqual(parseHuggingFaceRouterCatalogPayload({ data: [] }), []);
    for (const malformed of [null, "bad", 42, [], {}, { error: "bad" }, { data: "invalid" }]) {
      assert.throws(
        () => parseHuggingFaceRouterCatalogPayload(malformed),
        (err: unknown) =>
          err instanceof ProviderContractError && err.kind === "server" && err.retryable === true,
      );
    }

    assert.deepEqual(parseHuggingFaceHubMediaCatalogPayload([]), []);
    for (const malformed of [null, "bad", 42, {}, { error: "bad" }, { data: [] }]) {
      assert.throws(
        () => parseHuggingFaceHubMediaCatalogPayload(malformed),
        (err: unknown) =>
          err instanceof ProviderContractError && err.kind === "server" && err.retryable === true,
      );
    }

    // Best-effort Hub media failure (malformed or HTTP error) still returns Router models
    const bestEffort = await listHuggingFaceCatalog({
      baseUrl: "http://127.0.0.1:1/v1",
      hubBaseUrl: "http://127.0.0.1:1",
      apiKey: "hf_key",
      signal: new AbortController().signal,
      fetch: async (input) => {
        const url = String(input);
        if (url.endsWith("/v1/models")) {
          return new Response(JSON.stringify({ data: [{ id: "org/chat-model" }] }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ error: "bad" }), { status: 200 });
      },
    });
    assert.deepEqual(
      bestEffort.map((m) => m.name),
      ["org/chat-model"],
    );

    // Aborted Hub media fetch must rethrow
    const controller = new AbortController();
    await assert.rejects(
      () =>
        listHuggingFaceCatalog({
          baseUrl: "http://127.0.0.1:1/v1",
          hubBaseUrl: "http://127.0.0.1:1",
          apiKey: "hf_key",
          signal: controller.signal,
          fetch: async (input) => {
            const url = String(input);
            if (url.endsWith("/v1/models")) {
              return new Response(JSON.stringify({ data: [{ id: "org/chat-model" }] }), {
                status: 200,
              });
            }
            controller.abort();
            throw new DOMException("Aborted", "AbortError");
          },
        }),
      (err: unknown) =>
        err instanceof ProviderContractError && err.kind === "aborted" && err.retryable === false,
    );
  });

  it("breaks cyclic Hub media pagination Link headers and degrades cleanly to Router models", async () => {
    const requestedUrls: string[] = [];
    const hubBaseUrl = "http://127.0.0.1:1";
    const t2iPage1 = `${hubBaseUrl}/api/models?inference_provider=all&pipeline_tag=text-to-image`;
    const t2vPage1 = `${hubBaseUrl}/api/models?inference_provider=all&pipeline_tag=text-to-video`;
    const t2vPage2 = `${hubBaseUrl}/api/models?inference_provider=all&pipeline_tag=text-to-video&cursor=p2`;

    const models = await listHuggingFaceCatalog({
      baseUrl: `${hubBaseUrl}/v1`,
      hubBaseUrl,
      apiKey: "hf_key",
      signal: new AbortController().signal,
      fetch: async (input) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url === `${hubBaseUrl}/v1/models`) {
          return new Response(JSON.stringify({ data: [{ id: "org/chat-model" }] }), {
            status: 200,
          });
        }
        // Self-referencing Link header
        if (url === t2iPage1) {
          return new Response(
            JSON.stringify([{ id: "org/loop-img", pipeline_tag: "text-to-image" }]),
            {
              status: 200,
              headers: { link: `<${t2iPage1}>; rel="next"` },
            },
          );
        }
        // 2-step cyclic Link header: page1 -> page2 -> page1
        if (url === t2vPage1) {
          return new Response(
            JSON.stringify([{ id: "org/loop-vid-1", pipeline_tag: "text-to-video" }]),
            {
              status: 200,
              headers: { link: `<${t2vPage2}>; rel="next"` },
            },
          );
        }
        if (url === t2vPage2) {
          return new Response(
            JSON.stringify([{ id: "org/loop-vid-2", pipeline_tag: "text-to-video" }]),
            {
              status: 200,
              headers: { link: `<${t2vPage1}>; rel="next"` },
            },
          );
        }
        return new Response(JSON.stringify([]), { status: 200 });
      },
    });

    assert.deepEqual(
      models.map((m) => m.name),
      ["org/chat-model"],
    );
    assert.equal(requestedUrls.filter((u) => u === t2iPage1).length, 1);
    assert.equal(requestedUrls.filter((u) => u === t2vPage1).length, 1);
    assert.equal(requestedUrls.filter((u) => u === t2vPage2).length, 1);
  });
});
