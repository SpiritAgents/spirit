import assert from "node:assert/strict";
import { json as readJson, text as readBody } from "node:stream/consumers";
import { describe, it } from "vitest";

import type { ProviderStreamEvent } from "@spiritagent/provider";

import { providerFixture, type SavedAsset } from "../../../../packages/provider/test/fixture.js";
import { activate, OPENAI_PROVIDER_ID, parseOpenAiCatalogPayload } from "./extension.js";

describe("openai provider extension", () => {
  const { startServer, createTestContext } = providerFixture("openai", "/v1", "sk-openai-test");

  it("streams Responses with web_search enabled, generates images, and lists enriched models", async () => {
    const responseBodies: Array<Record<string, unknown>> = [];
    const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");

    const { baseUrl } = await startServer(async (req, res) => {
      const rawBody = await readBody(req);

      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ id: "gpt-5.4" }, { id: "gpt-image-1" }],
          }),
        );
        return;
      }

      if (req.url === "/v1/images/generations" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ b64_json: pngBase64, revised_prompt: "A crisp geometric logo" }],
          }),
        );
        return;
      }

      if (req.url === "/v1/responses" && req.method === "POST") {
        responseBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events = [
          {
            type: "response.created",
            response: { id: "resp_openai_1", created_at: 1700000000, model: "gpt-5.4" },
          },
          {
            type: "response.output_item.added",
            output_index: 0,
            item: { id: "ws_1", type: "web_search_call", status: "in_progress" },
          },
          {
            type: "response.output_item.done",
            output_index: 0,
            item: {
              id: "ws_1",
              type: "web_search_call",
              status: "completed",
              action: { type: "search", query: "spirit providers" },
            },
          },
          {
            type: "response.output_item.added",
            output_index: 1,
            item: { id: "msg_1", type: "message", role: "assistant", content: [] },
          },
          {
            type: "response.output_text.delta",
            item_id: "msg_1",
            output_index: 1,
            content_index: 0,
            delta: "Found it.",
          },
          {
            type: "response.completed",
            response: {
              id: "resp_openai_1",
              status: "completed",
              usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 },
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

    const savedAssets: SavedAsset[] = [];
    const instance = await activate().providers[OPENAI_PROVIDER_ID].createInstance(
      createTestContext(
        { baseUrl, webSearchEnabled: true },
        { apiKey: "sk-live" },
        { savedAssets },
      ),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    const gpt54 = models.find((m) => m.name === "gpt-5.4");
    const gptImage = models.find((m) => m.name === "gpt-image-1");
    assert.equal(gpt54?.applyPatch, true);
    assert.deepEqual(gptImage?.capabilities, ["imageGeneration"]);

    const imgResult = await instance.imageGeneration!.generate({
      model: "gpt-image-1",
      prompt: "logo",
      signal: new AbortController().signal,
    });
    assert.equal(imgResult.images.length, 1);
    assert.equal(imgResult.images[0]?.revisedPrompt, "A crisp geometric logo");
    assert.equal(savedAssets.length, 1);
    assert.equal(savedAssets[0]?.mimeType, "image/png");

    const streamEvents: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "gpt-5.4", profile: undefined },
      knobs: { effort: "high" },
      system: ["You are concise."],
      messages: [{ role: "user", content: [{ type: "text", text: "Search for Spirit" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      streamEvents.push(event);
    }

    assert.equal(responseBodies[0]?.store, false);
    const toolsSent = responseBodies[0]?.tools as Array<{ type?: string }> | undefined;
    assert.ok(toolsSent?.some((t) => t.type === "web_search"));
    assert.ok(
      streamEvents.some(
        (e) => e.type === "provider-tool" && e.name === "web_search" && e.phase === "done",
      ),
    );
    const text = streamEvents
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "Found it.");
  });

  it("omits web_search tool when webSearchEnabled is false", async () => {
    const requestBodies: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      requestBodies.push((await readJson(req)) as Record<string, unknown>);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `event: response.completed\ndata: ${JSON.stringify({
          type: "response.completed",
          response: {
            id: "resp_2",
            status: "completed",
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        })}\n\n`,
      );
      res.end();
    });

    const instance = await activate().providers[OPENAI_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl, webSearchEnabled: false }),
    );
    for await (const _event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "gpt-5.4", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      // consume stream
    }
    assert.equal(requestBodies[0]?.tools, undefined);

    const parsed = parseOpenAiCatalogPayload({ data: [{ id: "gpt-5.4" }] });
    assert.equal(parsed[0]?.applyPatch, true);
  });

  it("forwards knobs.mode (standard/pro) to Responses reasoning.mode on GPT-6 models", async () => {
    const requestBodies: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      requestBodies.push((await readJson(req)) as Record<string, unknown>);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `event: response.completed\ndata: ${JSON.stringify({
          type: "response.completed",
          response: {
            id: "resp_mode",
            status: "completed",
            usage: { input_tokens: 2, output_tokens: 1 },
          },
        })}\n\n`,
      );
      res.end();
    });

    const instance = await activate().providers[OPENAI_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl, webSearchEnabled: false }),
    );
    for (const mode of ["pro", "standard"] as const) {
      for await (const _event of instance.chat!.streamTurn({
        purpose: "agent",
        model: { name: "gpt-6", profile: undefined },
        knobs: { effort: "high", mode },
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "Solve" }] }],
        tools: [],
        signal: new AbortController().signal,
      })) {
        // drain
      }
    }
    assert.deepEqual(requestBodies[0]?.reasoning, {
      effort: "high",
      mode: "pro",
      summary: "auto",
    });
    assert.deepEqual(requestBodies[1]?.reasoning, {
      effort: "high",
      mode: "standard",
      summary: "auto",
    });
  });
});
