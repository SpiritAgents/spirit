import { describe, expect, it } from "vitest";

import type { ProviderChatCapability, ProviderTurnRequest } from "@spiritagent/provider";
import { createProviderDemoRuntime } from "./smoke/shared/runtime.js";
import type { LlmMessage, LlmStreamEvent } from "./ports.js";
import {
  filterProviderStateForInstance,
  llmMessagesToProviderMessages,
  ProviderContractLlmTransport,
  readStreamingToolPreviewDone,
  type ProviderRuntimeConfig,
} from "./provider-transport.js";
import {
  assistantToolCallMessageFromState,
  finalAssistantHistoryMessageFromState,
} from "./tool-agent.js";
import { llmHistoryToStateMessages } from "./tool-agent-helpers.js";

function compactWithSummaryFork(
  config: ProviderRuntimeConfig,
  history: LlmMessage[],
  onProgress?: (delta: string) => void,
  context?: { signal: AbortSignal },
) {
  return new ProviderContractLlmTransport(async (messages) => ({
    model: { name: config.model, profile: config.profile },
    system: [],
    knobs: {},
    tools: [],
    messages: llmMessagesToProviderMessages([...messages], {
      currentInstanceId: config.instanceId,
    }),
  })).compactHistory(config, history, onProgress, context);
}

describe("ProviderContractLlmTransport and neutral history", () => {
  it.each([true, false])(
    "preserves the finish reason for partial text (streaming: %s)",
    async (streaming) => {
      const runtime = createProviderDemoRuntime({
        chat: {
          async *streamTurn() {
            yield { type: "text-delta", delta: "Partial" };
            yield {
              type: "finish",
              result: {
                assistant: { role: "assistant", content: [{ type: "text", text: "Partial" }] },
                usage: { inputTokens: 2, outputTokens: 1 },
                finishReason: "length",
              },
            };
          },
        },
      });
      if (streaming) await runtime.startUserTurnStreaming("Explain");
      const result = streaming
        ? await runtime.waitForCompletedTurnResult()
        : await runtime.submitUserTurn("Explain");
      expect(result).toMatchObject({
        kind: "completed",
        assistantText: "Partial",
        finishReason: "length",
      });
    },
  );

  it("isolates producer-scoped providerState by instanceId across turns", () => {
    const history: LlmMessage[] = [
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "step 1" },
          { type: "text", text: "from instance A" },
        ],
        providerState: {
          producer: { instanceId: "inst-a", model: "model-1" },
          data: { cursor: "abc" },
        },
      },
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "step 2" },
          { type: "text", text: "from instance B" },
        ],
        providerState: {
          producer: { instanceId: "inst-b", model: "model-2" },
          data: { cursor: "xyz" },
        },
      },
    ];

    const forA = llmMessagesToProviderMessages(history, { currentInstanceId: "inst-a" });
    expect(forA[0]?.role === "assistant" && forA[0].providerState?.data).toEqual({ cursor: "abc" });
    expect(forA[1]?.role === "assistant" && forA[1].providerState).toBeUndefined();
    // Neutral reasoning part is still preserved for cross-instance replay decisions
    expect(forA[1]?.role === "assistant" && forA[1].content[0]).toEqual({
      type: "reasoning",
      text: "step 2",
    });

    expect(
      filterProviderStateForInstance({ responseId: "unscoped_123" }, "inst-a"),
    ).toBeUndefined();
  });

  it("streams typed provider-tool, usage, reasoning, text, and producer providerState", async () => {
    const observedRequests: ProviderTurnRequest[] = [];
    const fakeChat: ProviderChatCapability = {
      async *streamTurn(request) {
        observedRequests.push(request);
        yield { type: "reasoning-delta", delta: "Thinking..." };
        yield {
          type: "provider-tool",
          id: "pt-1",
          name: "builtin_lookup",
          phase: "start",
          input: { query: "test" },
        };
        yield {
          type: "provider-tool",
          id: "pt-1",
          name: "builtin_lookup",
          phase: "done",
          output: { hits: 2 },
          expandable: true,
        };
        yield { type: "text-delta", delta: "Done." };
        yield { type: "usage", usage: { inputTokens: 100, outputTokens: 20 } };
        yield {
          type: "finish",
          result: {
            assistant: {
              role: "assistant",
              content: [
                { type: "reasoning", text: "Thinking..." },
                { type: "text", text: "Done." },
              ],
            },
            providerState: {
              producer: { instanceId: "fake-inst", model: "demo-1" },
              data: { token: "opaque" },
            },
            usage: { inputTokens: 100, outputTokens: 20 },
            finishReason: "stop",
          },
        };
      },
    };

    const transport = new ProviderContractLlmTransport();
    const config: ProviderRuntimeConfig = {
      instanceId: "fake-inst",
      model: "demo-1",
      providerDisplayName: "Demo Provider",
      profile: { name: "demo-1", capabilities: ["languageModel"], source: "catalog" },
      resolveKnobs: () => ({ effort: "medium" }),
      chat: fakeChat,
      promptCacheKey: "spirit:session-1",
    };

    const started = await transport.startToolAgentRoundStreaming(
      config,
      { messages: [{ role: "user", content: "hi" }], steps: 0 },
      [],
    );

    const events: LlmStreamEvent[] = [];
    for await (const event of started.eventStream) {
      events.push(event);
    }

    const completion = await started.completion;
    expect(completion.kind).toBe("success");
    expect(observedRequests[0]?.promptCacheKey).toBe("spirit:session-1");
    expect(observedRequests[0]?.knobs).toEqual({ effort: "medium" });
    expect(events.some((e) => e.kind === "provider-tool" && e.phase === "done")).toBe(true);
    expect(events.some((e) => e.kind === "usage" && e.usage.inputTokens === 100)).toBe(true);
  });

  it("propagates context-overflow errorKind and supports cancellable compaction", async () => {
    const overflowChat: ProviderChatCapability = {
      async *streamTurn() {
        yield {
          type: "error",
          error: {
            kind: "context-overflow",
            retryable: false,
            message: "Context limit exceeded",
          },
        };
      },
    };

    const transport = new ProviderContractLlmTransport();
    const started = await transport.startToolAgentRoundStreaming(
      {
        instanceId: "fake-inst",
        model: "demo-1",
        providerDisplayName: "Demo Provider",
        profile: undefined,
        resolveKnobs: () => ({}),
        chat: overflowChat,
      },
      { messages: [{ role: "user", content: "too long" }], steps: 0 },
      [],
    );

    const overflowEvents: LlmStreamEvent[] = [];
    for await (const event of started.eventStream) {
      overflowEvents.push(event);
    }
    expect(
      overflowEvents.some((e) => e.kind === "error" && e.errorKind === "context-overflow"),
    ).toBe(true);
    const completion = await started.completion;
    expect(completion.kind).toBe("failure");
    if (completion.kind === "failure") {
      expect(completion.errorKind).toBe("context-overflow");
      expect(completion.retryable).toBe(false);
    }

    // Cancellable compaction
    const controller = new AbortController();
    const slowChat: ProviderChatCapability = {
      async *streamTurn(request) {
        controller.abort();
        if (request.signal.aborted) {
          yield {
            type: "error",
            error: { kind: "aborted", retryable: false, message: "Compaction cancelled" },
          };
          return;
        }
        yield { type: "text-delta", delta: "summary" };
      },
    };
    const history: LlmMessage[] = [
      { role: "user", content: [{ type: "text", text: "hello" }] },
      { role: "assistant", content: [{ type: "text", text: "ready" }] },
    ];
    await expect(
      compactWithSummaryFork(
        {
          instanceId: "fake-inst",
          model: "demo-1",
          providerDisplayName: "Demo Provider",
          profile: undefined,
          resolveKnobs: () => ({}),
          chat: slowChat,
        },
        history,
        undefined,
        { signal: controller.signal },
      ),
    ).rejects.toThrow(/abort/i);
  });

  it("compactWithSummaryFork preserves tool calls, tool results, and media, and throws on empty summary", async () => {
    const capturedRequests: ProviderTurnRequest[] = [];
    const summaryChat: ProviderChatCapability = {
      async *streamTurn(request) {
        capturedRequests.push(request);
        yield {
          type: "finish",
          result: {
            assistant: {
              role: "assistant",
              content: [
                { type: "text", text: JSON.stringify({ summary: "Checked the screenshot." }) },
              ],
            },
            usage: { inputTokens: 40, outputTokens: 10 },
            finishReason: "stop",
          },
        };
      },
    };

    const history: LlmMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "Check screenshot" },
          { type: "image", path: "/assets/shot.png" },
        ],
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "Running tool" }],
        toolCalls: [{ id: "tc_1", name: "read_file", argumentsJson: '{"path":"a.ts"}' }],
      },
      {
        role: "tool",
        toolCallId: "tc_1",
        content: [{ type: "text", text: "export const value = 42;" }],
      },
    ];

    const config = {
      instanceId: "inst-1",
      model: "demo-1",
      providerDisplayName: "Demo Provider",
      profile: undefined,
      resolveKnobs: () => ({}),
      chat: summaryChat,
    };
    const single = [history[0]!];
    expect((await compactWithSummaryFork(config, single)).droppedMessages).toBe(0);
    expect(single[0]).toBe(history[0]);
    const result = await compactWithSummaryFork(config, history);
    const compacted = history[0];
    expect((await compactWithSummaryFork(config, history)).droppedMessages).toBe(0);
    expect(history[0]).toBe(compacted);
    expect(capturedRequests).toHaveLength(1);
    expect(result.beforeLength).toBe(3);
    expect(result.afterLength).toBe(1);
    expect(result.droppedMessages).toBe(2);

    const sent = capturedRequests[0]?.messages ?? [];
    expect(sent.some((m) => m.role === "user" && m.content.some((p) => p.type === "image"))).toBe(
      true,
    );
    expect(sent.some((m) => m.role === "assistant" && m.toolCalls?.[0]?.id === "tc_1")).toBe(true);
    expect(
      sent.some(
        (m) =>
          m.role === "tool" &&
          m.content[0]?.toolCallId === "tc_1" &&
          m.content[0]?.output === "export const value = 42;",
      ),
    ).toBe(true);

    const emptyChat: ProviderChatCapability = {
      async *streamTurn() {
        yield { type: "text-delta", delta: "   \n  " };
      },
    };
    const untouchedHistory: LlmMessage[] = [
      { role: "user", content: [{ type: "text", text: "hello" }] },
      { role: "assistant", content: [{ type: "text", text: "ready" }] },
    ];
    await expect(
      compactWithSummaryFork(
        {
          instanceId: "inst-1",
          model: "demo-1",
          providerDisplayName: "Demo Provider",
          profile: undefined,
          resolveKnobs: () => ({}),
          chat: emptyChat,
        },
        untouchedHistory,
      ),
    ).rejects.toThrow(/incomplete/i);
    expect(untouchedHistory).toHaveLength(2);
  });

  it("persists compacted provider-tool records across turns, local tool rounds, and compaction", async () => {
    const observedRequests: ProviderTurnRequest[] = [];
    let turnNumber = 0;
    const chat: ProviderChatCapability = {
      async *streamTurn(request) {
        observedRequests.push(request);
        turnNumber += 1;
        if (turnNumber === 1) {
          yield {
            type: "finish",
            result: {
              assistant: {
                role: "assistant",
                content: [
                  {
                    type: "provider-tool",
                    id: "ws_1",
                    name: "web_search",
                    status: "done",
                    input: {},
                    output: {
                      action: { type: "search", query: "workspace spec" },
                      sources: [{ type: "url", url: "https://docs.example.test/spec" }],
                      encrypted_content: "opaque-secret",
                    },
                  },
                  { type: "text", text: "Checked the spec." },
                ],
              },
              providerState: {
                producer: { instanceId: "inst-1", model: "demo-1" },
                data: { responseId: "resp_1" },
              },
              usage: { inputTokens: 50, outputTokens: 15 },
              finishReason: "stop",
            },
          };
          return;
        }
        if (turnNumber === 2) {
          yield {
            type: "finish",
            result: {
              assistant: {
                role: "assistant",
                content: [
                  {
                    type: "provider-tool",
                    id: "ws_2",
                    name: "web_search",
                    status: "done",
                    input: { query: "follow-up spec" },
                  },
                ],
                toolCalls: [
                  {
                    id: "call_1",
                    name: "read_file",
                    arguments: { path: "README.md" },
                    rawArguments: '{"path":"README.md"}',
                  },
                ],
              },
              usage: { inputTokens: 80, outputTokens: 20 },
              finishReason: "tool-calls",
            },
          };
          return;
        }
        yield {
          type: "text-delta",
          delta: JSON.stringify({ summary: "Compacted summary with tool history." }),
        };
        yield {
          type: "finish",
          result: {
            assistant: {
              role: "assistant",
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ summary: "Compacted summary with tool history." }),
                },
              ],
            },
            usage: { inputTokens: 40, outputTokens: 10 },
            finishReason: "stop",
          },
        };
      },
    };

    const transport = new ProviderContractLlmTransport();
    const config: ProviderRuntimeConfig = {
      instanceId: "inst-1",
      model: "demo-1",
      providerDisplayName: "Demo Provider",
      profile: { name: "demo-1", capabilities: ["languageModel"], source: "catalog" },
      resolveKnobs: () => ({}),
      chat,
    };

    // Turn 1: final response with provider-tool
    const turn1 = await transport.startToolAgentRound(
      config,
      { messages: [{ role: "user", content: "what is the spec?" }], steps: 0 },
      [],
    );
    expect(turn1.kind).toBe("success");
    if (turn1.kind !== "success") return;

    const persistedTurn1 = finalAssistantHistoryMessageFromState(
      turn1.result.state,
      "Checked the spec.",
    );
    expect(persistedTurn1.content).toEqual([
      {
        type: "provider-tool",
        id: "ws_1",
        name: "web_search",
        status: "done",
        output: {
          action: { type: "search", query: "workspace spec" },
          sources: [{ type: "url", url: "https://docs.example.test/spec" }],
        },
      },
      { type: "text", text: "Checked the spec." },
    ]);

    // Turn 2: reload from persisted LlmMessage history into ToolAgentState and verify replay
    const history: LlmMessage[] = [
      { role: "user", content: [{ type: "text", text: "what is the spec?" }] },
      persistedTurn1,
      { role: "user", content: [{ type: "text", text: "did you call web_search?" }] },
    ];
    const turn2 = await transport.startToolAgentRound(
      config,
      { messages: llmHistoryToStateMessages(history), steps: 0 },
      [],
    );
    expect(turn2.kind).toBe("success");
    if (turn2.kind !== "success") return;

    const turn2Assistant = observedRequests[1]?.messages.find((m) => m.role === "assistant");
    expect(turn2Assistant?.role === "assistant" && turn2Assistant.content).toEqual([
      {
        type: "provider-tool",
        id: "ws_1",
        name: "web_search",
        status: "done",
        output: {
          action: { type: "search", query: "workspace spec" },
          sources: [{ type: "url", url: "https://docs.example.test/spec" }],
        },
      },
      { type: "text", text: "Checked the spec." },
    ]);

    // Turn 2 also returned a provider-tool + local tool-call; verify persistence preserves both
    const persistedToolRound = assistantToolCallMessageFromState(turn2.result.state, [
      { id: "call_1", name: "read_file", argumentsJson: '{"path":"README.md"}' },
    ]);
    expect(persistedToolRound?.content).toEqual([
      {
        type: "provider-tool",
        id: "ws_2",
        name: "web_search",
        status: "done",
        input: { query: "follow-up spec" },
      },
    ]);

    // Compaction also receives the persisted provider-tool records
    const compactHistory: LlmMessage[] = [...history];
    await compactWithSummaryFork(config, compactHistory);
    const compactAssistant = observedRequests[2]?.messages.find((m) => m.role === "assistant");
    expect(
      compactAssistant?.role === "assistant" &&
        compactAssistant.content.some((p) => p.type === "provider-tool" && p.id === "ws_1"),
    ).toBe(true);
  });

  it("keeps request payloads out of failure messages", async () => {
    const failure = `Cannot read ${"A".repeat(30_000)}`;
    const chats: ProviderChatCapability[] = [
      {
        async *streamTurn() {
          yield { type: "error", error: { kind: "unknown", retryable: false, message: failure } };
        },
      },
      {
        async *streamTurn() {
          yield* [];
          throw new Error(failure);
        },
      },
    ];
    for (const chat of chats) {
      const started = await new ProviderContractLlmTransport().startToolAgentRoundStreaming(
        {
          instanceId: "inst-1",
          model: "demo-1",
          providerDisplayName: "Demo Provider",
          profile: undefined,
          resolveKnobs: () => ({}),
          chat,
        },
        { messages: [{ role: "user", content: "hi" }], steps: 0 },
        [],
      );
      for await (const event of started.eventStream) void event;
      const completion = await started.completion;
      expect(completion.kind).toBe("failure");
      if (completion.kind !== "failure") continue;
      expect(completion.error).toMatch(/^Cannot read A+… \[\d+ characters omitted\]$/u);
      expect(completion.error.length).toBeLessThan(2_100);
    }
  });

  it("declares image types from the file extension", () => {
    const paths = ["/a/shot.JPG", "/a/shot.webp", "/a/shot.png"];
    const [message] = llmMessagesToProviderMessages(
      [{ role: "user", content: paths.map((path) => ({ type: "image", path })) }],
      { currentInstanceId: "inst-1" },
    );
    expect(message?.role === "user" ? message.content : []).toMatchObject([
      { mimeType: "image/jpeg" },
      { mimeType: "image/webp" },
      { mimeType: "image/png" },
    ]);
  });

  it("forwards the done flag on tool-call-preview stream events", async () => {
    const previewChat: ProviderChatCapability = {
      async *streamTurn() {
        yield {
          type: "tool-call-preview",
          toolCallId: "tc-1",
          toolName: "read_file",
          argumentsJson: '{"path":"RE',
          done: false,
        };
        yield {
          type: "tool-call-preview",
          toolCallId: "tc-1",
          toolName: "read_file",
          argumentsJson: '{"path":"README.md"}',
          done: true,
        };
        yield {
          type: "tool-call-preview",
          toolCallId: "tc-2",
          toolName: "ls",
          argumentsJson: "{}",
        };
        yield {
          type: "finish",
          result: {
            assistant: { role: "assistant", content: [{ type: "text", text: "ok" }] },
            usage: { inputTokens: 10, outputTokens: 5 },
            finishReason: "stop",
          },
        };
      },
    };

    const transport = new ProviderContractLlmTransport();
    const started = await transport.startToolAgentRoundStreaming(
      {
        instanceId: "inst-1",
        model: "demo-1",
        providerDisplayName: "Demo Provider",
        profile: undefined,
        resolveKnobs: () => ({}),
        chat: previewChat,
      },
      { messages: [{ role: "user", content: "hi" }], steps: 0 },
      [],
    );

    const previews: Array<{ id: string; done: boolean | undefined; args: string }> = [];
    for await (const event of started.eventStream) {
      if (event.kind === "streaming-tool-preview") {
        previews.push({
          id: event.toolCallId,
          done: readStreamingToolPreviewDone(event),
          args: event.argumentsJson,
        });
      }
    }

    expect(previews).toEqual([
      { id: "tc-1", done: false, args: '{"path":"RE' },
      { id: "tc-1", done: true, args: '{"path":"README.md"}' },
      { id: "tc-2", done: undefined, args: "{}" },
    ]);
  });
});
