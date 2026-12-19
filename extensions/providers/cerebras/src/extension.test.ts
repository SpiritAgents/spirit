import assert from "node:assert/strict";
import { json as readJson } from "node:stream/consumers";
import { describe, it } from "vitest";

import { ProviderContractError, type ProviderStreamEvent } from "@spiritagent/provider";

import { providerFixture } from "../../../../packages/provider/test/fixture.js";
import { activate, CEREBRAS_PROVIDER_ID } from "./extension.js";

describe("cerebras provider extension", () => {
  const { startServer, createTestContext } = providerFixture("cerebras", "/v1", "csk-test");

  it("enriches authenticated Shared models from public metadata and streams chat with thinking off", async () => {
    const requestBodies: Array<Record<string, unknown>> = [];
    const seenUrls: Array<{ url: string; auth: string | undefined }> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      seenUrls.push({ url: req.url ?? "", auth: req.headers.authorization });

      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ id: "gpt-oss-120b" }, { id: "qwen-3.8-27b" }, { id: "dedicated-endpoint-id" }],
          }),
        );
        return;
      }

      if (req.url === "/public/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                id: "gpt-oss-120b",
                name: "OpenAI GPT OSS",
                capabilities: { vision: false, reasoning: true },
                limits: { max_context_length: 131072, max_completion_tokens: 40960 },
                pricing: { prompt: "0.00000035", completion: "0.00000075" },
              },
              {
                id: "qwen-3.8-27b",
                name: "Qwen 3.8 27B",
                capabilities: { vision: true, reasoning: true },
                limits: { max_context_length: 131072, max_completion_tokens: 32768 },
              },
            ],
          }),
        );
        return;
      }

      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        requestBodies.push((await readJson(req)) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-cb-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Fast reply." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-cb-1",
            object: "chat.completion.chunk",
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

    const instance = await activate().providers[CEREBRAS_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl }, { apiKey: "csk-live" }),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.deepEqual(
      models.map((m) => m.name),
      ["gpt-oss-120b", "qwen-3.8-27b"],
    );
    assert.deepEqual(models[0]?.thinking, { always: true });
    assert.equal(models[0]?.contextLength, 131072);
    assert.deepEqual(models[1]?.thinking, { switchable: true });
    assert.ok(models[1]?.capabilities.includes("image"));
    assert.equal(seenUrls[0]?.auth, "Bearer csk-live");
    assert.equal(seenUrls[1]?.auth, undefined);

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "qwen-3.8-27b", profile: undefined },
      knobs: { thinking: false },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    assert.equal(requestBodies[0]?.reasoning_effort, "none");
    const text = events
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "Fast reply.");
  });

  it("omits reasoning_effort when thinking is turned off for always-on gpt-oss-120b while disabling it on qwen", async () => {
    const requestBodies: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      requestBodies.push((await readJson(req)) as Record<string, unknown>);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-cb-cc",
          object: "chat.completion.chunk",
          choices: [
            { index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" },
          ],
        })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    });

    const instance = await activate().providers[CEREBRAS_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl }),
    );

    for await (const _ of instance.chat!.streamTurn({
      purpose: "agent",
      model: {
        name: "gpt-oss-120b",
        profile: {
          name: "gpt-oss-120b",
          capabilities: ["languageModel"],
          thinking: { always: true },
          effort: { values: ["none", "low", "medium", "high"] },
          source: "catalog",
        },
      },
      knobs: { thinking: false },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      // drain
    }

    for await (const _ of instance.chat!.streamTurn({
      purpose: "agent",
      model: {
        name: "qwen-3.8-27b",
        profile: {
          name: "qwen-3.8-27b",
          capabilities: ["languageModel"],
          thinking: { switchable: true },
          source: "catalog",
        },
      },
      knobs: { thinking: false },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      // drain
    }

    assert.equal("reasoning_effort" in (requestBodies[0] ?? {}), false);
    assert.equal(requestBodies[1]?.reasoning_effort, "none");
  });

  it("rethrows abort during additive public enrichment", async () => {
    const controller = new AbortController();
    const ctx = createTestContext({ baseUrl: "http://127.0.0.1:1/v1" });
    ctx.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/v1/models") && !url.includes("/public/")) {
        return new Response(JSON.stringify({ data: [{ id: "gpt-oss-120b" }] }), { status: 200 });
      }
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    };
    const instance = await activate().providers[CEREBRAS_PROVIDER_ID].createInstance(ctx);
    await assert.rejects(
      () => instance.catalog!.list(controller.signal),
      (err: unknown) =>
        err instanceof ProviderContractError && err.kind === "aborted" && err.retryable === false,
    );
  });
});
