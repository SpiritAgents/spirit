import assert from "node:assert/strict";
import { json as readJson } from "node:stream/consumers";
import { describe, it } from "vitest";

import type { ProviderInstance } from "@spiritagent/provider";

import { providerFixture } from "../../../../packages/provider/test/fixture.js";
import { activate, NEBIUS_PROVIDER_ID } from "./extension.js";

describe("nebius-token-factory provider extension", () => {
  const { startServer, createTestContext } = providerFixture(
    "nebius-token-factory",
    "/v1",
    "nebius-test-key",
  );

  it("queries /models?verbose=true, filters non-chat roles, and streams chat and responses", async () => {
    const { baseUrl } = await startServer((req, res) => {
      if (req.url === "/v1/models?verbose=true" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: [
              {
                id: "example/multimodal-chat",
                name: "Example Multimodal Chat",
                status: "active",
                context_length: 131072,
                architecture: { modality: "text+image+video->text" },
                pricing: {
                  prompt: "0.00000003",
                  completion: "0.00000009",
                  input_cache_read: "0.00000001",
                  image: "0",
                  request: "0",
                  price_per_video_second: "0.125",
                  price_per_minute: "0.5",
                  unknown_meter: "1.50",
                },
              },
              {
                id: "example/embedding",
                status: "active",
                architecture: { modality: "text->embedding" },
              },
              {
                id: "example/deleted",
                status: "deleted",
                architecture: { modality: "text->text" },
              },
            ],
          }),
        );
        return;
      }

      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-nb-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Nebius chat." } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-nb-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }

      if (req.url === "/v1/responses" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events = [
          {
            type: "response.created",
            response: { id: "resp_nb_1", created_at: 1700000000, model: "example/multimodal-chat" },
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
            delta: "Nebius responses.",
          },
          {
            type: "response.completed",
            response: {
              id: "resp_nb_1",
              status: "completed",
              usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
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

    const collectText = async (instance: ProviderInstance): Promise<string> => {
      const deltas: string[] = [];
      for await (const event of instance.chat!.streamTurn({
        purpose: "agent",
        model: { name: "example/multimodal-chat", profile: undefined },
        knobs: {},
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        tools: [],
        signal: new AbortController().signal,
      })) {
        if (event.type === "text-delta") {
          deltas.push(event.delta);
        }
      }
      return deltas.join("");
    };

    const chatInstance = await activate().providers[NEBIUS_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "chat-completions", baseUrl }),
    );
    const models = await chatInstance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.name, "example/multimodal-chat");
    assert.deepEqual(models[0]?.capabilities, ["languageModel", "image", "video"]);
    assert.deepEqual(models[0]?.pricing, {
      inputPerTokenUsd: "0.00000003",
      outputPerTokenUsd: "0.00000009",
      cachedInputPerTokenUsd: "0.00000001",
      imagePerUnitUsd: "0",
      requestPerCallUsd: "0",
      pricePerMinuteUsd: "0.5",
      videoDurationPricing: [{ resolution: "default", costPerSecondUsd: "0.125" }],
    });
    assert.equal(models[0]?.effort, undefined);
    assert.equal(models[0]?.thinking, undefined);

    assert.equal(await collectText(chatInstance), "Nebius chat.");

    const responsesInstance = await activate().providers[NEBIUS_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "responses", baseUrl }),
    );
    assert.equal(await collectText(responsesInstance), "Nebius responses.");
  });

  it("forces reasoning on Responses for non-bare-OpenAI model IDs when effort is requested", async () => {
    const responsesBodies: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      if (req.url === "/v1/responses" && req.method === "POST") {
        responsesBodies.push((await readJson(req)) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `event: response.completed\ndata: ${JSON.stringify({
            type: "response.completed",
            response: {
              id: "resp_nb_reason",
              status: "completed",
              usage: { input_tokens: 3, output_tokens: 2 },
            },
          })}\n\n`,
        );
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[NEBIUS_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "responses", baseUrl }),
    );
    for await (const _event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "openai/gpt-5.4", profile: undefined },
      knobs: { effort: "high" },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Think" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      // drain
    }
    const reasoning = responsesBodies[0]?.reasoning as Record<string, unknown> | undefined;
    assert.equal(reasoning?.effort, "high");
    assert.deepEqual(responsesBodies[0]?.include, ["reasoning.encrypted_content"]);
  });
});
