import assert from "node:assert/strict";
import { test } from "vitest";

import { AgentRuntime } from "../runtime.js";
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

test("runtime.abort preserves compacted completed provider-tool parts before partial streamed text", async () => {
  let cancelCalled = false;
  let roundCount = 0;

  const transport: LlmTransport<undefined, TestState> = {
    async startToolAgentRound() {
      throw new Error("should use streaming");
    },
    async startToolAgentRoundStreaming(_config, state): Promise<StartedToolAgentRound<TestState>> {
      roundCount += 1;
      const attempt = roundCount;

      if (attempt === 1) {
        async function* stalledAfterPartialText(): AsyncGenerator<LlmStreamEvent> {
          yield {
            kind: "provider-tool",
            id: "pt-in-flight",
            name: "web_search",
            label: "Web Search",
            phase: "start",
            input: { query: "never finishes" },
          };
          yield {
            kind: "provider-tool",
            id: "pt-1",
            name: "web_search",
            label: "Web Search",
            phase: "done",
            input: { query: "initial query", encrypted_content: "secret-blob" },
            output: {},
          };
          yield {
            kind: "provider-tool",
            id: "pt-1",
            name: "web_search",
            label: "Web Search",
            phase: "done",
            input: { query: "deduped query", signature: "opaque-sig" },
            output: { action: { type: "search", query: "deduped query" } },
          };
          yield {
            kind: "provider-tool",
            id: "pt-2",
            name: "code_execution",
            label: "",
            phase: "error",
            input: {},
            output: { message: "sandbox timeout" },
          };
          yield { kind: "assistant-chunk", text: "Partial answer before stop" };
          await new Promise(() => {});
        }
        return {
          eventStream: stalledAfterPartialText(),
          completion: new Promise<ToolAgentRoundCompletion<TestState>>(() => {}),
          cancel: () => {
            cancelCalled = true;
          },
        };
      }

      async function* secondTurnStream(): AsyncGenerator<LlmStreamEvent> {
        yield { kind: "assistant-chunk", text: "Follow-up reply" };
        yield { kind: "done" };
      }
      return {
        eventStream: secondTurnStream(),
        completion: Promise.resolve({
          kind: "success",
          result: {
            state: {
              messages: [...state.messages],
              steps: state.steps + 1,
              lastAssistantText: "Follow-up reply",
            },
            step: { kind: "final-response-ready" },
            requestTrace: [],
          },
        }),
      };
    },
    async compactHistoryManual(_config, history) {
      return { droppedMessages: 0, beforeLength: history.length, afterLength: history.length };
    },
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

  await runtime.startUserTurnStreaming("search and explain");
  await flushMicrotasks();
  await runtime.poll();

  runtime.abort();

  assert.equal(cancelCalled, true);
  assert.equal(runtime.isBusy(), false);
  const events = runtime.drainEvents();
  assert.ok(events.some((event) => event.kind === "assistant-response-completed"));

  const history = runtime.history();
  assert.equal(history.length, 2);
  const assistantMessage = history[1];
  assert.ok(assistantMessage);
  assert.equal(assistantMessage.role, "assistant");
  assert.deepEqual(assistantMessage.content, [
    {
      type: "provider-tool",
      id: "pt-1",
      name: "web_search",
      label: "Web Search",
      status: "done",
      input: { query: "deduped query" },
      output: { action: { type: "search", query: "deduped query" } },
    },
    {
      type: "provider-tool",
      id: "pt-2",
      name: "code_execution",
      status: "error",
      output: { message: "sandbox timeout" },
    },
    { type: "text", text: "Partial answer before stop" },
  ]);

  // Verify buffered provider-tool state was cleared and does not leak into the next turn.
  await runtime.startUserTurnStreaming("continue");
  for (let index = 0; index < 10 && runtime.isBusy(); index += 1) {
    await flushMicrotasks();
    await runtime.poll();
  }
  assert.equal(runtime.history().length, 4);
  assert.deepEqual(runtime.history()[3]?.content, [{ type: "text", text: "Follow-up reply" }]);
});

test("runtime.abort without streamed text does not commit an empty assistant turn or leak provider-tool state", async () => {
  let roundCount = 0;

  const transport: LlmTransport<undefined, TestState> = {
    async startToolAgentRound() {
      throw new Error("should use streaming");
    },
    async startToolAgentRoundStreaming(): Promise<StartedToolAgentRound<TestState>> {
      roundCount += 1;
      const attempt = roundCount;
      if (attempt === 1) {
        async function* providerToolOnlyStream(): AsyncGenerator<LlmStreamEvent> {
          yield {
            kind: "provider-tool",
            id: "pt-aborted",
            name: "web_search",
            label: "Web Search",
            phase: "done",
            input: { query: "aborted before text" },
          };
          await new Promise(() => {});
        }
        return {
          eventStream: providerToolOnlyStream(),
          completion: new Promise<ToolAgentRoundCompletion<TestState>>(() => {}),
        };
      }

      async function* cleanTurnStream(): AsyncGenerator<LlmStreamEvent> {
        yield { kind: "assistant-chunk", text: "Fresh partial text" };
        await new Promise(() => {});
      }
      return {
        eventStream: cleanTurnStream(),
        completion: new Promise<ToolAgentRoundCompletion<TestState>>(() => {}),
      };
    },
    async compactHistoryManual(_config, history) {
      return { droppedMessages: 0, beforeLength: history.length, afterLength: history.length };
    },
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

  await runtime.startUserTurnStreaming("first prompt");
  await flushMicrotasks();
  await runtime.poll();

  runtime.abort();

  const firstEvents = runtime.drainEvents();
  assert.ok(firstEvents.some((event) => event.kind === "remove-pending-assistant"));
  assert.equal(runtime.history().length, 1);
  assert.equal(runtime.history()[0]?.role, "user");

  // Second turn aborted after partial text must not inherit pt-aborted.
  await runtime.startUserTurnStreaming("second prompt");
  await flushMicrotasks();
  await runtime.poll();
  runtime.abort();

  const history = runtime.history();
  assert.equal(history.length, 3);
  assert.deepEqual(history[2]?.content, [{ type: "text", text: "Fresh partial text" }]);
});
