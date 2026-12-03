import assert from "node:assert/strict";
import { test } from "vitest";

import { AgentRuntime } from "../runtime.js";
import {
  createToolExecutionTextOutput,
  type LlmMessage,
  type LlmStreamEvent,
  type LlmTransport,
  type StartedToolAgentRound,
  type ToolExecutor,
} from "../ports.js";

interface TestState {
  messages: LlmMessage[];
  steps: number;
  lastAssistantText?: string;
}

function createNoopExecutor(): ToolExecutor<string> {
  return {
    toolDefinitionsJson: () => [],
    requestFromFunctionCall: async (name: string, args: string) => `${name}:${args}`,
    authorize: async () => ({ kind: "allowed" as const }),
    execute: async () => createToolExecutionTextOutput("ok"),
  } as unknown as ToolExecutor<string>;
}

async function flushMicrotasks(count = 8): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await Promise.resolve();
  }
}

test("streaming runtime caps empty final-response-ready retries at 1 and fails cleanly", async () => {
  let streamCalls = 0;

  const transport: LlmTransport<undefined, TestState> = {
    async startToolAgentRound() {
      throw new Error("should use streaming");
    },
    async startToolAgentRoundStreaming(_config, state): Promise<StartedToolAgentRound<TestState>> {
      streamCalls += 1;
      async function* emptyStream(): AsyncGenerator<LlmStreamEvent> {
        yield { kind: "done" };
      }
      return {
        eventStream: emptyStream(),
        completion: Promise.resolve({
          kind: "success",
          result: {
            state: {
              messages: [...state.messages],
              steps: state.steps + 1,
              lastAssistantText: "",
            },
            step: { kind: "final-response-ready" },
            requestTrace: [{ round: streamCalls }],
          },
        }),
      };
    },
    async compactHistoryManual(_config, history) {
      return { droppedMessages: 0, beforeLength: history.length, afterLength: history.length };
    },
    compactSummaryText: () => undefined,
    isContextOverflowError: () => false,
    llmHistoryAsApiMessages: () => [],
    llmSystemPromptsForExport: () => ({}),
  };

  const runtime = new AgentRuntime<undefined, TestState, string>({
    config: undefined,
    llmTransport: transport,
    toolExecutor: createNoopExecutor(),
    createToolAgentState: (history, input) => ({
      messages: [...history, { role: "user", content: [{ type: "text", text: input }] }],
      steps: 0,
    }),
    appendToolResultMessage: (state) => state,
    extractAssistantText: (state) => state.lastAssistantText,
  });

  await runtime.startUserTurnStreaming("hello");
  for (let index = 0; index < 10 && runtime.isBusy(); index += 1) {
    await flushMicrotasks();
    await runtime.poll();
  }

  assert.equal(streamCalls, 2);
  assert.equal(runtime.isBusy(), false);
  assert.equal(runtime.pendingUserTurn(), undefined);

  const result = runtime.takeCompletedTurnResult();
  assert.ok(result);
  assert.equal(result.kind, "failed");
  if (result.kind === "failed") {
    assert.match(result.error, /no usable assistant text/u);
    assert.equal(result.requestTrace.length, 2);
  }

  const events = runtime.drainEvents();
  assert.ok(events.some((event) => event.kind === "assistant-response-completed"));
});

test("streaming runtime recovers when single retry after empty final-response-ready returns text", async () => {
  let streamCalls = 0;

  const transport: LlmTransport<undefined, TestState> = {
    async startToolAgentRound() {
      throw new Error("should use streaming");
    },
    async startToolAgentRoundStreaming(_config, state): Promise<StartedToolAgentRound<TestState>> {
      streamCalls += 1;
      const attempt = streamCalls;
      async function* scriptedStream(): AsyncGenerator<LlmStreamEvent> {
        if (attempt === 2) {
          yield { kind: "assistant-chunk", text: "RECOVERED_OK" };
        }
        yield { kind: "done" };
      }
      return {
        eventStream: scriptedStream(),
        completion: Promise.resolve({
          kind: "success",
          result: {
            state: {
              messages: [...state.messages],
              steps: state.steps + 1,
              lastAssistantText: attempt === 2 ? "RECOVERED_OK" : "",
            },
            step: { kind: "final-response-ready" },
            requestTrace: [{ round: attempt }],
          },
        }),
      };
    },
    async compactHistoryManual(_config, history) {
      return { droppedMessages: 0, beforeLength: history.length, afterLength: history.length };
    },
    compactSummaryText: () => undefined,
    isContextOverflowError: () => false,
    llmHistoryAsApiMessages: () => [],
    llmSystemPromptsForExport: () => ({}),
  };

  const runtime = new AgentRuntime<undefined, TestState, string>({
    config: undefined,
    llmTransport: transport,
    toolExecutor: createNoopExecutor(),
    createToolAgentState: (history, input) => ({
      messages: [...history, { role: "user", content: [{ type: "text", text: input }] }],
      steps: 0,
    }),
    appendToolResultMessage: (state) => state,
    extractAssistantText: (state) => state.lastAssistantText,
  });

  await runtime.startUserTurnStreaming("hello");
  for (let index = 0; index < 10 && runtime.isBusy(); index += 1) {
    await flushMicrotasks();
    await runtime.poll();
  }

  assert.equal(streamCalls, 2);
  assert.equal(runtime.isBusy(), false);
  const result = runtime.takeCompletedTurnResult();
  assert.ok(result);
  assert.equal(result.kind, "completed");
  if (result.kind === "completed") {
    assert.equal(result.assistantText, "RECOVERED_OK");
  }
});
