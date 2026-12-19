import assert from "node:assert/strict";
import { json as readJson } from "node:stream/consumers";
import { describe, it } from "vitest";

import type { ProviderStreamEvent } from "@spiritagent/provider";

import { providerFixture } from "../../../../packages/provider/test/fixture.js";
import { activate, GROQ_PROVIDER_ID } from "./extension.js";

describe("groq provider extension", () => {
  const { startServer, createTestContext } = providerFixture("groq", "/openai/v1", "gsk-test-key");

  it("filters active chat models and streams Groq completions with reasoning_effort", async () => {
    const requestBodies: Array<Record<string, unknown>> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      if (req.url === "/openai/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                id: "openai/gpt-oss-20b",
                object: "model",
                active: true,
                context_window: 131072,
                max_completion_tokens: 32768,
              },
              {
                id: "whisper-large-v3",
                object: "model",
                active: true,
              },
              {
                id: "retired-model",
                object: "model",
                active: false,
              },
            ],
          }),
        );
        return;
      }

      if (req.url === "/openai/v1/chat/completions" && req.method === "POST") {
        requestBodies.push((await readJson(req)) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-groq-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Groq fast." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-groq-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[GROQ_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl }, { apiKey: "gsk-live" }),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.name, "openai/gpt-oss-20b");
    assert.equal(models[0]?.contextLength, 131072);
    assert.equal(models[0]?.outputLimit, 32768);
    assert.deepEqual(models[0]?.effort, { values: ["low", "medium", "high"] });

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "openai/gpt-oss-20b", profile: undefined },
      knobs: { effort: "medium" },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    assert.equal(requestBodies[0]?.reasoning_effort, "medium");
    const text = events
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "Groq fast.");
  });
});
