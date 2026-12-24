import assert from "node:assert/strict";
import { text as readBody } from "node:stream/consumers";
import { describe, it } from "vitest";

import { ProviderContractError, type ProviderStreamEvent } from "@spiritagent/provider";

import { providerFixture, type SavedAsset } from "../../../../packages/provider/test/fixture.js";
import { createDeepInfraInstance } from "./extension.js";

describe("deepinfra provider extension", () => {
  const { startServer, createTestContext } = providerFixture(
    "deepinfra",
    "/v1/openai",
    "di-test-key",
  );

  it("streams chat, generates OpenAI images & DeepInfra v1/videos, and lists /models/list", async () => {
    const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
    const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18]);
    let pollCalls = 0;
    let videoCreateBody: Record<string, unknown> | undefined;
    let origin = "";

    const { baseUrl } = await startServer(async (req, res) => {
      const rawBody = await readBody(req);

      if (req.url === "/models/list" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify([
            {
              model_name: "meta-llama/Llama-4-Maverick",
              type: "text-generation",
              max_tokens: 131072,
              tags: ["multimodal"],
              pricing: {
                type: "tokens",
                cents_per_input_token: 0.00002,
                cents_per_output_token: 0.00006,
              },
            },
            { model_name: "black-forest-labs/FLUX-1-schnell", type: "text-to-image" },
            { model_name: "Wan-AI/Wan2.1", type: "text-to-video" },
            { model_name: "old/deprecated-model", type: "text-generation", deprecated: 1700000000 },
            { model_name: "BAAI/bge-base", type: "embeddings" },
          ]),
        );
        return;
      }

      if (req.url === "/v1/openai/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-di-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "meta-llama/Llama-4-Maverick",
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: "DeepInfra OK." },
                finish_reason: null,
              },
            ],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-di-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "meta-llama/Llama-4-Maverick",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 },
          })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      if (req.url === "/v1/openai/images/generations" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ b64_json: pngBase64 }] }));
        return;
      }

      if (req.url === "/v1/videos" && req.method === "POST") {
        videoCreateBody = JSON.parse(rawBody) as Record<string, unknown>;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "di_vid_1" }));
        return;
      }

      if (req.url === "/v1/videos/di_vid_1" && req.method === "GET") {
        pollCalls += 1;
        res.writeHead(200, { "content-type": "application/json" });
        if (pollCalls === 1) {
          res.end(JSON.stringify({ status: "running" }));
        } else {
          res.end(
            JSON.stringify({
              status: "succeeded",
              data: [{ video_url: `${origin}/download/di.mp4` }],
            }),
          );
        }
        return;
      }

      if (req.url === "/download/di.mp4" && req.method === "GET") {
        res.writeHead(200, { "content-type": "video/mp4" });
        res.end(mp4Bytes);
        return;
      }

      res.writeHead(404);
      res.end();
    });
    origin = new URL(baseUrl).origin;

    const savedAssets: SavedAsset[] = [];
    const instance = createDeepInfraInstance(
      createTestContext({ baseUrl }, { apiKey: "di-live" }, { savedAssets }),
      { videoPollTiming: { initialDelayMs: 5, maxDelayMs: 10, timeoutMs: 2000 } },
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 3);
    assert.ok(
      models.find((m) => m.name === "meta-llama/Llama-4-Maverick")?.capabilities.includes("image"),
    );
    assert.deepEqual(
      models.find((m) => m.name === "black-forest-labs/FLUX-1-schnell")?.capabilities,
      ["imageGeneration"],
    );
    assert.deepEqual(models.find((m) => m.name === "Wan-AI/Wan2.1")?.capabilities, [
      "videoGeneration",
    ]);

    const events: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "meta-llama/Llama-4-Maverick", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(ev);
    }
    const text = events
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "DeepInfra OK.");

    const img = await instance.modelCapabilities!.imageGeneration!.invoke({
      model: "black-forest-labs/FLUX-1-schnell",
      prompt: "bridge",
      signal: new AbortController().signal,
      options: {},
      references: [],
    });
    assert.equal(img.length, 1);

    const vid = await instance.modelCapabilities!.videoGeneration!.invoke({
      model: "Wan-AI/Wan2.1",
      prompt: "river",
      signal: new AbortController().signal,
      options: { duration: 5, aspect_ratio: "16:9", resolution: "1280x720" },
      references: [],
    });
    assert.equal(vid.length, 1);
    assert.equal(videoCreateBody?.seconds, 5);
    assert.equal(videoCreateBody?.aspect_ratio, "16:9");
    assert.equal(videoCreateBody?.size, "1280x720");
    assert.equal(savedAssets.length, 2);
  });

  it("throws ProviderContractError instead of TypeError on null video create or poll payloads", async () => {
    let createPayload: unknown = null;
    const { baseUrl } = await startServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url === "/v1/videos" && req.method === "POST") {
        res.end(JSON.stringify(createPayload));
        return;
      }
      if (req.url === "/v1/videos/vid_null" && req.method === "GET") {
        res.end("null");
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const instance = createDeepInfraInstance(createTestContext({ baseUrl }), {
      videoPollTiming: { initialDelayMs: 5, maxDelayMs: 10, timeoutMs: 2000 },
    });

    await assert.rejects(
      () =>
        instance.modelCapabilities!.videoGeneration!.invoke({
          model: "Wan-AI/Wan2.1",
          prompt: "river",
          signal: new AbortController().signal,
          options: {},
          references: [],
        }),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "server",
    );

    createPayload = { id: "vid_null" };
    await assert.rejects(
      () =>
        instance.modelCapabilities!.videoGeneration!.invoke({
          model: "Wan-AI/Wan2.1",
          prompt: "river",
          signal: new AbortController().signal,
          options: {},
          references: [],
        }),
      (err: unknown) =>
        err instanceof ProviderContractError &&
        err.kind === "server" &&
        /non-object payload/u.test(err.message),
    );
  });
});
