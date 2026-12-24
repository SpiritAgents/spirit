import assert from "node:assert/strict";
import { describe, it } from "vitest";

import { ProviderContractError, type ProviderStreamEvent } from "@spiritagent/provider";

import { providerFixture, type SavedAsset } from "../../../../packages/provider/test/fixture.js";
import { createSiliconFlowInstance } from "./extension.js";

describe("siliconflow provider extension", () => {
  const { startServer, createTestContext } = providerFixture("siliconflow", "/v1", "sk-sf-test");

  it("merges 3-query catalog, streams chat, and runs siliconflow image & video generation", async () => {
    let statusCalls = 0;
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18]);
    let serverBaseUrl = "";

    const { baseUrl } = await startServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (url.pathname === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        if (url.searchParams.get("type") === "image") {
          res.end(JSON.stringify({ data: [{ id: "Kwai-Kolors/Kolors" }] }));
        } else if (url.searchParams.get("sub_type") === "text-to-video") {
          res.end(JSON.stringify({ data: [{ id: "Wan-AI/Wan2.1-T2V-14B" }] }));
        } else {
          res.end(
            JSON.stringify({
              data: [{ id: "Qwen/Qwen2.5-VL-72B-Instruct" }, { id: "deepseek-ai/DeepSeek-V3" }],
            }),
          );
        }
        return;
      }

      if (url.pathname === "/v1/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-sf-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "deepseek-ai/DeepSeek-V3",
            choices: [
              { index: 0, delta: { role: "assistant", content: "SF OK." }, finish_reason: null },
            ],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-sf-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "deepseek-ai/DeepSeek-V3",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
          })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      if (url.pathname === "/v1/images/generations" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ images: [{ url: `${serverBaseUrl}/img/1.png` }] }));
        return;
      }

      if (url.pathname === "/v1/img/1.png" && req.method === "GET") {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(pngBytes);
        return;
      }

      if (url.pathname === "/v1/video/submit" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ requestId: "req_sf_1" }));
        return;
      }

      if (url.pathname === "/v1/video/status" && req.method === "POST") {
        statusCalls += 1;
        res.writeHead(200, { "content-type": "application/json" });
        if (statusCalls === 1) {
          res.end(JSON.stringify({ status: "InQueue" }));
        } else {
          res.end(
            JSON.stringify({
              status: "Succeed",
              results: { videos: [{ url: `${serverBaseUrl}/vid/1.mp4` }] },
            }),
          );
        }
        return;
      }

      if (url.pathname === "/v1/vid/1.mp4" && req.method === "GET") {
        res.writeHead(200, { "content-type": "video/mp4" });
        res.end(mp4Bytes);
        return;
      }

      res.writeHead(404);
      res.end();
    });
    serverBaseUrl = baseUrl;

    const savedAssets: SavedAsset[] = [];
    const instance = createSiliconFlowInstance(
      createTestContext(
        { site: "intl", protocol: "chat-completions", baseUrl },
        { apiKey: "sk-sf" },
        { savedAssets },
      ),
      { videoPollTiming: { initialDelayMs: 5, maxDelayMs: 10, timeoutMs: 2000 } },
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 4);
    assert.ok(
      models.find((m) => m.name === "Qwen/Qwen2.5-VL-72B-Instruct")?.capabilities.includes("image"),
    );
    assert.deepEqual(models.find((m) => m.name === "Kwai-Kolors/Kolors")?.capabilities, [
      "imageGeneration",
    ]);
    assert.deepEqual(models.find((m) => m.name === "Wan-AI/Wan2.1-T2V-14B")?.capabilities, [
      "videoGeneration",
    ]);

    const events: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "deepseek-ai/DeepSeek-V3", profile: undefined },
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
    assert.equal(text, "SF OK.");

    const common = {
      prompt: "Landscape",
      model: "sample",
      signal: new AbortController().signal,
      references: [],
    };
    await assert.rejects(
      instance.modelCapabilities!.imageGeneration!.invoke({
        ...common,
        options: { size: "1536x1024" },
      }),
      { kind: "invalid-request" },
    );
    await assert.rejects(
      instance.modelCapabilities!.videoGeneration!.invoke({
        ...common,
        options: { aspect_ratio: "4:3" },
      }),
      { kind: "invalid-request" },
    );
    const img = await instance.modelCapabilities!.imageGeneration!.invoke({
      model: "Kwai-Kolors/Kolors",
      prompt: "mountain",
      signal: new AbortController().signal,
      options: { size: "1024x1024" },
      references: [],
    });
    assert.equal(img.length, 1);

    const vid = await instance.modelCapabilities!.videoGeneration!.invoke({
      model: "Wan-AI/Wan2.1-T2V-14B",
      prompt: "ocean",
      signal: new AbortController().signal,
      options: { aspect_ratio: "9:16" },
      references: [],
    });
    assert.equal(vid.length, 1);
    assert.equal(savedAssets.length, 2);
  });

  it("throws ProviderContractError on null image, video submit, or video status payloads", async () => {
    let submitPayload: unknown = null;
    const { baseUrl } = await startServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url === "/v1/images/generations" && req.method === "POST") {
        res.end("null");
        return;
      }
      if (req.url === "/v1/video/submit" && req.method === "POST") {
        res.end(JSON.stringify(submitPayload));
        return;
      }
      if (req.url === "/v1/video/status" && req.method === "POST") {
        res.end("null");
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const instance = createSiliconFlowInstance(createTestContext({ site: "intl", baseUrl }), {
      videoPollTiming: { initialDelayMs: 5, maxDelayMs: 10, timeoutMs: 2000 },
    });

    await assert.rejects(
      () =>
        instance.modelCapabilities!.imageGeneration!.invoke({
          model: "Kwai-Kolors/Kolors",
          prompt: "mountain",
          signal: new AbortController().signal,
          options: {},
          references: [],
        }),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "server",
    );

    await assert.rejects(
      () =>
        instance.modelCapabilities!.videoGeneration!.invoke({
          model: "Wan-AI/Wan2.1-T2V-14B",
          prompt: "ocean",
          signal: new AbortController().signal,
          options: {},
          references: [],
        }),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "server",
    );

    submitPayload = { requestId: "sf_null_poll" };
    await assert.rejects(
      () =>
        instance.modelCapabilities!.videoGeneration!.invoke({
          model: "Wan-AI/Wan2.1-T2V-14B",
          prompt: "ocean",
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
