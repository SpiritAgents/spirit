import { describe, expect, it } from "vitest";

import type { ProviderAssetsAccessor, ProviderInstanceContext } from "@spiritagent/provider";
import { ProviderContractError } from "@spiritagent/provider";
import { createArkVideoCapability, parseArkCatalogPayload } from "./ark.js";

function createTestAssets(): {
  assets: ProviderAssetsAccessor;
  store: Map<string, { bytes: Uint8Array; mimeType: string; filename?: string }>;
} {
  const store = new Map<string, { bytes: Uint8Array; mimeType: string; filename?: string }>();
  let seq = 0;
  return {
    store,
    assets: {
      async read(ref) {
        const entry = store.get(ref.id);
        if (!entry) throw new Error(`Missing asset ${ref.id}`);
        return entry;
      },
      async save(bytes, mimeType, filename) {
        const id = `saved-${++seq}`;
        store.set(id, { bytes, mimeType, ...(filename ? { filename } : {}) });
        return {
          id,
          mimeType,
          byteLength: bytes.byteLength,
          ...(filename ? { filename } : {}),
        };
      },
    },
  };
}

describe("Ark media protocol", () => {
  it("parses Ark catalog domains, modalities, context windows, and filters shutdown/retiring models", () => {
    const profiles = parseArkCatalogPayload({
      data: [
        {
          id: "ark-vlm-1",
          name: "Ark Vision",
          domain: "VLM",
          status: "active",
          token_limits: { context_window: 131072 },
          modalities: { input_modalities: ["Text", "Image", "Video"] },
        },
        {
          id: "ark-img-1",
          domain: "ImageGeneration",
          status: "active",
        },
        {
          id: "ark-vid-1",
          domain: "VideoGeneration",
          status: "active",
        },
        {
          id: "ark-old",
          domain: "LLM",
          status: "shutdown",
        },
        {
          id: "ark-retiring",
          domain: "LLM",
          status: "retiring",
        },
      ],
    });

    expect(profiles.map((p) => p.name)).toEqual(["ark-vlm-1", "ark-img-1", "ark-vid-1"]);
    expect(profiles[0]).toMatchObject({
      name: "ark-vlm-1",
      displayName: "Ark Vision",
      capabilities: ["languageModel", "image", "video"],
      contextLength: 131072,
    });
    expect(profiles[1]?.capabilities).toEqual(["imageGeneration"]);
    expect(profiles[2]?.capabilities).toEqual(["videoGeneration"]);
  });

  it("returns [] for valid empty Ark catalog payloads and throws ProviderContractError on malformed payloads", () => {
    expect(parseArkCatalogPayload({ data: [] })).toEqual([]);
    for (const malformed of [null, "bad", 42, [], {}, { error: "bad" }, { data: "invalid" }]) {
      expect(() => parseArkCatalogPayload(malformed)).toThrow(ProviderContractError);
    }
  });

  it("creates, polls, downloads, and saves Ark videos through ctx.assets.save", async () => {
    const { assets, store } = createTestAssets();
    let pollCount = 0;

    const ctx: ProviderInstanceContext = {
      instanceId: "ark-1",
      config: {},
      credentials: {
        async get() {
          return "ark-key";
        },
        async update() {
          return undefined;
        },
      },
      fetch: async (input, init) => {
        const url = String(input);
        if (url === "https://ark.example.invalid/v3/contents/generations/tasks") {
          expect(init?.redirect).toBe("error");
          return new Response(JSON.stringify({ id: "task-42" }), { status: 200 });
        }
        if (url === "https://ark.example.invalid/v3/contents/generations/tasks/task-42") {
          pollCount += 1;
          if (pollCount === 1) {
            return new Response(JSON.stringify({ status: "running" }), { status: 200 });
          }
          return new Response(
            JSON.stringify({
              status: "succeeded",
              content: { video_url: "https://ark.example.invalid/out.mp4" },
            }),
            { status: 200 },
          );
        }
        if (url === "https://ark.example.invalid/out.mp4") {
          return new Response(new Uint8Array([1, 2, 3, 4]), {
            status: 200,
            headers: { "content-type": "video/mp4; charset=binary" },
          });
        }
        return new Response("not found", { status: 404 });
      },
      assets,
      log: { debug() {}, info() {}, warn() {}, error() {} },
      signal: new AbortController().signal,
    };

    const video = createArkVideoCapability(ctx, {
      baseUrl: "https://ark.example.invalid/v3/",
      requireApiKey: async () => "ark-key",
      pollOptions: { initialDelayMs: 1, maxDelayMs: 2, timeoutMs: 5_000 },
    });

    const result = await video.generate({
      model: "ark-vid-1",
      prompt: "ocean waves",
      durationSeconds: 5,
      signal: new AbortController().signal,
    });

    expect(pollCount).toBe(2);
    expect(result.videos).toHaveLength(1);
    const saved = store.get(result.videos[0]!.asset.id);
    expect(saved?.mimeType).toBe("video/mp4");
    expect([...(saved?.bytes ?? [])]).toEqual([1, 2, 3, 4]);
  });

  it("raises ProviderContractError instead of TypeError on malformed task create or poll payloads", async () => {
    const { assets } = createTestAssets();
    const makeCtx = (fetchImpl: typeof globalThis.fetch): ProviderInstanceContext => ({
      instanceId: "ark-bad",
      config: {},
      credentials: {
        async get() {
          return "ark-key";
        },
        async update() {
          return undefined;
        },
      },
      fetch: fetchImpl,
      assets,
      log: { debug() {}, info() {}, warn() {}, error() {} },
      signal: new AbortController().signal,
    });

    const nullCreate = createArkVideoCapability(
      makeCtx(async () => new Response("null", { status: 200 })),
      {
        baseUrl: "https://ark.example.invalid/v3",
        requireApiKey: async () => "ark-key",
        pollOptions: { initialDelayMs: 1, maxDelayMs: 2, timeoutMs: 1_000 },
      },
    );
    await expect(
      nullCreate.generate({
        model: "ark-vid-1",
        prompt: "waves",
        signal: new AbortController().signal,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ProviderContractError && err.kind === "unknown",
    );

    const badStatus = createArkVideoCapability(
      makeCtx(async (_input, init) => {
        if (init?.method === "POST") {
          return new Response(JSON.stringify({ id: "task_bad" }), { status: 200 });
        }
        return new Response("null", { status: 200 });
      }),
      {
        baseUrl: "https://ark.example.invalid/v3",
        requireApiKey: async () => "ark-key",
        pollOptions: { initialDelayMs: 1, maxDelayMs: 2, timeoutMs: 1_000 },
      },
    );
    await expect(
      badStatus.generate({
        model: "ark-vid-1",
        prompt: "waves",
        signal: new AbortController().signal,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ProviderContractError && err.kind === "unknown",
    );

    const numericStatus = createArkVideoCapability(
      makeCtx(async (_input, init) => {
        if (init?.method === "POST") {
          return new Response(JSON.stringify({ id: "task_num" }), { status: 200 });
        }
        return new Response(JSON.stringify({ status: 200 }), { status: 200 });
      }),
      {
        baseUrl: "https://ark.example.invalid/v3",
        requireApiKey: async () => "ark-key",
        pollOptions: { initialDelayMs: 1, maxDelayMs: 2, timeoutMs: 20 },
      },
    );
    await expect(
      numericStatus.generate({
        model: "ark-vid-1",
        prompt: "waves",
        signal: new AbortController().signal,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ProviderContractError && err.kind === "network",
    );
  });
});
