import assert from "node:assert/strict";
import { text as readBody } from "node:stream/consumers";
import { describe, it } from "vitest";

import type { ProviderStreamEvent } from "@spiritagent/provider";

import { providerFixture } from "../../../../packages/provider/test/fixture.js";
import { activate, MINIMAX_PROVIDER_ID } from "./extension.js";
import {
  MINIMAX_UPLOAD_CACHE_MAX_ENTRIES,
  prepareMiniMaxVideoMessages,
  uploadMiniMaxAsset,
} from "./file-upload.js";

describe("minimax provider extension", () => {
  const { startServer, createTestContext } = providerFixture("minimax", "", "mm-test-key");

  it("uploads video assets to /v1/files/upload -> mm_file://{id} and injects web_search_20250305", async () => {
    let uploadedBody = "";
    const seenRequestBodies: Array<Record<string, unknown>> = [];

    const { origin } = await startServer(async (req, res) => {
      const body = await readBody(req);

      if (req.url === "/v1/files/upload" && req.method === "POST") {
        uploadedBody = body;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ file: { file_id: 987654 } }));
        return;
      }

      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "MiniMax-M3" }] }));
        return;
      }

      if (req.url === "/anthropic/v1/messages" && req.method === "POST") {
        seenRequestBodies.push(JSON.parse(body) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `event: message_start\ndata: ${JSON.stringify({
            type: "message_start",
            message: {
              id: "msg_mm_1",
              type: "message",
              role: "assistant",
              model: "MiniMax-M3",
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 10, output_tokens: 0 },
            },
          })}\n\n`,
        );
        res.write(
          `event: content_block_start\ndata: ${JSON.stringify({
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          })}\n\n`,
        );
        res.write(
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "MiniMax ready." },
          })}\n\n`,
        );
        res.write(
          `event: content_block_stop\ndata: ${JSON.stringify({
            type: "content_block_stop",
            index: 0,
          })}\n\n`,
        );
        res.write(
          `event: message_delta\ndata: ${JSON.stringify({
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 4 },
          })}\n\n`,
        );
        res.end(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`);
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const baseUrl = `${origin}/anthropic/v1`;
    const ctx = createTestContext(
      { site: "intl", baseUrl, webSearchEnabled: true },
      { apiKey: "mm-live-key" },
      {
        assets: {
          "vid-1": {
            bytes: new Uint8Array([4, 5, 6]),
            mimeType: "video/mp4",
            filename: "sample.mp4",
          },
        },
      },
    );

    const uri = await uploadMiniMaxAsset(
      { id: "vid-1", mimeType: "video/mp4" },
      "video_understanding",
      {
        uploadUrl: `${origin}/v1/files/upload`,
        apiKey: "mm-live-key",
        fetch: ctx.fetch,
        assets: ctx.assets,
        signal: new AbortController().signal,
      },
    );
    assert.equal(uri, "mm_file://987654");
    assert.match(uploadedBody, /name="purpose"\r\n\r\nvideo_understanding/);

    const instance = await activate().providers[MINIMAX_PROVIDER_ID].createInstance(ctx);
    const listed = await instance.catalog!.list(new AbortController().signal);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.name, "MiniMax-M3");

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "MiniMax-M3", profile: undefined },
      knobs: {},
      system: ["Be helpful."],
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
    assert.equal(text, "MiniMax ready.");
    assert.ok(
      Array.isArray(seenRequestBodies[0]?.tools) &&
        seenRequestBodies[0].tools.some(
          (t: unknown) =>
            typeof t === "object" &&
            t !== null &&
            (t as Record<string, unknown>).type === "web_search_20250305" &&
            (t as Record<string, unknown>).name === "web_search",
        ),
    );

    const videoEvents: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "MiniMax-M3", profile: undefined },
      knobs: { thinking: true },
      system: ["Be helpful."],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Describe this clip" },
            { type: "video", asset: { id: "vid-1" } },
          ],
        },
      ],
      tools: [],
      signal: new AbortController().signal,
    })) {
      videoEvents.push(event);
    }
    assert.equal(
      videoEvents.some((e) => e.type === "error"),
      false,
    );
    assert.deepEqual(seenRequestBodies[1]?.thinking, { type: "adaptive" });
    const wireMessages = seenRequestBodies[1]?.messages as Array<{
      role?: string;
      content?: Array<Record<string, unknown>>;
    }>;
    assert.deepEqual(wireMessages?.[0]?.content, [
      { type: "text", text: "Describe this clip" },
      { type: "video", source: { type: "url", url: "mm_file://987654" } },
    ]);

    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "MiniMax-M3", profile: undefined },
      knobs: { thinking: false },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Quick reply" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      assert.notEqual(event.type, "error");
    }
    assert.deepEqual(seenRequestBodies[2]?.thinking, { type: "disabled" });
  });

  it("parallelizes multi-message MiniMax video uploads with deterministic placeholders and bounded LRU cache", async () => {
    const assetsMap: Record<string, { bytes: Uint8Array; mimeType: string; filename: string }> = {};
    for (let i = 0; i < 6; i += 1) {
      assetsMap[`mv-${i}`] = {
        bytes: new Uint8Array([i + 1]),
        mimeType: "video/mp4",
        filename: `mv-${i}.mp4`,
      };
    }
    const ctx = createTestContext(
      { baseUrl: "http://127.0.0.1:1/anthropic/v1" },
      {},
      { assets: assetsMap },
    );

    let inFlight = 0;
    let maxInFlight = 0;
    const cache = new Map<string, string>();
    const prepared = await prepareMiniMaxVideoMessages(
      Array.from({ length: 6 }, (_, i) => ({
        role: "user" as const,
        content: [{ type: "video" as const, asset: { id: `mv-${i}` } }],
      })),
      {
        uploadUrl: "http://127.0.0.1:1/v1/files/upload",
        apiKey: "mm-key",
        fetch: async (_input, init) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          const bodyStr = Buffer.from(init?.body as Uint8Array).toString("utf8");
          const idx = Number(/filename="mv-(\d+)\.mp4"/u.exec(bodyStr)?.[1] ?? 0);
          await new Promise((r) => setTimeout(r, (6 - idx) * 4));
          inFlight -= 1;
          return new Response(JSON.stringify({ file: { file_id: `mm_${idx}` } }), { status: 200 });
        },
        assets: ctx.assets,
        signal: new AbortController().signal,
        cache,
      },
    );

    assert.ok(maxInFlight > 1 && maxInFlight <= 4);
    assert.equal(prepared.videoPlaceholders.size, 6);
    for (let i = 0; i < 6; i += 1) {
      const msg = prepared.messages[i];
      assert.ok(msg && msg.role === "user");
      const part = msg.content[0];
      assert.ok(part && part.type === "text");
      assert.equal(prepared.videoPlaceholders.get(part.text), `mm_file://mm_${i}`);
    }
    assert.ok(cache.size <= MINIMAX_UPLOAD_CACHE_MAX_ENTRIES);
  });
});
