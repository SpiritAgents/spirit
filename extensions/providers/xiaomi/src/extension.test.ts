import assert from "node:assert/strict";
import { json as readJson } from "node:stream/consumers";
import { describe, it } from "vitest";

import type { ProviderStreamEvent } from "@spiritagent/provider";

import { providerFixture } from "../../../../packages/provider/test/fixture.js";
import { activate, parseXiaomiCatalogPayload, XIAOMI_PROVIDER_ID } from "./extension.js";

describe("xiaomi provider extension", () => {
  const { startServer, createTestContext } = providerFixture("xiaomi", "/v1", "mimo-test-key");

  it("streams Chat Completions, lists Xiaomi models with multimodal allowlist, and tests connection", async () => {
    const { baseUrl } = await startServer(async (req, res) => {
      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ id: "mimo-v2-omni" }, { id: "mimo-v2-flash" }],
          }),
        );
        return;
      }

      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const chunk1 = {
          id: "chatcmpl-xm-1",
          object: "chat.completion.chunk",
          created: 1700000000,
          model: "mimo-v2-omni",
          choices: [
            { index: 0, delta: { role: "assistant", content: "MiMo reply." }, finish_reason: null },
          ],
        };
        const chunk2 = {
          id: "chatcmpl-xm-1",
          object: "chat.completion.chunk",
          created: 1700000000,
          model: "mimo-v2-omni",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 },
        };
        res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
        res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[XIAOMI_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl }),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    const omni = models.find((m) => m.name === "mimo-v2-omni");
    const flash = models.find((m) => m.name === "mimo-v2-flash");
    assert.ok(omni?.capabilities.includes("image"));
    assert.ok(omni?.capabilities.includes("video"));
    assert.ok(flash?.capabilities.includes("languageModel"));
    assert.equal(flash?.capabilities.includes("image"), false);

    await instance.testConnection!(new AbortController().signal);

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "mimo-v2-omni", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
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
    assert.equal(text, "MiMo reply.");

    const parsed = parseXiaomiCatalogPayload({ data: [{ id: "mimo-v2.5" }] });
    assert.ok(parsed[0]?.capabilities.includes("image"));
    assert.ok(parsed[0]?.capabilities.includes("video"));
  });

  it("injects thinking enabled/disabled and disables on code-completion for switchable MiMo models", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        capturedBodies.push((await readJson(req)) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-xm-2",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "mimo-v2.5",
            choices: [
              { index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" },
            ],
            usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[XIAOMI_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl }),
    );
    const runTurn = async (
      modelName: string,
      purpose: "agent" | "code-completion",
      thinking?: boolean,
    ) => {
      for await (const event of instance.chat!.streamTurn({
        purpose,
        model: { name: modelName, profile: undefined },
        knobs: thinking === undefined ? {} : { thinking },
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
        tools: [],
        signal: new AbortController().signal,
      })) {
        assert.notEqual(event.type, "error");
      }
    };

    await runTurn("mimo-v2.5", "agent", true);
    await runTurn("mimo-v2.5", "agent", false);
    await runTurn("mimo-v2.5", "code-completion");
    await runTurn("mimo-v2-flash", "code-completion");

    assert.deepEqual(capturedBodies[0]?.thinking, { type: "enabled" });
    assert.deepEqual(capturedBodies[1]?.thinking, { type: "disabled" });
    assert.deepEqual(capturedBodies[2]?.thinking, { type: "disabled" });
    assert.equal(capturedBodies[3]?.thinking, undefined);
  });
});
