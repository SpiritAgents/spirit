import { describe, expect, it } from "vitest";

import type {
  ProviderChatCapability,
  ProviderJsonSchemaCapability,
  ProviderTurnRequest,
  ResolvedModelProfile,
} from "@spiritagent/provider";
import { createProviderAutoApprovalReviewer } from "./host-bridge/cli-auto-approval-review.js";
import type { LlmMessage, LlmStreamEvent } from "./ports.js";
import {
  compactHistoryWithProviderChat,
  exportNeutralHistory,
  filterProviderStateForInstance,
  llmMessagesToProviderMessages,
  ProviderContractLlmTransport,
  type ProviderRuntimeConfig,
} from "./provider-transport.js";

describe("ProviderContractLlmTransport and neutral history", () => {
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

    // Legacy untagged providerState is never returned
    expect(filterProviderStateForInstance({ responseId: "legacy_123" }, "inst-a")).toBeUndefined();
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
          label: "Lookup",
          phase: "start",
          input: { query: "test" },
        };
        yield {
          type: "provider-tool",
          id: "pt-1",
          name: "builtin_lookup",
          label: "Lookup",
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
    const history: LlmMessage[] = [{ role: "user", content: [{ type: "text", text: "hello" }] }];
    await expect(
      compactHistoryWithProviderChat(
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
    ).rejects.toThrow("Compaction cancelled");
  });

  it("exports neutral history with audio and PDF parts and runs auto-approval review without plaintext API key", async () => {
    const exported = exportNeutralHistory([
      {
        role: "user",
        content: [
          { type: "text", text: "inspect" },
          { type: "audio", path: "/tmp/clip.mp3" },
          { type: "document", path: "/tmp/doc.pdf" },
        ],
      },
    ]);
    expect(exported).toHaveLength(1);

    const fakeJsonSchema: ProviderJsonSchemaCapability = {
      async generate() {
        return { value: { allow: true, reason: "Read-only inspection command" } };
      },
    };
    const profile: ResolvedModelProfile = {
      name: "demo-1",
      capabilities: ["languageModel"],
      source: "catalog",
    };
    const reviewer = createProviderAutoApprovalReviewer({
      jsonSchema: fakeJsonSchema,
      modelName: "demo-1",
      providerDisplayName: "Demo Provider",
      profile,
    });
    const review = await reviewer({
      toolName: "read_file",
      toolSummary: "Read README.md",
      rawArgumentsJson: '{"path":"README.md"}',
      workspaceRoot: "/workspace",
    });
    expect(review).toEqual({ allow: true, reason: "Read-only inspection command" });
  });
});
