import assert from "node:assert/strict";
import { describe, it, onTestFinished, vi } from "vitest";

import type {
  ConcreteEffortToken,
  ProviderStreamEvent,
  ProviderTurnRequest,
} from "@spiritagent/provider";

import { providerFixture } from "../../../../packages/provider/test/fixture.js";
import { activate, CUSTOM_PROVIDER_ID, parseCustomHeadersJson } from "./extension.js";

describe("custom provider extension", () => {
  const { startServer, createTestContext } = providerFixture("custom-test", "/v1");

  it("streams chat over chat-completions with custom headers and provides model-knowledge hints", async () => {
    const seenHeaders: Record<string, string | string[] | undefined>[] = [];
    const { baseUrl } = await startServer((req, res) => {
      seenHeaders.push(req.headers);
      if (req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (req.url === "/v1/chat/completions") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Hello custom!" } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
          })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const ext = activate();
    const impl = ext.providers[CUSTOM_PROVIDER_ID];
    const instance = await impl.createInstance(
      createTestContext(
        {
          protocol: "chat-completions",
          baseUrl,
          headersJson: JSON.stringify({ "X-Custom-Tenant": "team-a" }),
        },
        { apiKey: "sk-custom-123" },
      ),
    );

    await instance.testConnection?.(new AbortController().signal);
    assert.equal(seenHeaders[0]?.["x-custom-tenant"], "team-a");
    assert.equal(seenHeaders[0]?.authorization, "Bearer sk-custom-123");

    const described = instance.describeModel?.("gpt-5.4");
    assert.ok(described);
    assert.equal(described.applyPatch, true);

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "local-model", profile: undefined },
      knobs: {},
      system: ["Be brief."],
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    const deltas = events
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(deltas, "Hello custom!");
    const finish = events.find((e) => e.type === "finish");
    assert.ok(finish && finish.type === "finish");
    assert.equal(finish.result.usage.inputTokens, 10);
  });

  it.each([
    {},
    { authorization: "Bearer custom-token", "X-Api-Key": "custom-key" },
    { "X-Api-Key": "" },
  ])(
    "uses only configured authentication headers for protocol overrides with %o",
    async (headers) => {
      vi.stubEnv("OPENAI_API_KEY", "ambient-responses-key");
      vi.stubEnv("ANTHROPIC_API_KEY", "ambient-messages-key");
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });
      const sent: Headers[] = [];
      const instance = await activate().providers[CUSTOM_PROVIDER_ID].createInstance(
        createTestContext(
          { baseUrl: "http://127.0.0.1/v1", headersJson: JSON.stringify(headers) },
          {},
          {
            fetch: async (_url, init) => {
              sent.push(new Headers(init?.headers));
              return Response.json({ error: { message: "Request captured" } }, { status: 400 });
            },
          },
        ),
      );
      for (const protocol of ["responses", "messages"]) {
        for await (const event of instance.chat!.streamTurn({
          purpose: "agent",
          model: { name: "local-chat", protocol, profile: undefined },
          knobs: {},
          system: [],
          tools: [],
          messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
          signal: new AbortController().signal,
        })) {
          if (event.type === "error") break;
        }
        assert.equal(sent.length, 1);
        const actual = sent.pop()!;
        assert.equal(actual.get("authorization"), headers.authorization ?? null);
        assert.equal(actual.get("x-api-key"), headers["X-Api-Key"] ?? null);
      }
    },
  );

  it("routes each model and its selected effort through the matching preset on one instance", async () => {
    const sent: { path: string; body: Record<string, unknown> }[] = [];
    const instance = await activate().providers[CUSTOM_PROVIDER_ID].createInstance(
      createTestContext(
        { protocol: "responses", baseUrl: "http://127.0.0.1/v1" },
        { apiKey: "test-key" },
        {
          fetch: async (url, init) => {
            sent.push({
              path: new URL(String(url)).pathname,
              body: JSON.parse(String(init?.body)),
            });
            return Response.json({ error: { message: "Request captured" } }, { status: 400 });
          },
        },
      ),
    );
    async function capture(
      protocol?: string,
      effort?: ConcreteEffortToken,
      options: { structured?: boolean; thinking?: boolean; name?: string } = {},
    ) {
      const request: ProviderTurnRequest = {
        purpose: "agent",
        model: { name: options.name ?? "local-chat", protocol, profile: undefined },
        knobs: {
          ...(effort ? { effort } : {}),
          ...(options.thinking !== undefined ? { thinking: options.thinking } : {}),
        },
        system: [],
        tools: [],
        messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
        signal: new AbortController().signal,
      };
      if (options.structured) {
        await assert.rejects(
          instance.jsonSchema!.generate({
            ...request,
            schemaName: "example",
            schema: { type: "object", properties: {} },
          }),
        );
      } else {
        for await (const event of instance.chat!.streamTurn(request)) {
          if (event.type === "error") break;
        }
      }
      assert.equal(sent.length, 1);
      const { path, body } = sent.pop()!;
      return {
        path,
        chat: body.reasoning_effort,
        responses: (body.reasoning as { effort?: string })?.effort,
        messages: (body.output_config as { effort?: string })?.effort,
        thinking: (body.thinking as { type?: string })?.type,
      };
    }
    const empty = {
      chat: undefined,
      responses: undefined,
      messages: undefined,
      thinking: undefined,
    };
    assert.deepEqual(await capture(), { ...empty, path: "/v1/responses" });
    assert.deepEqual(await capture("chat-completions"), { ...empty, path: "/v1/chat/completions" });
    assert.deepEqual(await capture("messages"), { ...empty, path: "/v1/messages" });
    assert.deepEqual(await capture("chat-completions", "none"), {
      ...empty,
      path: "/v1/chat/completions",
      chat: "none",
    });
    assert.deepEqual(await capture("responses", "xhigh"), {
      ...empty,
      path: "/v1/responses",
      responses: "xhigh",
    });
    for (const structured of [false, true]) {
      for (const effort of ["none", "minimal", undefined] as const) {
        assert.deepEqual(await capture("responses", effort, { structured, name: "gpt-6-local" }), {
          ...empty,
          path: "/v1/responses",
          responses: effort,
        });
      }
    }
    assert.deepEqual(await capture("messages", "high"), {
      ...empty,
      path: "/v1/messages",
      messages: "high",
    });
    assert.deepEqual(await capture("messages", "low", { thinking: true }), {
      ...empty,
      path: "/v1/messages",
      messages: "low",
      thinking: "enabled",
    });
    assert.deepEqual(await capture("messages", undefined, { thinking: false }), {
      ...empty,
      path: "/v1/messages",
      thinking: "disabled",
    });
    assert.deepEqual(await capture("chat-completions", "medium", { structured: true }), {
      ...empty,
      path: "/v1/chat/completions",
      chat: "medium",
    });
  });

  it("suggests every distinct model ID in order, retaining only standard listing fields", async () => {
    const requests: string[] = [];
    const { baseUrl } = await startServer((req, res) => {
      requests.push(`${req.method} ${req.url}`);
      res.end(
        JSON.stringify({
          object: "list",
          data: [
            {
              id: " local-chat ",
              object: "model",
              created: 123,
              owned_by: "team",
              display_name: "Not trusted",
              capabilities: ["video"],
              context_length: 256,
            },
            { id: "local-chat" },
            { name: "missing-id" },
            null,
            { id: " " },
            { id: "unrelated", object: "file" },
            { id: "local-embedding", owned_by: 7, created: "yesterday" },
          ],
        }),
      );
    });
    const instance = await activate().providers[CUSTOM_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "responses", baseUrl }),
    );
    assert.deepEqual(await instance.testConnection!(new AbortController().signal), {
      suggestedModels: [
        {
          name: "local-chat",
          metadata: { object: "model", createdAtUnixSeconds: 123, ownedBy: "team" },
        },
        { name: "local-embedding" },
      ],
    });
    assert.deepEqual(requests, ["GET /v1/models"]);
  });

  it.each([
    ["HTTP failure", () => new Response('{"data":[{"id":"ignored"}]}', { status: 500 })],
    ["invalid JSON", () => new Response("not JSON")],
    ["other listing format", () => Response.json({ models: [{ id: "ignored" }] })],
    ["empty listing", () => Response.json({ data: [] })],
    [
      "network failure",
      () => {
        throw new TypeError("offline");
      },
    ],
    [
      "timeout",
      () => {
        throw new DOMException("timeout", "TimeoutError");
      },
    ],
  ] as const)("leaves manual entry available on %s", async (_name, respond) => {
    const instance = await activate().providers[CUSTOM_PROVIDER_ID].createInstance(
      createTestContext({ baseUrl: "http://127.0.0.1/v1" }, {}, { fetch: async () => respond() }),
    );
    assert.equal(await instance.testConnection!(new AbortController().signal), undefined);
  });

  it("propagates caller cancellation during discovery", async () => {
    const controller = new AbortController();
    const instance = await activate().providers[CUSTOM_PROVIDER_ID].createInstance(
      createTestContext(
        { baseUrl: "http://127.0.0.1/v1" },
        {},
        {
          fetch: async (_url, init) => {
            controller.abort(new Error("cancelled"));
            init?.signal?.throwIfAborted();
            return Response.json({ data: [] });
          },
        },
      ),
    );
    await assert.rejects(instance.testConnection!(controller.signal), /cancelled/);
  });

  it("supports messages protocol header checks and rejects invalid headersJson", async () => {
    const seenHeaders: Record<string, string | string[] | undefined>[] = [];
    const { baseUrl } = await startServer((req, res) => {
      seenHeaders.push(req.headers);
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "bad key" } }));
    });

    const instance = await activate().providers[CUSTOM_PROVIDER_ID].createInstance(
      createTestContext({ protocol: "messages", baseUrl }, { apiKey: "ant-bad" }),
    );
    assert.equal(await instance.testConnection!(new AbortController().signal), undefined);
    assert.equal(seenHeaders[0]?.["x-api-key"], "ant-bad");
    assert.equal(seenHeaders[0]?.["anthropic-version"], "2023-06-01");

    assert.throws(() => parseCustomHeadersJson("{not-json}"), /valid JSON/);
    assert.throws(() => parseCustomHeadersJson('["array"]'), /must be an object/);
  });
});
