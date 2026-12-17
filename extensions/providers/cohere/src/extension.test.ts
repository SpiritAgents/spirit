import assert from "node:assert/strict";
import { describe, it } from "vitest";

import { ProviderContractError, type ProviderStreamEvent } from "@spiritagent/provider";

import { providerFixture } from "../../../../packages/provider/test/fixture.js";
import { activate, COHERE_PROVIDER_ID } from "./extension.js";

describe("cohere provider extension", () => {
  const { startServer, createTestContext } = providerFixture("cohere", "/v2", "co-test-key");

  it("paginates v1 chat models and streams Cohere v2 chat responses", async () => {
    const { baseUrl } = await startServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (url.pathname === "/v1/models" && req.method === "GET") {
        assert.equal(url.searchParams.get("endpoint"), "chat");
        assert.equal(url.searchParams.get("page_size"), "1000");
        const pageToken = url.searchParams.get("page_token");
        res.writeHead(200, { "content-type": "application/json" });
        if (!pageToken) {
          res.end(
            JSON.stringify({
              models: [
                {
                  name: "command-a-03-2025",
                  endpoints: ["chat"],
                  context_length: 256000,
                  features: ["vision"],
                },
                {
                  name: "embed-v4",
                  endpoints: ["embed"],
                },
              ],
              next_page_token: "page-2",
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            models: [
              { name: "command-r-plus", endpoints: ["chat"], context_length: 128000 },
              { name: "command-legacy", endpoints: ["chat"], is_deprecated: true },
            ],
          }),
        );
        return;
      }

      if (url.pathname === "/v2/chat" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
        const events = [
          {
            type: "message-start",
            id: "msg_co_1",
            delta: { message: { role: "assistant", content: [], tool_plan: "", tool_calls: [] } },
          },
          {
            type: "content-start",
            index: 0,
            delta: { message: { content: { type: "text", text: "" } } },
          },
          {
            type: "content-delta",
            index: 0,
            delta: { message: { content: { text: "Cohere ready." } } },
          },
          { type: "content-end", index: 0 },
          {
            type: "message-end",
            delta: {
              finish_reason: "COMPLETE",
              usage: { tokens: { input_tokens: 9, output_tokens: 3 } },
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

    const instance = await activate().providers[COHERE_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl }, { apiKey: "co-live" }),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.deepEqual(
      models.map((m) => m.name),
      ["command-a-03-2025", "command-r-plus"],
    );
    assert.equal(models[0]?.contextLength, 256000);

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "command-a-03-2025", profile: undefined },
      knobs: {},
      system: ["Be brief."],
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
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
    assert.equal(text, "Cohere ready.");
  });

  it("rejects repeated pagination tokens", async () => {
    const { baseUrl } = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          models: [{ name: "command-a", endpoints: ["chat"] }],
          next_page_token: "loop-token",
        }),
      );
    });

    const instance = await activate().providers[COHERE_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl }),
    );
    await assert.rejects(
      () => instance.catalog!.list(new AbortController().signal),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "server",
    );
  });
});
