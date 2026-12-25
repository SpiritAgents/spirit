import assert from "node:assert/strict";
import { json as readJson, text as readBody } from "node:stream/consumers";
import { describe, it } from "vitest";

import type { ProviderStreamEvent } from "@spiritagent/provider";

import { providerFixture, type SavedAsset } from "../../../../packages/provider/test/fixture.js";
import { activate, OPENAI_PROVIDER_ID, parseOpenAiCatalogPayload } from "./extension.js";

describe("openai provider extension", () => {
  const { startServer, createTestContext } = providerFixture("openai", "/v1", "sk-openai-test");

  it("distinguishes chat and image endpoints in mixed catalogs", () => {
    const models = parseOpenAiCatalogPayload({
      data: [
        "text-embedding-test",
        "whisper-1",
        "gpt-test-transcribe",
        "gpt-test-tts",
        "gpt-4o-audio-preview-2024-12-17",
        "gpt-live-1",
        "gpt-audio-mini",
        "gpt-3.5-turbo-instruct-0914",
        "davinci-002",
        "omni-moderation-test",
        "chatgpt-image-latest",
        "gpt-image-test",
        "chat-model",
      ].map((id) => ({ id })),
    });
    assert.deepEqual(
      models.map(({ name, capabilities }) => [name, capabilities]),
      [
        ["chatgpt-image-latest", ["image", "imageGeneration"]],
        ["gpt-image-test", ["image", "imageGeneration"]],
        ["chat-model", ["languageModel"]],
      ],
    );
  });

  it("never forwards a generation prompt or edit attachment to a redirect target", async () => {
    let forwards = 0;
    const destination = await startServer((_req, res) => {
      forwards++;
      res.writeHead(200);
      res.end(JSON.stringify({ data: [{ b64_json: "AQI=" }] }));
    });
    const requests: string[] = [];
    const { baseUrl } = await startServer(async (req, res) => {
      requests.push(req.url!);
      await readBody(req);
      res.writeHead(req.url?.endsWith("/edits") ? 308 : 307, { location: destination.baseUrl });
      res.end();
    });
    const instance = await activate().providers[OPENAI_PROVIDER_ID].createInstance(
      createTestContext(
        { baseUrl },
        { apiKey: "test" },
        {
          assets: { source: { bytes: Uint8Array.of(1), mimeType: "image/png" } },
          savedAssets: [],
        },
      ),
    );
    for (const references of [[], [{ id: "source" }]]) {
      await assert.rejects(
        instance.modelCapabilities!.imageGeneration!.invoke({
          model: "image-test",
          prompt: "Draw",
          signal: new AbortController().signal,
          references,
          options: {},
        }),
      );
    }
    assert.deepEqual(requests, ["/v1/images/generations", "/v1/images/edits"]);
    assert.equal(forwards, 0);
  });

  it("sends ordered references and options as multipart edits", async () => {
    const savedAssets: SavedAsset[] = [];
    const requests: Request[] = [];
    const instance = await activate().providers[OPENAI_PROVIDER_ID].createInstance(
      createTestContext(
        { baseUrl: "https://image.invalid/v1" },
        { apiKey: "test" },
        {
          assets: {
            one: { bytes: Uint8Array.of(1), mimeType: "image/png" },
            two: { bytes: Uint8Array.of(2), mimeType: "image/jpeg" },
          },
          savedAssets,
          fetch: async (url, init) => {
            requests.push(new Request(url, init));
            return Response.json({ data: [{ b64_json: "AQI=" }] });
          },
        },
      ),
    );
    for (const refs of [["one"], ["one", "two"]]) {
      const result = await instance.modelCapabilities!.imageGeneration!.invoke({
        model: "image-test",
        prompt: "Combine",
        signal: new AbortController().signal,
        options: { size: "1536x1024", count: 1, output_format: "jpeg" },
        references: refs.map((id) => ({ id })),
      });
      assert.equal(result[0]?.asset.mimeType, "image/jpeg");
      const req = requests.at(-1)!;
      assert.equal(new URL(req.url).pathname, "/v1/images/edits");
      assert.equal(req.headers.get("authorization"), "Bearer test");
      const form = await req.formData();
      assert.equal(form.get("n"), "1");
      assert.equal(form.get("size"), "1536x1024");
      assert.equal(form.get("output_format"), "jpeg");
      const files = form.getAll(refs.length > 1 ? "image[]" : "image") as File[];
      assert.deepEqual(
        await Promise.all(files.map(async (file) => Array.from(await file.bytes()))),
        refs.map((_, i) => [i + 1]),
      );
    }
  });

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
    assert.deepEqual(gptImage?.capabilities, ["image", "imageGeneration"]);

    const imgResult = await instance.modelCapabilities!.imageGeneration!.invoke({
      model: "gpt-image-1",
      prompt: "logo",
      signal: new AbortController().signal,
      options: {},
      references: [],
    });
    assert.equal(imgResult.length, 1);
    assert.equal(imgResult[0]?.revisedPrompt, "A crisp geometric logo");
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
