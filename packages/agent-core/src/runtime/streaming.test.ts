import assert from "node:assert/strict";
import { test } from "vitest";

import { AgentRuntime } from "../runtime.js";
import { STREAM_STALL_TIMEOUT_MS } from "./constants.js";
import {
  createToolExecutionTextOutput,
  type LlmMessage,
  type LlmStreamEvent,
  type LlmTransport,
  type StartedToolAgentRound,
  type ToolAgentRoundCompletion,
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

test("handleStreamStallTimeout fires during an active mid-stream stall and fails cleanly", async () => {
  let cancelCalled = false;

  const transport: LlmTransport<undefined, TestState> = {
    async startToolAgentRound() {
      throw new Error("should use streaming");
    },
    async startToolAgentRoundStreaming(): Promise<StartedToolAgentRound<TestState>> {
      async function* stallingStream(): AsyncGenerator<LlmStreamEvent> {
        yield { kind: "assistant-chunk", text: "PARTIAL_OUTPUT" };
        await new Promise(() => {});
      }
      return {
        eventStream: stallingStream(),
        completion: new Promise<ToolAgentRoundCompletion<TestState>>(() => {}),
        cancel: () => {
          cancelCalled = true;
        },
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

  await runtime.startUserTurnStreaming("stream and stall");
  await flushMicrotasks();
  await runtime.poll();

  // A 30s reasoning/tool pause mid-stream must not falsely trigger the timeout.
  runtime.handleStreamStallTimeout(Date.now() + 30_000);
  assert.equal(runtime.isBusy(), true);
  assert.equal(cancelCalled, false);

  // Exceeding STREAM_STALL_TIMEOUT_MS cancels the active stream and records a failed turn.
  runtime.handleStreamStallTimeout(Date.now() + STREAM_STALL_TIMEOUT_MS + 1_000);
  assert.equal(runtime.isBusy(), false);
  assert.equal(cancelCalled, true);
  assert.equal(runtime.pendingUserTurn(), undefined);

  const events = runtime.drainEvents();
  assert.ok(
    events.some(
      (event) => event.kind === "assistant-chunk" && event.text.includes("[stream timeout]"),
    ),
  );
  assert.equal(events.filter((event) => event.kind === "assistant-response-completed").length, 1);

  const result = runtime.takeCompletedTurnResult();
  assert.ok(result);
  assert.equal(result.kind, "failed");
  if (result.kind === "failed") {
    assert.match(result.error, /timed out/u);
  }
});

test("handleStreamStallTimeout replaces empty pending assistant when stall occurs after thinking", async () => {
  let cancelCalled = false;

  const transport: LlmTransport<undefined, TestState> = {
    async startToolAgentRound() {
      throw new Error("should use streaming");
    },
    async startToolAgentRoundStreaming(): Promise<StartedToolAgentRound<TestState>> {
      async function* stallingThinkingStream(): AsyncGenerator<LlmStreamEvent> {
        yield { kind: "thinking-chunk", text: "analyzing..." };
        await new Promise(() => {});
      }
      return {
        eventStream: stallingThinkingStream(),
        completion: new Promise<ToolAgentRoundCompletion<TestState>>(() => {}),
        cancel: () => {
          cancelCalled = true;
        },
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

  await runtime.startUserTurnStreaming("think and stall");
  await flushMicrotasks();
  await runtime.poll();

  runtime.handleStreamStallTimeout(Date.now() + STREAM_STALL_TIMEOUT_MS + 1_000);
  assert.equal(runtime.isBusy(), false);
  assert.equal(cancelCalled, true);

  const events = runtime.drainEvents();
  assert.ok(
    events.some(
      (event) =>
        event.kind === "replace-pending-assistant" &&
        event.text.includes("Streaming response timed out"),
    ),
  );
  assert.equal(runtime.takeCompletedTurnResult()?.kind, "failed");
});

test("handleStreamStallTimeout does not time out slow TTFT before the first stream event", async () => {
  let cancelCalled = false;

  const transport: LlmTransport<undefined, TestState> = {
    async startToolAgentRound() {
      throw new Error("should use streaming");
    },
    async startToolAgentRoundStreaming(): Promise<StartedToolAgentRound<TestState>> {
      const waitingForFirstEvent: AsyncIterable<LlmStreamEvent> = {
        [Symbol.asyncIterator]() {
          return {
            next: () => new Promise<IteratorResult<LlmStreamEvent>>(() => {}),
          };
        },
      };
      return {
        eventStream: waitingForFirstEvent,
        completion: new Promise<ToolAgentRoundCompletion<TestState>>(() => {}),
        cancel: () => {
          cancelCalled = true;
        },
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

  await runtime.startUserTurnStreaming("slow reasoning prompt");
  await flushMicrotasks();
  await runtime.poll();

  runtime.handleStreamStallTimeout(Date.now() + STREAM_STALL_TIMEOUT_MS + 60_000);
  assert.equal(runtime.isBusy(), true);
  assert.equal(cancelCalled, false);
  assert.equal(runtime.takeCompletedTurnResult(), undefined);
});
