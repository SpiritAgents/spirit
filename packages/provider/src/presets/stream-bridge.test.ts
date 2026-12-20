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
  it("normalizes JSON payloads, unknown finish reasons, and SDK usage", () => {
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

    // AI SDK emits a non-provider tool error for an unavailable host tool.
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

    // Some adapters mark provider execution only on tool-call, after tool-input-start.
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
      phase: "done",
      input: { query: "guide" },
      output: { hits: 1 },
      expandable: true,
    });
    const deferredFlagFinish = deferredFlagEvents.find(
      (ev): ev is Extract<ProviderStreamEvent, { type: "finish" }> => ev.type === "finish",
    );
    expect(deferredFlagFinish?.result.assistant.toolCalls).toBeUndefined();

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
        status: "error",
        input: { query: "status" },
        output: { message: "Upstream search failed" },
      },
    ]);
  });

  it("streams provider-typed extraTools as provider-tool events with live argumentsJson", async () => {
    const ctx = createTestContext();
    const requestBase = {
      purpose: "agent" as const,
      model: { name: "mock-1", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "search" }] }],
      tools: [],
      signal: new AbortController().signal,
    };
    const model = createMockModel(() => {}, [
      { type: "tool-input-start", id: "call-gw-1", toolName: "web_search" },
      { type: "tool-input-delta", id: "call-gw-1", delta: '{"query":"spir' },
      { type: "tool-input-delta", id: "call-gw-1", delta: 'it release"}' },
      { type: "tool-input-end", id: "call-gw-1" },
      {
        type: "tool-call",
        toolCallId: "call-gw-1",
        toolName: "web_search",
        input: '{"query":"spirit release"}',
        providerExecuted: true,
        dynamic: true,
      },
      {
        type: "tool-result",
        toolCallId: "call-gw-1",
        toolName: "web_search",
        result: { results: [{ title: "Spirit" }] },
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

    const events: ProviderStreamEvent[] = [];
    for await (const ev of streamAiSdkTurn({
      ctx,
      model,
      request: requestBase,
      extraTools: {
        web_search: { type: "provider", id: "demo.web_search", args: {} } as never,
      },
    })) {
      events.push(ev);
    }

    expect(events.some((ev) => ev.type === "tool-call-preview")).toBe(false);
    const providerToolEvents = events.filter(
      (ev): ev is Extract<ProviderStreamEvent, { type: "provider-tool" }> =>
        ev.type === "provider-tool",
    );
    expect(providerToolEvents).toEqual([
      {
        type: "provider-tool",
        id: "call-gw-1",
        name: "web_search",
        phase: "start",
      },
      {
        type: "provider-tool",
        id: "call-gw-1",
        name: "web_search",
        phase: "start",
        argumentsJson: '{"query":"spir',
      },
      {
        type: "provider-tool",
        id: "call-gw-1",
        name: "web_search",
        phase: "start",
        argumentsJson: '{"query":"spirit release"}',
      },
      {
        type: "provider-tool",
        id: "call-gw-1",
        name: "web_search",
        phase: "start",
        input: { query: "spirit release" },
      },
      {
        type: "provider-tool",
        id: "call-gw-1",
        name: "web_search",
        phase: "done",
        input: { query: "spirit release" },
        output: { results: [{ title: "Spirit" }] },
        expandable: true,
      },
    ]);
    const finish = events.find(
      (ev): ev is Extract<ProviderStreamEvent, { type: "finish" }> => ev.type === "finish",
    );
    expect(finish?.result.assistant.toolCalls).toBeUndefined();
  });

  it("memoizes buildAiSdkTools across shallow array copies while guarding mutations and option variants", () => {
    const tools = [
      {
        name: "alpha",
        description: "Alpha tool",
        inputSchema: { type: "object", properties: { a: { type: "string" } } },
      },
      {
        name: "beta",
        description: "Beta tool",
        inputSchema: { type: "object", properties: { b: { type: "number" } } },
      },
    ];

    const first = buildAiSdkTools(tools);
    // Production ProviderContractLlmTransport passes shallow `[...tools]` copies per turn
    const second = buildAiSdkTools([...tools]);
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(first).not.toBe(second);
    expect(first?.alpha).toBe(second?.alpha);
    expect(first?.beta).toBe(second?.beta);

    // Mutating returned ToolSet or replacing an element in-place does not poison lookups
    delete first!.alpha;
    const third = buildAiSdkTools(tools);
    expect(third?.alpha).toBe(second?.alpha);

    const updatedAlpha = { ...tools[0]!, description: "Updated alpha" };
    tools[0] = updatedAlpha;
    const afterElementReplace = buildAiSdkTools(tools);
    expect(afterElementReplace?.alpha).not.toBe(second?.alpha);
    expect(afterElementReplace?.beta).toBe(second?.beta);

    // Mutable lastToolProviderOptions object must not alias stale cached options after mutation
    const opts1: Record<string, Record<string, unknown>> = { ns: { cache: "ephemeral" } };
    const opts2: Record<string, Record<string, unknown>> = { ns: { cache: "ephemeral" } };
    const withCache1 = buildAiSdkTools(tools, undefined, { lastToolProviderOptions: opts1 });
    const withCache2 = buildAiSdkTools(tools, undefined, { lastToolProviderOptions: opts2 });
    expect(withCache1?.beta).toBe(withCache2?.beta);
    expect(withCache1?.beta).not.toBe(second?.beta);

    opts2.ns = { cache: "ttl-1h" };
    const withMutatedOpts2 = buildAiSdkTools(tools, undefined, { lastToolProviderOptions: opts2 });
    expect(withMutatedOpts2?.beta).not.toBe(withCache2?.beta);
  });

  it("suppresses unhandled rejections from launched media reads when a later message hook throws synchronously", async () => {
    let unhandled: unknown;
    const onUnhandled = (reason: unknown) => {
      unhandled = reason;
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const assets = {
        async read() {
          await new Promise((resolve) => setTimeout(resolve, 10));
          throw new Error("delayed asset failure");
        },
        async save() {
          throw new Error("unused");
        },
      };

      await expect(
        providerMessagesToAiSdkMessages({
          messages: [
            {
              role: "user",
              content: [
                { type: "image", asset: { id: "img-fail", mimeType: "image/png", byteLength: 10 } },
              ],
            },
            { role: "system", content: "mid-conversation trigger" },
          ],
          assets,
          mapMidConversationSystemMessage() {
            throw new Error("sync hook boom");
          },
        }),
      ).rejects.toThrow("sync hook boom");

      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(unhandled).toBeUndefined();
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("parallelizes media reads across user and tool messages while preserving exact message and part ordering", async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const delays: Record<string, number> = {
      "img-0": 35,
      "img-1": 5,
      "img-2": 25,
      "img-3": 10,
    };

    const assets = {
      async read(ref: { id: string; mimeType: string }) {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        try {
          await new Promise((resolve) => setTimeout(resolve, delays[ref.id] ?? 1));
          return {
            bytes: new Uint8Array(Buffer.from(`bytes:${ref.id}`, "utf8")),
            mimeType: ref.mimeType,
          };
        } finally {
          inFlight -= 1;
        }
      },
      async save() {
        throw new Error("unused");
      },
    };

    const converted = await providerMessagesToAiSdkMessages({
      system: ["sys"],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "first" },
            { type: "image", asset: { id: "img-0", mimeType: "image/png", byteLength: 10 } },
          ],
        },
        {
          role: "user",
          content: [
            { type: "image", asset: { id: "img-1", mimeType: "image/png", byteLength: 10 } },
            { type: "text", text: "second" },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "tc-1",
              toolName: "capture",
              output: [
                { type: "text", text: "before" },
                { type: "image", asset: { id: "img-2", mimeType: "image/png", byteLength: 10 } },
                { type: "image", asset: { id: "img-3", mimeType: "image/png", byteLength: 10 } },
                { type: "text", text: "after" },
              ],
            },
          ],
        },
      ],
      assets,
    });

    expect(peakInFlight).toBeGreaterThanOrEqual(4);
    expect(converted.map((m) => m.role)).toEqual(["system", "user", "user", "tool"]);

    const user0 = converted[1]!.content as Array<{
      type: string;
      text?: string;
      image?: Uint8Array;
    }>;
    expect(user0[0]?.text).toBe("first");
    expect(Buffer.from(user0[1]!.image!).toString("utf8")).toBe("bytes:img-0");

    const user1 = converted[2]!.content as Array<{
      type: string;
      text?: string;
      image?: Uint8Array;
    }>;
    expect(Buffer.from(user1[0]!.image!).toString("utf8")).toBe("bytes:img-1");
    expect(user1[1]?.text).toBe("second");

    const toolParts = (
      converted[3]!.content as Array<{
        output: { value: Array<{ type: string; text?: string; data?: { data: Uint8Array } }> };
      }>
    )[0]!.output.value;
    expect(toolParts[0]?.text).toBe("before");
    expect(Buffer.from(toolParts[1]!.data!.data).toString("utf8")).toBe("bytes:img-2");
    expect(Buffer.from(toolParts[2]!.data!.data).toString("utf8")).toBe("bytes:img-3");
    expect(toolParts[3]?.text).toBe("after");
  });
});
