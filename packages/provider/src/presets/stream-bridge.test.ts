import type { LanguageModel } from "ai";
import { describe, expect, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "../contract.js";
import {
  buildAiSdkTools,
  normalizeAiSdkUsage,
  normalizeFinishReason,
  providerMessagesToAiSdkMessages,
  streamAiSdkJsonSchema,
  streamAiSdkTurn,
  toJsonObject,
  toJsonValue,
} from "./stream-bridge.js";

function createTestContext(): ProviderInstanceContext {
  return {
    instanceId: "inst-bridge",
    config: {},
    credentials: {
      async get() {
        return "key";
      },
      async update() {
        return undefined;
      },
    },
    fetch: globalThis.fetch,
    assets: {
      async read() {
        throw new Error("no assets");
      },
      async save() {
        throw new Error("no assets");
      },
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    signal: new AbortController().signal,
  };
}

function createMockModel(
  onStreamCall: (callOptions: Record<string, unknown>) => void,
  chunks: Array<Record<string, unknown>>,
): LanguageModel {
  return {
    specificationVersion: "v3",
    provider: "mock.bridge",
    modelId: "mock-1",
    supportedUrls: {},
    async doGenerate() {
      throw new Error("unused");
    },
    async doStream(callOptions: Record<string, unknown>) {
      onStreamCall(callOptions);
      return {
        stream: new ReadableStream({
          start(controller) {
            for (const chunk of chunks) {
              controller.enqueue(chunk);
            }
            controller.close();
          },
        }),
      };
    },
  } as unknown as LanguageModel;
}

describe("@spiritagent/provider/presets/stream-bridge", () => {
  it("exports JSON coercion, finish reason, usage, and tool conversion helpers", () => {
    expect(toJsonValue({ a: 1, b: undefined, c: [true, null] })).toEqual({ a: 1, c: [true, null] });
    expect(toJsonObject("not-an-object")).toEqual({});
    expect(normalizeFinishReason("tool-calls")).toBe("tool-calls");
    expect(normalizeFinishReason("unexpected")).toBe("other");
    expect(
      normalizeAiSdkUsage({
        promptTokens: 10,
        completionTokens: 4,
        cachedInputTokens: 3,
        reasoningTokens: 2,
      }),
    ).toEqual({
      inputTokens: 10,
      outputTokens: 4,
      cacheReadTokens: 3,
      reasoningTokens: 2,
    });

    const tools = buildAiSdkTools(
      [{ name: "read_item", description: "Read", inputSchema: { type: "object", properties: {} } }],
      undefined,
    );
    expect(tools).toHaveProperty("read_item");
  });

  it("supports mapMidConversationSystemMessage and resolveToolCallProviderOptions hooks", async () => {
    const ctx = createTestContext();
    const converted = await providerMessagesToAiSdkMessages({
      system: ["leading sys"],
      messages: [
        { role: "system", content: "second leading sys" },
        { role: "user", content: [{ type: "text", text: "hello" }] },
        { role: "system", content: "mid-conversation note" },
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "tc-1",
              toolName: "lookup",
              arguments: { q: "x" },
            },
          ],
        },
      ],
      assets: ctx.assets,
      mapMidConversationSystemMessage: (content) => ({
        role: "user",
        content: [{ type: "text", text: `[PROJECTED] ${content}` }],
      }),
      resolveToolCallProviderOptions: (_msg, toolCallId) =>
        toolCallId === "tc-1" ? { customNs: { sig: "sig-tc-1" } } : undefined,
    });

    expect(converted[0]).toEqual({ role: "system", content: "leading sys" });
    expect(converted[1]).toEqual({ role: "system", content: "second leading sys" });
    expect(converted[3]).toEqual({
      role: "user",
      content: [{ type: "text", text: "[PROJECTED] mid-conversation note" }],
    });
    expect(converted[4]).toEqual({
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "tc-1",
          toolName: "lookup",
          input: { q: "x" },
          providerOptions: { customNs: { sig: "sig-tc-1" } },
        },
      ],
    });
  });

  it("passes per-tool-call providerMetadata to extractProviderState and streams structured JSON", async () => {
    const ctx = createTestContext();
    const model = createMockModel(() => {}, [
      { type: "tool-input-start", id: "call-1", toolName: "lookup" },
      { type: "tool-input-delta", id: "call-1", delta: '{"q":"a"}' },
      { type: "tool-input-end", id: "call-1" },
      {
        type: "tool-call",
        toolCallId: "call-1",
        toolName: "lookup",
        input: '{"q":"a"}',
        providerMetadata: { custom: { thoughtSignature: "sig-123" } },
      },
      {
        type: "finish",
        finishReason: { unified: "tool-calls", raw: "tool-calls" },
        usage: {
          inputTokens: { total: 8, noCache: 8, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 3, text: 3, reasoning: 0 },
        },
      },
    ]);

    const events: ProviderStreamEvent[] = [];
    for await (const ev of streamAiSdkTurn({
      ctx,
      model,
      request: {
        purpose: "agent",
        model: { name: "mock-1", profile: undefined },
        knobs: {},
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "go" }] }],
        tools: [
          {
            name: "lookup",
            description: "Lookup",
            inputSchema: { type: "object", properties: { q: { type: "string" } } },
          },
        ],
        signal: new AbortController().signal,
      },
      extractProviderState: ({ toolCallMetadata }) => {
        const meta = toolCallMetadata.get("call-1") as
          | { custom?: { thoughtSignature?: string } }
          | undefined;
        return meta?.custom?.thoughtSignature ? { sig: meta.custom.thoughtSignature } : undefined;
      },
    })) {
      events.push(ev);
    }

    const finish = events.find(
      (ev): ev is Extract<ProviderStreamEvent, { type: "finish" }> => ev.type === "finish",
    );
    expect(finish?.result.providerState?.data).toEqual({ sig: "sig-123" });
    expect(finish?.result.finishReason).toBe("tool-calls");

    // streamAiSdkJsonSchema omits maxOutputTokens when omitMaxOutputTokens: true
    let capturedJsonCall: Record<string, unknown> | undefined;
    const jsonModel = createMockModel(
      (opts) => {
        capturedJsonCall = opts;
      },
      [
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: JSON.stringify({ ok: true }) },
        { type: "text-end", id: "t1" },
        {
          type: "finish",
          finishReason: { unified: "stop", raw: "stop" },
          usage: {
            inputTokens: { total: 6, noCache: 6, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 2, text: 2, reasoning: 0 },
          },
        },
      ],
    );

    const jsonResult = await streamAiSdkJsonSchema({
      ctx,
      model: jsonModel,
      omitMaxOutputTokens: true,
      request: {
        purpose: "utility",
        model: { name: "mock-1", profile: undefined },
        messages: [{ role: "user", content: [{ type: "text", text: "emit" }] }],
        schemaName: "res",
        schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
        maxOutputTokens: 256,
        signal: new AbortController().signal,
      },
    });
    expect(jsonResult.value).toEqual({ ok: true });
    expect(capturedJsonCall?.maxOutputTokens).toBeUndefined();
  });

  it("omits mediaType for URL image parts without mimeType while keeping octet-stream fallback for URL video parts", async () => {
    const ctx = createTestContext();
    const converted = await providerMessagesToAiSdkMessages({
      messages: [
        {
          role: "user",
          content: [
            { type: "image", url: "https://example.com/photo.png" },
            { type: "video", url: "https://example.com/clip.mp4" },
          ],
        },
      ],
      assets: ctx.assets,
    });

    const userContent = (converted[0] as { content: Array<Record<string, unknown>> }).content;
    expect(userContent[0]).toEqual({
      type: "image",
      image: new URL("https://example.com/photo.png"),
    });
    expect("mediaType" in (userContent[0] ?? {})).toBe(false);
    expect(userContent[1]).toEqual({
      type: "file",
      data: new URL("https://example.com/clip.mp4"),
      mediaType: "application/octet-stream",
    });
  });

  it("does not emit provider-tool events for unavailable non-host tool calls and preserves real provider tool errors", async () => {
    const ctx = createTestContext();
    const requestBase = {
      purpose: "agent" as const,
      model: { name: "mock-1", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "search" }] }],
      tools: [
        {
          name: "execute",
          description: "Execute code",
          inputSchema: { type: "object", properties: { code: { type: "string" } } },
        },
      ],
      signal: new AbortController().signal,
    };

    // 1. Model calls an unavailable top-level tool (e.g. `grep` in code mode):
    // AI SDK emits an invalid tool-call followed by a non-providerExecuted tool-error.
    // The bridge must forward the call to `toolCalls` for host schema-error handling
    // without fabricating a `provider-tool` event or assistant content part.
    const unknownToolModel = createMockModel(() => {}, [
      { type: "tool-input-start", id: "call-grep", toolName: "grep" },
      { type: "tool-input-delta", id: "call-grep", delta: '{"pattern":"foo"}' },
      { type: "tool-input-end", id: "call-grep" },
      {
        type: "tool-call",
        toolCallId: "call-grep",
        toolName: "grep",
        input: '{"pattern":"foo"}',
      },
      {
        type: "finish",
        finishReason: { unified: "tool-calls", raw: "tool_use" },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 5, text: 5, reasoning: 0 },
        },
      },
    ]);

    const unknownEvents: ProviderStreamEvent[] = [];
    for await (const ev of streamAiSdkTurn({
      ctx,
      model: unknownToolModel,
      request: requestBase,
      providerBuiltinToolLabel: () => "Builtin Search",
    })) {
      unknownEvents.push(ev);
    }

    expect(unknownEvents.filter((ev) => ev.type === "provider-tool")).toEqual([]);
    const unknownFinish = unknownEvents.find(
      (ev): ev is Extract<ProviderStreamEvent, { type: "finish" }> => ev.type === "finish",
    );
    expect(
      unknownFinish?.result.assistant.content.some((part) => part.type === "provider-tool"),
    ).toBe(false);
    expect(unknownFinish?.result.assistant.toolCalls).toEqual([
      {
        id: "call-grep",
        name: "grep",
        arguments: { pattern: "foo" },
        rawArguments: '{"pattern":"foo"}',
      },
    ]);

    // 2. Model emits non-provider-executed calls to an active `extraTools` search tool with
    // (a) invalid schema arguments and (b) valid schema arguments: neither may fabricate a
    // `provider-tool` start/error event or be dropped from `assistant.toolCalls`.
    const activeSearchExtraTools = buildAiSdkTools([
      {
        name: "web_search",
        description: "Provider search",
        inputSchema: {
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"],
        },
      },
    ])!;

    const activeSearchClientCallsModel = createMockModel(() => {}, [
      { type: "tool-input-start", id: "call-ws-bad", toolName: "web_search" },
      { type: "tool-input-delta", id: "call-ws-bad", delta: '{"q":"docs"}' },
      { type: "tool-input-end", id: "call-ws-bad" },
      {
        type: "tool-call",
        toolCallId: "call-ws-bad",
        toolName: "web_search",
        input: '{"q":"docs"}',
      },
      { type: "tool-input-start", id: "call-ws-ok", toolName: "web_search" },
      { type: "tool-input-delta", id: "call-ws-ok", delta: '{"query":"docs"}' },
      { type: "tool-input-end", id: "call-ws-ok" },
      {
        type: "tool-call",
        toolCallId: "call-ws-ok",
        toolName: "web_search",
        input: '{"query":"docs"}',
      },
      {
        type: "finish",
        finishReason: { unified: "tool-calls", raw: "tool_use" },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 5, text: 5, reasoning: 0 },
        },
      },
    ]);

    const activeSearchClientEvents: ProviderStreamEvent[] = [];
    for await (const ev of streamAiSdkTurn({
      ctx,
      model: activeSearchClientCallsModel,
      request: requestBase,
      extraTools: activeSearchExtraTools,
      providerBuiltinToolLabel: (name) => (name === "web_search" ? "Builtin Search" : name),
    })) {
      activeSearchClientEvents.push(ev);
    }

    expect(activeSearchClientEvents.filter((ev) => ev.type === "provider-tool")).toEqual([]);
    const activeSearchClientFinish = activeSearchClientEvents.find(
      (ev): ev is Extract<ProviderStreamEvent, { type: "finish" }> => ev.type === "finish",
    );
    expect(activeSearchClientFinish?.result.assistant.toolCalls).toEqual([
      {
        id: "call-ws-bad",
        name: "web_search",
        arguments: { q: "docs" },
        rawArguments: '{"q":"docs"}',
      },
      {
        id: "call-ws-ok",
        name: "web_search",
        arguments: { query: "docs" },
        rawArguments: '{"query":"docs"}',
      },
    ]);

    // 3. Real provider-executed tool whose `tool-input-start` omits `providerExecuted`
    // (as in some Responses adapters) still transitions cleanly on `tool-call(providerExecuted: true)`
    // + `tool-result` and clears its transient preview buffer.
    const deferredFlagProviderModel = createMockModel(() => {}, [
      { type: "tool-input-start", id: "call-ws-done", toolName: "web_search" },
      { type: "tool-input-delta", id: "call-ws-done", delta: '{"query":"guide"}' },
      { type: "tool-input-end", id: "call-ws-done" },
      {
        type: "tool-call",
        toolCallId: "call-ws-done",
        toolName: "web_search",
        input: '{"query":"guide"}',
        providerExecuted: true,
      },
      {
        type: "tool-result",
        toolCallId: "call-ws-done",
        toolName: "web_search",
        result: { hits: 1 },
      },
      {
        type: "finish",
        finishReason: { unified: "stop", raw: "end_turn" },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 5, text: 5, reasoning: 0 },
        },
      },
    ]);

    const deferredFlagEvents: ProviderStreamEvent[] = [];
    for await (const ev of streamAiSdkTurn({
      ctx,
      model: deferredFlagProviderModel,
      request: requestBase,
      extraTools: activeSearchExtraTools,
      providerBuiltinToolLabel: (name) => (name === "web_search" ? "Builtin Search" : name),
    })) {
      deferredFlagEvents.push(ev);
    }

    const doneEvent = deferredFlagEvents.find(
      (ev): ev is Extract<ProviderStreamEvent, { type: "provider-tool" }> =>
        ev.type === "provider-tool" && ev.phase === "done",
    );
    expect(doneEvent).toEqual({
      type: "provider-tool",
      id: "call-ws-done",
      name: "web_search",
      label: "Builtin Search",
      phase: "done",
      input: { query: "guide" },
      output: { hits: 1 },
      expandable: true,
    });
    const deferredFlagFinish = deferredFlagEvents.find(
      (ev): ev is Extract<ProviderStreamEvent, { type: "finish" }> => ev.type === "finish",
    );
    expect(deferredFlagFinish?.result.assistant.toolCalls).toBeUndefined();

    // 4. Real provider-executed tool error emits `provider-tool` (phase: "error") and preserves input.
    const providerErrorModel = createMockModel(() => {}, [
      {
        type: "tool-input-start",
        id: "call-ws-err",
        toolName: "web_search",
        providerExecuted: true,
      },
      {
        type: "tool-call",
        toolCallId: "call-ws-err",
        toolName: "web_search",
        input: '{"query":"status"}',
        providerExecuted: true,
        dynamic: true,
      },
      {
        type: "tool-result",
        toolCallId: "call-ws-err",
        toolName: "web_search",
        result: { message: "Upstream search failed" },
        isError: true,
        dynamic: true,
      },
      {
        type: "finish",
        finishReason: { unified: "stop", raw: "end_turn" },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 5, text: 5, reasoning: 0 },
        },
      },
    ]);

    const providerErrEvents: ProviderStreamEvent[] = [];
    for await (const ev of streamAiSdkTurn({
      ctx,
      model: providerErrorModel,
      request: requestBase,
      providerBuiltinToolLabel: (name) => (name === "web_search" ? "Builtin Search" : name),
    })) {
      providerErrEvents.push(ev);
    }

    const errEvent = providerErrEvents.find(
      (ev): ev is Extract<ProviderStreamEvent, { type: "provider-tool" }> =>
        ev.type === "provider-tool" && ev.phase === "error",
    );
    expect(errEvent).toEqual({
      type: "provider-tool",
      id: "call-ws-err",
      name: "web_search",
      label: "Builtin Search",
      phase: "error",
      input: { query: "status" },
      output: { message: "Upstream search failed" },
    });
    const providerErrFinish = providerErrEvents.find(
      (ev): ev is Extract<ProviderStreamEvent, { type: "finish" }> => ev.type === "finish",
    );
    expect(providerErrFinish?.result.assistant.toolCalls).toBeUndefined();
    expect(providerErrFinish?.result.assistant.content).toEqual([
      {
        type: "provider-tool",
        id: "call-ws-err",
        name: "web_search",
        label: "Builtin Search",
        status: "error",
        input: { query: "status" },
        output: { message: "Upstream search failed" },
      },
    ]);
  });
});
