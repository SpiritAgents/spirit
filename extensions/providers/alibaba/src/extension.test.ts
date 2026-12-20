import assert from "node:assert/strict";
import { json as readJson } from "node:stream/consumers";
import { describe, it } from "vitest";

import { providerFixture } from "../../../../packages/provider/test/fixture.js";
import type { ProviderStreamEvent } from "@spiritagent/provider";

import { activate, ALIBABA_PROVIDER_ID } from "./extension.js";
import {
  ALIBABA_CN_BEIJING_OPENAI_BASE_URL,
  ALIBABA_TOKEN_PLAN_OPENAI_BASE_URL,
  resolveAlibabaBaseUrl,
} from "./endpoints.js";

describe("alibaba provider extension", () => {
  const { startServer, createTestContext } = providerFixture(
    "alibaba",
    "/compatible-mode/v1",
    "sk-dashscope-test",
  );

  it("injects enable_search and enable_code_interpreter on agent turns via @ai-sdk/alibaba", async () => {
    let seenBody: Record<string, unknown> | undefined;
    const { baseUrl } = await startServer(async (req, res) => {
      if (req.url === "/compatible-mode/v1/chat/completions" && req.method === "POST") {
        seenBody = (await readJson(req)) as Record<string, unknown>;
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-ali-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Qwen ready." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-ali-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const ctx = createTestContext({
      baseUrl,
      webSearchEnabled: true,
      codeInterpreterEnabled: true,
    });
    const instance = await activate().providers[ALIBABA_PROVIDER_ID].createInstance(ctx);
    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "qwen3-max", profile: undefined },
      knobs: { thinking: true },
      system: ["Be helpful."],
      messages: [{ role: "user", content: [{ type: "text", text: "Search and compute" }] }],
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
    assert.equal(text, "Qwen ready.");
    assert.equal(seenBody?.enable_search, true);
    assert.deepEqual(seenBody?.search_options, { search_strategy: "agent_max" });
    assert.equal(seenBody?.enable_code_interpreter, true);
  });

  it("applies DashScope cache_control breakpoints on multi-turn chat", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      capturedBodies.push((await readJson(req)) as Record<string, unknown>);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-ali-cache",
          object: "chat.completion.chunk",
          choices: [
            { index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" },
          ],
        })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    });

    const instance = await activate().providers[ALIBABA_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl, webSearchEnabled: false, codeInterpreterEnabled: false }),
    );

    const multiTurnMessages = [
      { role: "user" as const, content: [{ type: "text" as const, text: "First turn" }] },
      { role: "assistant" as const, content: [{ type: "text" as const, text: "Reply 1" }] },
      { role: "user" as const, content: [{ type: "text" as const, text: "Second turn" }] },
    ];

    for await (const _ of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "qwen3-max", profile: undefined },
      knobs: {},
      system: ["System instructions."],
      messages: multiTurnMessages,
      tools: [],
      signal: new AbortController().signal,
    })) {
      // drain
    }

    assert.equal(JSON.stringify(capturedBodies[0]).match(/"cache_control"/gu)?.length, 3);
  });

  it("requires workspaceId for ap-southeast-1 and eu-central-1 while ignoring it on token-plan", () => {
    assert.equal(resolveAlibabaBaseUrl({}), ALIBABA_CN_BEIJING_OPENAI_BASE_URL);
    assert.throws(
      () => resolveAlibabaBaseUrl({ billingPlan: "standard", site: "ap-southeast-1" }),
      /requires a workspaceId/u,
    );
    assert.throws(
      () => resolveAlibabaBaseUrl({ billingPlan: "standard", site: "eu-central-1" }),
      /requires a workspaceId/u,
    );
    assert.equal(
      resolveAlibabaBaseUrl({ billingPlan: "token-plan", site: "ap-southeast-1" }),
      ALIBABA_TOKEN_PLAN_OPENAI_BASE_URL,
    );
  });

  it("applies prompt cache and body flags in a single JSON pass without double-parsing on agent turns", async () => {
    const marker = "X".repeat(2048);
    let largeParses = 0;
    const origParse = JSON.parse;
    const seenBodies: Array<Record<string, unknown>> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      seenBodies.push((await readJson(req)) as Record<string, unknown>);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-ali-single",
          object: "chat.completion.chunk",
          choices: [
            { index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" },
          ],
        })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    });

    const instance = await activate().providers[ALIBABA_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl, webSearchEnabled: true, codeInterpreterEnabled: true }),
    );

    JSON.parse = ((...args: Parameters<typeof JSON.parse>) => {
      if (typeof args[0] === "string" && args[0].includes(marker)) {
        largeParses += 1;
      }
      return origParse(...args);
    }) as typeof JSON.parse;

    try {
      for await (const _ of instance.chat!.streamTurn({
        purpose: "agent",
        model: { name: "qwen3-max", profile: undefined },
        knobs: {},
        system: ["System"],
        messages: [{ role: "user", content: [{ type: "text", text: marker }] }],
        tools: [],
        signal: new AbortController().signal,
      })) {
        // drain
      }
    } finally {
      JSON.parse = origParse;
    }

    // Exactly 1 JSON.parse in the combined Alibaba fetch wrapper (instead of 2 stacked wrappers)
    assert.equal(largeParses, 1);
    assert.equal(seenBodies[0]?.enable_search, true);
    assert.equal(seenBodies[0]?.enable_code_interpreter, true);
    assert.equal(JSON.stringify(seenBodies[0]).match(/"cache_control"/gu)?.length, 2);
  });
});
