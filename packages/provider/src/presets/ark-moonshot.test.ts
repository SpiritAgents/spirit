import { describe, expect, it } from "vitest";

import type { ProviderAssetsAccessor, ProviderInstanceContext } from "../contract.js";
import { ProviderContractError } from "../error.js";
import { createArkVideoCapability, parseArkCatalogPayload } from "./ark.js";
import {
  rewriteMoonshotVideoAssets,
  uploadMoonshotAsset,
  uploadMoonshotAssetWithMeta,
} from "./moonshot-files.js";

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

describe("@spiritagent/provider/presets/ark", () => {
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
      fetch: async (input) => {
        const url = String(input);
        if (url === "https://ark.example.invalid/v3/contents/generations/tasks") {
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
              content: { video_url: "https://cdn.example.invalid/out.mp4" },
            }),
            { status: 200 },
          );
        }
        if (url === "https://cdn.example.invalid/out.mp4") {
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

describe("@spiritagent/provider/presets/moonshot-files", () => {
  it("falls back to application/octet-stream for non-video uploads without mimeType", async () => {
    const { assets, store } = createTestAssets();
    store.set("doc-1", {
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: "",
      filename: "notes.bin",
    });

    const uploadedBodies: string[] = [];
    const cache = new Map<string, string>();
    const options = {
      baseUrl: "https://files.example.invalid/v1",
      apiKey: "ms-key",
      fetch: (async (_input: string | URL | Request, init?: RequestInit) => {
        uploadedBodies.push(Buffer.from(init?.body as Uint8Array).toString("utf8"));
        return new Response(JSON.stringify({ id: "file_doc" }), { status: 200 });
      }) as typeof globalThis.fetch,
      assets,
      signal: new AbortController().signal,
      cache,
    };

    const uploaded = await uploadMoonshotAssetWithMeta({ id: "doc-1" }, "file-extract", options);
    expect(uploaded).toEqual({ uri: "ms://file_doc", mimeType: "application/octet-stream" });
    expect(uploadedBodies[0]).toContain("Content-Type: application/octet-stream");

    const cached = await uploadMoonshotAssetWithMeta({ id: "doc-1" }, "file-extract", options);
    expect(cached).toEqual({ uri: "ms://file_doc", mimeType: "application/octet-stream" });
  });
  it("uploads video assets once with caching and rewrites messages to ms:// URIs", async () => {
    const { assets, store } = createTestAssets();
    store.set("vid-1", {
      bytes: new Uint8Array([9, 8, 7]),
      mimeType: "video/webm",
      filename: "clip.webm",
    });

    let uploads = 0;
    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      uploads += 1;
      expect(String(input)).toBe("https://files.example.invalid/v1/files");
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer ms-key");
      expect(headers.get("content-type")).toMatch(/^multipart\/form-data; boundary=----spirit-ms-/);
      return new Response(JSON.stringify({ id: "file_99" }), { status: 200 });
    };

    const cache = new Map<string, string>();
    const mimeTypeCache = new Map<string, string>();
    const options = {
      baseUrl: "https://files.example.invalid/v1/",
      apiKey: "ms-key",
      fetch: mockFetch,
      assets,
      signal: new AbortController().signal,
      cache,
      mimeTypeCache,
    };

    const first = await uploadMoonshotAssetWithMeta({ id: "vid-1" }, "video", options);
    expect(first).toEqual({ uri: "ms://file_99", mimeType: "video/webm" });

    const secondUri = await uploadMoonshotAsset({ id: "vid-1" }, "video", options);
    expect(secondUri).toBe("ms://file_99");
    expect(uploads).toBe(1);

    const rewritten = await rewriteMoonshotVideoAssets(
      [
        {
          role: "user",
          content: [
            { type: "text", text: "analyze" },
            { type: "video", asset: { id: "vid-1" } },
          ],
        },
      ],
      options,
    );
    expect(rewritten).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "analyze" },
          { type: "video", url: "ms://file_99", mimeType: "video/webm" },
        ],
      },
    ]);

    await expect(
      uploadMoonshotAsset({ id: "vid-1" }, "video", {
        ...options,
        cache: new Map(),
        fetch: async () => new Response(JSON.stringify({}), { status: 200 }),
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ProviderContractError && err.kind === "server",
    );
  });

  it("parallelizes multi-message video uploads with bounded concurrency and preserves order", async () => {
    const { assets, store } = createTestAssets();
    for (let i = 0; i < 6; i += 1) {
      store.set(`v-${i}`, {
        bytes: new Uint8Array([i]),
        mimeType: "video/mp4",
        filename: `v-${i}.mp4`,
      });
    }

    let inFlight = 0;
    let maxInFlight = 0;
    let uploadCalls = 0;
    const mockFetch: typeof globalThis.fetch = async (_input, init) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      uploadCalls += 1;
      const bodyStr = Buffer.from(init?.body as Uint8Array).toString("utf8");
      const m = /filename="v-(\d+)\.mp4"/u.exec(bodyStr);
      const idx = Number(m?.[1] ?? 0);
      await new Promise((r) => setTimeout(r, (6 - idx) * 4));
      inFlight -= 1;
      return new Response(JSON.stringify({ id: `ms_id_${idx}` }), { status: 200 });
    };

    const messages = [
      ...Array.from({ length: 6 }, (_, i) => ({
        role: "user" as const,
        content: [{ type: "video" as const, asset: { id: `v-${i}` } }],
      })),
      {
        role: "user" as const,
        content: [{ type: "video" as const, asset: { id: "v-2" } }],
      },
    ];

    const rewritten = await rewriteMoonshotVideoAssets(messages, {
      baseUrl: "https://files.example.invalid/v1",
      apiKey: "ms-key",
      fetch: mockFetch,
      assets,
      signal: new AbortController().signal,
      cache: new Map(),
      mimeTypeCache: new Map(),
    });

    expect(uploadCalls).toBe(6);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    for (let i = 0; i < 6; i += 1) {
      expect(rewritten[i]).toEqual({
        role: "user",
        content: [{ type: "video", url: `ms://ms_id_${i}`, mimeType: "video/mp4" }],
      });
    }
    expect(rewritten[6]).toEqual({
      role: "user",
      content: [{ type: "video", url: "ms://ms_id_2", mimeType: "video/mp4" }],
    });
  });
});
