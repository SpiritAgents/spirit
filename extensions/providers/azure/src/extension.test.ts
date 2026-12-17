import assert from "node:assert/strict";
import { json as readJson } from "node:stream/consumers";
import { describe, it } from "vitest";

import { ProviderContractError, type ProviderStreamEvent } from "@spiritagent/provider";

import { providerFixture } from "../../../../packages/provider/test/fixture.js";
import { azureApiBaseFromResourceName, isValidAzureResourceName } from "./azure-resource.js";
import { activate, AZURE_PROVIDER_ID } from "./extension.js";

describe("azure provider extension", () => {
  const { startServer, createTestContext } = providerFixture(
    "azure",
    "/openai/v1",
    "azure-key-test",
  );

  it("streams Azure OpenAI Responses, sends api-key header, and describes models from knowledge", async () => {
    const capturedHeaders: Array<Record<string, unknown>> = [];
    const responseBodies: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startServer(async (req, res) => {
      capturedHeaders.push(req.headers);

      if (req.url?.startsWith("/openai/v1/models") && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [] }));
        return;
      }

      if (req.url?.startsWith("/openai/v1/responses") && req.method === "POST") {
        responseBodies.push((await readJson(req)) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events = [
          {
            type: "response.created",
            response: { id: "resp_az_1", created_at: 1700000000, model: "gpt-5.4" },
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
            delta: "Hello from Azure.",
          },
          {
            type: "response.completed",
            response: {
              id: "resp_az_1",
              status: "completed",
              usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 },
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

    const instance = await activate().providers[AZURE_PROVIDER_ID].createInstance(
      createTestContext({ resourceName: "my-azure-res", baseUrl }, { apiKey: "az-live-key" }),
    );

    assert.equal(instance.catalog, undefined);
    const described = instance.describeModel?.("gpt-5.4");
    assert.equal(described?.applyPatch, true);

    await instance.testConnection!(new AbortController().signal);

    const streamEvents: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "gpt-5.4", profile: undefined },
      knobs: { effort: "medium" },
      system: ["Be helpful."],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      streamEvents.push(event);
    }

    const text = streamEvents
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "Hello from Azure.");
    assert.equal(responseBodies[0]?.store, false);
    assert.ok(capturedHeaders.some((h) => h["api-key"] === "az-live-key"));
  });

  it("validates resourceName and derives Azure endpoints", () => {
    assert.equal(isValidAzureResourceName("my-resource-01"), true);
    assert.equal(isValidAzureResourceName("-bad"), false);
    assert.equal(isValidAzureResourceName("a"), false);
    assert.equal(
      azureApiBaseFromResourceName("acme-ai"),
      "https://acme-ai.openai.azure.com/openai/v1",
    );

    assert.throws(
      () =>
        activate().providers[AZURE_PROVIDER_ID].createInstance(
          createTestContext({ resourceName: "-invalid-" }),
        ),
      (err: unknown) => err instanceof ProviderContractError && err.kind === "invalid-request",
    );
  });
});
