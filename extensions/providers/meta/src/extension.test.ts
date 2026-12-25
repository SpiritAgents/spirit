import assert from "node:assert/strict";
import { text as readBody } from "node:stream/consumers";
import { describe, it } from "vitest";

import { ProviderContractError, type ProviderStreamEvent } from "@spiritagent/provider";

import { providerFixture, type SavedAsset } from "../../../../packages/provider/test/fixture.js";
import { activate, META_PROVIDER_ID } from "./extension.js";
import {
  META_UPLOAD_CACHE_MAX_ENTRIES,
  rewriteMetaResponsesAssets,
  uploadMetaResponsesAsset,
} from "./file-upload.js";

describe("meta provider extension", () => {
  const { startServer, createTestContext } = providerFixture("meta", "/v1", "meta-test-key");

  it("uploads Responses files with purpose user_data and generates/edits Muse images via ctx.assets", async () => {
    let uploadedBody = "";
    let seenEditPath = "";
    let seenEditBody: Record<string, unknown> | undefined;
    const seenResponsesBodies: Array<Record<string, unknown>> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      const body = await readBody(req);

      if (req.url === "/v1/files" && req.method === "POST") {
        uploadedBody = body;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "file_meta_77" }));
        return;
      }

      if (req.url === "/v1/responses" && req.method === "POST") {
        seenResponsesBodies.push(JSON.parse(body) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events = [
          {
            type: "response.created",
            response: { id: "resp_meta_1", created_at: 1700000000, model: "muse-wonder-1.0" },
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
            delta: "Meta Responses ready.",
          },
          {
            type: "response.completed",
            response: {
              id: "resp_meta_1",
              status: "completed",
              usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 },
            },
          },
        ];
        for (const ev of events) {
          res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
        }
        res.end();
        return;
      }

      if (req.url === "/v1/images/edits" && req.method === "POST") {
        seenEditPath = req.url;
        seenEditBody = JSON.parse(body) as Record<string, unknown>;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            output_format: "png",
            data: [{ b64_json: Buffer.from("MUSE_IMG").toString("base64") }],
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const savedAssets: SavedAsset[] = [];
    const ctx = createTestContext(
      { baseUrl, webSearchEnabled: true },
      { apiKey: "meta-live-key" },
      {
        assets: {
          "doc-1": {
            bytes: new Uint8Array([37, 80, 68, 70]),
            mimeType: "application/pdf",
            filename: "spec.pdf",
          },
          "vid-1": {
            bytes: new Uint8Array([0, 0, 0, 24]),
            mimeType: "video/mp4",
            filename: "clip.mp4",
          },
          "ref-img": {
            bytes: new Uint8Array([137, 80, 78, 71]),
            mimeType: "image/png",
            filename: "ref.png",
          },
        },
        savedAssets,
      },
    );

    const fileId = await uploadMetaResponsesAsset(
      { id: "doc-1", mimeType: "application/pdf" },
      {
        baseUrl,
        apiKey: "meta-live-key",
        fetch: ctx.fetch,
        assets: ctx.assets,
        signal: new AbortController().signal,
      },
    );
    assert.equal(fileId, "file_meta_77");
    assert.match(uploadedBody, /name="purpose"\r\n\r\nuser_data/);

    const instance = await activate().providers[META_PROVIDER_ID].createInstance(ctx);
    const out = await instance.modelCapabilities!.imageGeneration!.invoke({
      model: "muse-image-1.0",
      prompt: "Add warm sunlight",
      options: { size: "1024x1024" },
      references: [{ id: "ref-img", mimeType: "image/png" }],
      signal: new AbortController().signal,
    });
    assert.equal(seenEditPath, "/v1/images/edits");
    assert.equal("moderation" in (seenEditBody ?? {}), false);
    assert.equal(Array.isArray(seenEditBody?.images), true);
    assert.equal(out.length, 1);
    assert.equal(savedAssets.length, 1);
    assert.equal(savedAssets[0]?.mimeType, "image/png");

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "muse-wonder-1.0", profile: undefined },
      knobs: { effort: "high" },
      system: ["Be helpful."],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Analyze video" },
            { type: "video", asset: { id: "vid-1", mimeType: "video/mp4" }, mimeType: "video/mp4" },
          ],
        },
      ],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }
    assert.equal(
      events.some((e) => e.type === "error"),
      false,
      `Unexpected stream error: ${JSON.stringify(events)}`,
    );
    const text = events
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "Meta Responses ready.");
    assert.deepEqual(seenResponsesBodies[0]?.reasoning, { effort: "high", summary: "auto" });
    assert.ok(
      Array.isArray(seenResponsesBodies[0]?.include) &&
        seenResponsesBodies[0].include.includes("reasoning.encrypted_content"),
    );
    const inputItems = seenResponsesBodies[0]?.input as Array<{
      content?: Array<{ type?: string; file_id?: string }>;
    }>;
    const inputFile = inputItems
      .flatMap((item) => (Array.isArray(item.content) ? item.content : []))
      .find((part) => part.type === "input_file");
    assert.deepEqual(inputFile, { type: "input_file", file_id: "file_meta_77" });
  });

  it("throws ProviderContractError on null image response or null image items", async () => {
    let responsePayload: unknown = null;
    const { baseUrl } = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(responsePayload));
    });

    const instance = await activate().providers[META_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl }),
    );

    await assert.rejects(
      () =>
        instance.modelCapabilities!.imageGeneration!.invoke({
          model: "muse-image-1.0",
          prompt: "Test",
          signal: new AbortController().signal,
          options: {},
          references: [],
        }),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "server",
    );

    responsePayload = { data: [null] };
    await assert.rejects(
      () =>
        instance.modelCapabilities!.imageGeneration!.invoke({
          model: "muse-image-1.0",
          prompt: "Test",
          signal: new AbortController().signal,
          options: {},
          references: [],
        }),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "server",
    );
  });

  it("uploads multi-message assets with bounded concurrency, preserves order, deduplicates, and bounds uploadCache via LRU", async () => {
    const assetsMap: Record<string, { bytes: Uint8Array; mimeType: string; filename: string }> = {};
    for (let i = 0; i < 8; i += 1) {
      assetsMap[`doc-${i}`] = {
        bytes: new Uint8Array([i + 1]),
        mimeType: "application/pdf",
        filename: `doc-${i}.pdf`,
      };
    }
    const ctx = createTestContext({ baseUrl: "http://127.0.0.1:1/v1" }, {}, { assets: assetsMap });

    let inFlight = 0;
    let maxInFlight = 0;
    let uploadCalls = 0;
    const mockFetch: typeof globalThis.fetch = async (_input, init) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      uploadCalls += 1;
      const bodyStr = Buffer.from(init?.body as Uint8Array).toString("utf8");
      const match = /filename="doc-(\d+)\.pdf"/u.exec(bodyStr);
      const idx = Number(match?.[1] ?? 0);
      // Reverse delay so later uploads finish earlier, proving order preservation
      await new Promise((r) => setTimeout(r, (8 - idx) * 4));
      inFlight -= 1;
      return new Response(JSON.stringify({ id: `file_${idx}` }), { status: 200 });
    };

    const messages = [
      ...Array.from({ length: 8 }, (_, i) => ({
        role: "user" as const,
        content: [
          {
            type: "file" as const,
            asset: { id: `doc-${i}`, mimeType: "application/pdf" },
            mimeType: "application/pdf",
          },
        ],
      })),
      // Duplicate reference to doc-0 must not trigger a second upload
      {
        role: "user" as const,
        content: [
          {
            type: "file" as const,
            asset: { id: "doc-0", mimeType: "application/pdf" },
            mimeType: "application/pdf",
          },
        ],
      },
    ];

    const cache = new Map<string, string>();
    const rewritten = await rewriteMetaResponsesAssets(messages, {
      baseUrl: "http://127.0.0.1:1/v1",
      apiKey: "meta-key",
      fetch: mockFetch,
      assets: ctx.assets,
      signal: new AbortController().signal,
      cache,
    });

    assert.equal(uploadCalls, 8);
    assert.ok(maxInFlight > 1 && maxInFlight <= 4, `expected 2..4 in-flight, got ${maxInFlight}`);
    for (let i = 0; i < 8; i += 1) {
      const part = rewritten[i]?.role === "user" ? rewritten[i]!.content[0] : undefined;
      assert.deepEqual(part, {
        type: "file",
        url: `https://meta-file.spirit.invalid/file_${i}`,
        mimeType: "application/pdf",
      });
    }
    const dupPart = rewritten[8]?.role === "user" ? rewritten[8]!.content[0] : undefined;
    assert.deepEqual(dupPart, {
      type: "file",
      url: "https://meta-file.spirit.invalid/file_0",
      mimeType: "application/pdf",
    });

    // LRU eviction bounds uploadCache to META_UPLOAD_CACHE_MAX_ENTRIES while retaining recently touched entries
    const lruCache = new Map<string, string>();
    const totalEntries = META_UPLOAD_CACHE_MAX_ENTRIES + 20;
    const lruAssets: Record<string, { bytes: Uint8Array; mimeType: string; filename: string }> = {};
    for (let i = 0; i < totalEntries; i += 1) {
      lruAssets[`a-${i}`] = {
        bytes: new Uint8Array([1]),
        mimeType: "application/pdf",
        filename: `a-${i}.pdf`,
      };
    }
    const lruCtx = createTestContext(
      { baseUrl: "http://127.0.0.1:1/v1" },
      {},
      { assets: lruAssets },
    );
    const fastFetch: typeof globalThis.fetch = async (_input, init) => {
      const bodyStr = Buffer.from(init?.body as Uint8Array).toString("utf8");
      const m = /filename="a-(\d+)\.pdf"/u.exec(bodyStr);
      return new Response(JSON.stringify({ id: `f_${m?.[1]}` }), { status: 200 });
    };
    const lruOpts = {
      baseUrl: "http://127.0.0.1:1/v1",
      apiKey: "k",
      fetch: fastFetch,
      assets: lruCtx.assets,
      signal: new AbortController().signal,
      cache: lruCache,
    };
    for (let i = 0; i < META_UPLOAD_CACHE_MAX_ENTRIES; i += 1) {
      await uploadMetaResponsesAsset({ id: `a-${i}` }, lruOpts);
    }
    // Touch a-0 so a-1 becomes the LRU victim
    assert.equal(await uploadMetaResponsesAsset({ id: "a-0" }, lruOpts), "f_0");
    await uploadMetaResponsesAsset({ id: `a-${META_UPLOAD_CACHE_MAX_ENTRIES}` }, lruOpts);
    assert.equal(lruCache.size, META_UPLOAD_CACHE_MAX_ENTRIES);
    assert.equal(lruCache.has("http://127.0.0.1:1/v1/files\0user_data\0a-0"), true);
    assert.equal(lruCache.has("http://127.0.0.1:1/v1/files\0user_data\0a-1"), false);

    // Sibling in-flight uploads are aborted immediately when one upload in the batch fails
    let siblingAborted = false;
    const abortTestFetch: typeof globalThis.fetch = async (_input, init) => {
      const bodyStr = Buffer.from(init?.body as Uint8Array).toString("utf8");
      if (bodyStr.includes('filename="doc-1.pdf"')) {
        return new Response("unauthorized", { status: 401 });
      }
      return new Promise<Response>((_resolve, reject) => {
        const abortNow = () => {
          siblingAborted = true;
          reject(new DOMException("Aborted", "AbortError"));
        };
        if (init?.signal?.aborted) {
          abortNow();
        } else {
          init?.signal?.addEventListener("abort", abortNow, { once: true });
        }
      });
    };
    await assert.rejects(
      () =>
        rewriteMetaResponsesAssets(
          [
            {
              role: "user",
              content: [
                {
                  type: "file",
                  asset: { id: "doc-0", mimeType: "application/pdf" },
                  mimeType: "application/pdf",
                },
                {
                  type: "file",
                  asset: { id: "doc-1", mimeType: "application/pdf" },
                  mimeType: "application/pdf",
                },
              ],
            },
          ],
          {
            baseUrl: "http://127.0.0.1:1/v1",
            apiKey: "meta-key",
            fetch: abortTestFetch,
            assets: ctx.assets,
            signal: new AbortController().signal,
          },
        ),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "auth",
    );
    assert.equal(siblingAborted, true);
  });
});
