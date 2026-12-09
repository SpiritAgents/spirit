import assert from "node:assert/strict";
import { test } from "vitest";

import { wrapCompactSummaryBlock } from "../llm-context-block.js";
import { truncateLlmHistoryForCompaction } from "../llm-tool-agent.js";
import { AgentRuntime } from "../runtime.js";
import {
  createLlmMessageContentFromText,
  createToolExecutionTextOutput,
  llmMessageTextContent,
  type LlmMessage,
  type LlmStreamEvent,
  type LlmTransport,
  type StartedToolAgentRound,
  type ToolExecutor,
} from "../ports.js";
import {
  compactHistoryImmediate,
  pollPendingHistoryCompaction,
  type CompactionRuntime,
} from "./compaction.js";
import { createTurnContext } from "./helpers.js";
import type { AgentRuntimeOptions, RuntimeEvent, RuntimeTurnResult } from "./types.js";
import { buildSessionTranscriptMessages } from "../transcript.js";

type TestState = { messages: LlmMessage[] };

async function syncSessionTranscriptFromHistoryForTest(
  options: AgentRuntimeOptions<undefined, TestState, never>,
  history: readonly LlmMessage[],
  emitEvent: (event: { kind: string; error?: string }) => void = () => {},
): Promise<string | undefined> {
  const sync = options.syncSessionTranscript;
  if (!sync) {
    return undefined;
  }
  try {
    return await sync({ messages: buildSessionTranscriptMessages(history) });
  } catch (error: unknown) {
    emitEvent({
      kind: "session-transcript-sync-failed",
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

test("compactHistoryImmediate syncs transcript without post-processing compact summary", async () => {
  const archivePath = "/tmp/spirit/transcripts/s1";
  const history: LlmMessage[] = [
    { role: "user", content: createLlmMessageContentFromText("hello") },
    {
      role: "assistant",
      content: [],
      toolCalls: [{ id: "call-1", name: "read_file", argumentsJson: "{}" }],
    },
    {
      role: "tool",
      toolCallId: "call-1",
      content: createLlmMessageContentFromText("noise"),
    },
  ];

  const llmTransport: LlmTransport<undefined, TestState> = {
    startToolAgentRound: async () => {
      throw new Error("not used");
    },
    async compactHistoryManual(_config, targetHistory) {
      targetHistory.splice(0, targetHistory.length, {
        role: "system",
        content: createLlmMessageContentFromText(wrapCompactSummaryBlock("compact summary")),
      });
      return {
        droppedMessages: targetHistory.length > 0 ? 2 : 0,
        beforeLength: 3,
        afterLength: 1,
      };
    },
  };

  let persisted = false;
  const options: AgentRuntimeOptions<undefined, TestState, never> = {
    config: undefined,
    llmTransport,
    toolExecutor: {
      execute: async () => {
        throw new Error("not used");
      },
    } as unknown as AgentRuntimeOptions<undefined, TestState, never>["toolExecutor"],
    createToolAgentState: () => ({ messages: [] }),
    appendToolResultMessage: (state) => state,
    extractAssistantText: () => undefined,
    syncSessionTranscript: async ({ messages }) => {
      persisted = true;
      assert.equal(messages.length, 2);
      assert.equal(messages[1]?.toolCalls?.[0]?.name, "read_file");
      return archivePath;
    },
  };

  const runtime: CompactionRuntime<undefined, TestState, never> = {
    options,
    historyStore: history,
    compactionTextStore: "",
    pendingHistoryCompaction: undefined,
    completedManualHistoryCompactionResultStore: undefined,
    emitEvent: () => {},
    completeTurn: () => {},
    startToolAgentRoundAsync: () => {},
    startStreamingRound: async () => {},
    takeCompletedManualHistoryCompactionResult: () => undefined,
    isBusy: () => false,
    poll: async () => {},
    syncSessionTranscriptFromHistory: async (history) =>
      syncSessionTranscriptFromHistoryForTest(options, history ?? runtime.historyStore, (event) =>
        runtime.emitEvent(event as never),
      ),
  };

  const result = await compactHistoryImmediate(runtime);

  assert.equal(persisted, true);
  assert.equal(result.transcriptDirPath, archivePath);
  assert.equal(runtime.historyStore.length, 1);
  const compactText = runtime.historyStore[0]?.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
  assert.equal(compactText, wrapCompactSummaryBlock("compact summary"));
});

test("compactHistoryImmediate emits event when session transcript sync fails", async () => {
  const history: LlmMessage[] = [
    { role: "user", content: createLlmMessageContentFromText("hello") },
  ];

  const llmTransport: LlmTransport<undefined, TestState> = {
    startToolAgentRound: async () => {
      throw new Error("not used");
    },
    async compactHistoryManual(_config, targetHistory) {
      targetHistory.splice(0, targetHistory.length, {
        role: "system",
        content: createLlmMessageContentFromText(wrapCompactSummaryBlock("summary")),
      });
      return { droppedMessages: 0, beforeLength: 1, afterLength: 1 };
    },
  };

  const events: Array<{ kind: string; error?: string }> = [];
  const options: AgentRuntimeOptions<undefined, TestState, never> = {
    config: undefined,
    llmTransport,
    toolExecutor: {
      execute: async () => {
        throw new Error("not used");
      },
    } as unknown as AgentRuntimeOptions<undefined, TestState, never>["toolExecutor"],
    createToolAgentState: () => ({ messages: [] }),
    appendToolResultMessage: (state) => state,
    extractAssistantText: () => undefined,
    syncSessionTranscript: async () => {
      throw new Error("disk full");
    },
  };

  const runtime: CompactionRuntime<undefined, TestState, never> = {
    options,
    historyStore: history,
    compactionTextStore: "",
    pendingHistoryCompaction: undefined,
    completedManualHistoryCompactionResultStore: undefined,
    emitEvent: (event) => {
      events.push(event);
    },
    completeTurn: () => {},
    startToolAgentRoundAsync: () => {},
    startStreamingRound: async () => {},
    takeCompletedManualHistoryCompactionResult: () => undefined,
    isBusy: () => false,
    poll: async () => {},
    syncSessionTranscriptFromHistory: async (history) =>
      syncSessionTranscriptFromHistoryForTest(options, history ?? runtime.historyStore, (event) =>
        runtime.emitEvent(event as never),
      ),
  };

  const result = await compactHistoryImmediate(runtime);

  assert.equal(result.transcriptDirPath, undefined);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.kind, "session-transcript-sync-failed");
  assert.match(events[0]?.error ?? "", /disk full/);
});

test("compactHistoryImmediate syncs pre-truncation history and compacts post-truncation history", async () => {
  const longToolOutput = "x".repeat(40_000);
  const history: LlmMessage[] = [
    { role: "user", content: createLlmMessageContentFromText("investigate") },
    {
      role: "assistant",
      content: [],
      toolCalls: [{ id: "call-1", name: "read_file", argumentsJson: "{}" }],
    },
    {
      role: "tool",
      toolCallId: "call-1",
      content: createLlmMessageContentFromText(longToolOutput),
    },
  ];

  let compactionToolText = "";

  const llmTransport: LlmTransport<undefined, TestState> = {
    startToolAgentRound: async () => {
      throw new Error("not used");
    },
    async compactHistoryManual(_config, targetHistory) {
      const toolMessage = targetHistory.find((entry) => entry.role === "tool");
      compactionToolText = llmMessageTextContent(toolMessage?.content ?? []);
      targetHistory.splice(0, targetHistory.length, {
        role: "system",
        content: createLlmMessageContentFromText(wrapCompactSummaryBlock("summary")),
      });
      return { droppedMessages: 2, beforeLength: 3, afterLength: 1 };
    },
  };

  const options: AgentRuntimeOptions<undefined, TestState, never> = {
    config: undefined,
    llmTransport,
    truncateHistoryForCompaction: truncateLlmHistoryForCompaction,
    toolExecutor: {
      execute: async () => {
        throw new Error("not used");
      },
    } as unknown as AgentRuntimeOptions<undefined, TestState, never>["toolExecutor"],
    createToolAgentState: () => ({ messages: [] }),
    appendToolResultMessage: (state) => state,
    extractAssistantText: () => undefined,
    syncSessionTranscript: async ({ messages }) => {
      assert.equal(messages.length, 2);
      assert.equal(messages[0]?.role, "user");
      assert.equal(messages[1]?.toolCalls?.[0]?.name, "read_file");
      return "/tmp/spirit/transcripts/s1";
    },
  };

  const runtime: CompactionRuntime<undefined, TestState, never> = {
    options,
    historyStore: history,
    compactionTextStore: "",
    pendingHistoryCompaction: undefined,
    completedManualHistoryCompactionResultStore: undefined,
    emitEvent: () => {},
    completeTurn: () => {},
    startToolAgentRoundAsync: () => {},
    startStreamingRound: async () => {},
    takeCompletedManualHistoryCompactionResult: () => undefined,
    isBusy: () => false,
    poll: async () => {},
    syncSessionTranscriptFromHistory: async (history) =>
      syncSessionTranscriptFromHistoryForTest(options, history ?? runtime.historyStore, (event) =>
        runtime.emitEvent(event as never),
      ),
  };

  await compactHistoryImmediate(runtime);

  assert.match(compactionToolText, /\[tool output truncated for context retry\]/);
  assert.ok(compactionToolText.length < longToolOutput.length);
});

test("compactHistoryImmediate persists tool output archive path in truncated excerpt", async () => {
  const longToolOutput = "y".repeat(40_000);
  const archivePath = "/Spirit/sessions/smoke-sess/tool-outputs/call-1.txt";
  const history: LlmMessage[] = [
    { role: "user", content: createLlmMessageContentFromText("investigate") },
    {
      role: "tool",
      toolCallId: "call-1",
      content: createLlmMessageContentFromText(longToolOutput),
    },
  ];

  let persistedContent = "";
  let compactionToolText = "";

  const llmTransport: LlmTransport<undefined, TestState> = {
    startToolAgentRound: async () => {
      throw new Error("not used");
    },
    async compactHistoryManual(_config, targetHistory) {
      const toolMessage = targetHistory.find((entry) => entry.role === "tool");
      compactionToolText = llmMessageTextContent(toolMessage?.content ?? []);
      targetHistory.splice(0, targetHistory.length, {
        role: "system",
        content: createLlmMessageContentFromText(wrapCompactSummaryBlock("summary")),
      });
      return { droppedMessages: 1, beforeLength: 2, afterLength: 1 };
    },
  };

  const options: AgentRuntimeOptions<undefined, TestState, never> = {
    config: undefined,
    llmTransport,
    truncateHistoryForCompaction: truncateLlmHistoryForCompaction,
    toolExecutor: {
      execute: async () => {
        throw new Error("not used");
      },
    } as unknown as AgentRuntimeOptions<undefined, TestState, never>["toolExecutor"],
    createToolAgentState: () => ({ messages: [] }),
    appendToolResultMessage: (state) => state,
    extractAssistantText: () => undefined,
    persistToolOutputArchive: async ({ content }) => {
      persistedContent = content;
      return archivePath;
    },
  };

  const runtime: CompactionRuntime<undefined, TestState, never> = {
    options,
    historyStore: history,
    compactionTextStore: "",
    pendingHistoryCompaction: undefined,
    completedManualHistoryCompactionResultStore: undefined,
    emitEvent: () => {},
    completeTurn: () => {},
    startToolAgentRoundAsync: () => {},
    startStreamingRound: async () => {},
    takeCompletedManualHistoryCompactionResult: () => undefined,
    isBusy: () => false,
    poll: async () => {},
    syncSessionTranscriptFromHistory: async (history) =>
      syncSessionTranscriptFromHistoryForTest(options, history ?? runtime.historyStore, (event) =>
        runtime.emitEvent(event as never),
      ),
  };

  await compactHistoryImmediate(runtime);

  assert.equal(persistedContent, longToolOutput);
  assert.match(
    compactionToolText,
    /Full output archived at: \/Spirit\/sessions\/smoke-sess\/tool-outputs\/call-1\.txt/u,
  );
  assert.match(
    compactionToolText,
    /Use tools\.read_file inside execute on that path only when you need omitted details\./u,
  );
});

test("compactHistoryImmediate keeps transcript when compaction fails after sync", async () => {
  const transcriptDirPath = "/tmp/spirit/transcripts/orphan-session";
  const history: LlmMessage[] = [
    { role: "user", content: createLlmMessageContentFromText("hello") },
  ];

  const llmTransport: LlmTransport<undefined, TestState> = {
    startToolAgentRound: async () => {
      throw new Error("not used");
    },
    compactHistoryManual: async () => {
      throw new Error("llm unavailable");
    },
  };

  let synced = false;
  const options: AgentRuntimeOptions<undefined, TestState, never> = {
    config: undefined,
    llmTransport,
    toolExecutor: {
      execute: async () => {
        throw new Error("not used");
      },
    } as unknown as AgentRuntimeOptions<undefined, TestState, never>["toolExecutor"],
    createToolAgentState: () => ({ messages: [] }),
    appendToolResultMessage: (state) => state,
    extractAssistantText: () => undefined,
    syncSessionTranscript: async () => {
      synced = true;
      return transcriptDirPath;
    },
  };

  const runtime: CompactionRuntime<undefined, TestState, never> = {
    options,
    historyStore: history,
    compactionTextStore: "",
    pendingHistoryCompaction: undefined,
    completedManualHistoryCompactionResultStore: undefined,
    emitEvent: () => {},
    completeTurn: () => {},
    startToolAgentRoundAsync: () => {},
    startStreamingRound: async () => {},
    takeCompletedManualHistoryCompactionResult: () => undefined,
    isBusy: () => false,
    poll: async () => {},
    syncSessionTranscriptFromHistory: async (history) =>
      syncSessionTranscriptFromHistoryForTest(options, history ?? runtime.historyStore, (event) =>
        runtime.emitEvent(event as never),
      ),
  };

  await assert.rejects(() => compactHistoryImmediate(runtime), /llm unavailable/);
  assert.equal(synced, true);
});

function createNoopToolExecutor(): ToolExecutor<string> {
  return {
    toolDefinitionsJson: () => [],
    requestFromFunctionCall: async (name: string, args: string) => `${name}:${args}`,
    authorize: async () => ({ kind: "allowed" as const }),
    execute: async () => createToolExecutionTextOutput("ok"),
  } as unknown as ToolExecutor<string>;
}

test("pollPendingHistoryCompaction completes failed turns across all three streaming auto-compaction failure branches", async () => {
  const cases = [
    {
      name: "pending failure",
      initialCompactionText: "partial compaction stream",
      pendingPatch: {
        failure: "compactor rejected request",
        result: undefined,
        compactedHistory: undefined,
      },
      expectedError:
        "Context compaction failed: compactor rejected request | Original error: prompt too long",
      expectedCompactionsLength: 0,
      expectCompactionClearEvent: true,
    },
    {
      name: "missing compacted history",
      initialCompactionText: "partial compaction stream",
      pendingPatch: {
        failure: undefined,
        result: { droppedMessages: 2, beforeLength: 4, afterLength: 2 },
        compactedHistory: undefined,
      },
      expectedError:
        "Context compaction failed: no valid result was produced | Original error: prompt too long",
      expectedCompactionsLength: 0,
      expectCompactionClearEvent: true,
    },
    {
      name: "zero dropped messages without tool truncation",
      initialCompactionText: "",
      pendingPatch: {
        failure: undefined,
        result: {
          droppedMessages: 0,
          beforeLength: 2,
          afterLength: 2,
          summary: "stale prior summary",
        },
        compactedHistory: [
          { role: "user" as const, content: createLlmMessageContentFromText("hello") },
        ],
      },
      expectedError:
        "Context limit detected, but history cannot be compacted further. Original error: prompt too long",
      expectedCompactionsLength: 1,
      expectCompactionClearEvent: false,
    },
  ];

  for (const testCase of cases) {
    const events: RuntimeEvent<string>[] = [];
    const completedResults: RuntimeTurnResult<TestState, string>[] = [];
    const retryState: TestState = {
      messages: [{ role: "user", content: createLlmMessageContentFromText("hello") }],
    };
    const turn = createTurnContext<string>();
    turn.requestTrace.push({ round: 1 });

    const options: AgentRuntimeOptions<undefined, TestState, string> = {
      config: undefined,
      llmTransport: {
        startToolAgentRound: async () => {
          throw new Error("not used");
        },
        compactHistoryManual: async () => {
          throw new Error("not used");
        },
      },
      toolExecutor: createNoopToolExecutor(),
      createToolAgentState: () => ({ messages: [] }),
      appendToolResultMessage: (state) => state,
      extractAssistantText: () => undefined,
    };

    const runtime: CompactionRuntime<undefined, TestState, string> = {
      options,
      historyStore: [...retryState.messages],
      compactionTextStore: testCase.initialCompactionText,
      pendingHistoryCompaction: {
        kind: "auto-retry",
        pendingUserInput: "hello",
        retryState,
        turn,
        originalError: "prompt too long",
        toolTruncationApplied: false,
        resumeAsStreaming: true,
        streamingEmitBeginResponse: false,
        ...testCase.pendingPatch,
      },
      completedManualHistoryCompactionResultStore: undefined,
      emitEvent: (event) => {
        events.push(event);
      },
      completeTurn: (result) => {
        completedResults.push(result);
      },
      startToolAgentRoundAsync: () => {
        throw new Error("should not resume non-streaming round on failure");
      },
      startStreamingRound: async () => {
        throw new Error("should not resume streaming round on failure");
      },
      takeCompletedManualHistoryCompactionResult: () => undefined,
      isBusy: () => false,
      poll: async () => {},
      syncSessionTranscriptFromHistory: async () => undefined,
    };

    await pollPendingHistoryCompaction(runtime);

    assert.equal(runtime.pendingHistoryCompaction, undefined, testCase.name);
    assert.equal(runtime.compactionTextStore, "", testCase.name);
    assert.equal(completedResults.length, 1, testCase.name);
    const completed = completedResults[0];
    assert.equal(completed?.kind, "failed", testCase.name);
    if (completed?.kind === "failed") {
      assert.equal(completed.error, testCase.expectedError, testCase.name);
      assert.equal(completed.state, retryState, testCase.name);
      assert.deepEqual(completed.requestTrace, [{ round: 1 }], testCase.name);
      assert.equal(completed.compactions.length, testCase.expectedCompactionsLength, testCase.name);
    }
    assert.equal(
      events.some((event) => event.kind === "replace-pending-assistant"),
      false,
      testCase.name,
    );
    const compactionEvents = events.filter(
      (event) => event.kind === "update-pending-assistant-compaction",
    );
    if (testCase.expectCompactionClearEvent) {
      assert.deepEqual(
        compactionEvents,
        [{ kind: "update-pending-assistant-compaction", text: "" }],
        testCase.name,
      );
    } else {
      assert.deepEqual(compactionEvents, [], testCase.name);
    }
  }
});

test("streaming context overflow produces a failed turn result when auto-compaction throws", async () => {
  let transcriptSyncCount = 0;

  const transport: LlmTransport<undefined, TestState> = {
    async startToolAgentRound() {
      throw new Error("should use streaming");
    },
    async startToolAgentRoundStreaming(): Promise<StartedToolAgentRound<TestState>> {
      async function* overflowStream(): AsyncGenerator<LlmStreamEvent> {
        yield { kind: "assistant-chunk", text: "partial text before overflow" };
        yield {
          kind: "error",
          error: "context length exceeded",
          errorKind: "context-overflow",
        };
      }
      return {
        eventStream: overflowStream(),
        completion: Promise.resolve({
          kind: "failure",
          error: "context length exceeded",
          errorKind: "context-overflow",
          requestTrace: [{ round: 1 }],
        }),
      };
    },
    async compactHistoryManual(_config, _history, onChunk) {
      onChunk?.("Summarizing earlier turns...");
      throw new Error("compaction service unavailable");
    },
  };

  const runtime = new AgentRuntime<undefined, TestState, string>({
    config: undefined,
    llmTransport: transport,
    toolExecutor: createNoopToolExecutor(),
    createToolAgentState: (history, input) => ({
      messages: [...history, { role: "user", content: createLlmMessageContentFromText(input) }],
    }),
    appendToolResultMessage: (state) => state,
    extractAssistantText: () => undefined,
    syncSessionTranscript: async () => {
      transcriptSyncCount += 1;
      return "/tmp/spirit/transcripts/stream-compact-fail";
    },
  });

  await runtime.startUserTurnStreaming("continue work");
  const result = await runtime.waitForCompletedTurnResult();

  assert.equal(result.kind, "failed");
  if (result.kind === "failed") {
    assert.equal(
      result.error,
      "Context compaction failed: compaction service unavailable | Original error: context length exceeded",
    );
  }
  assert.equal(runtime.isBusy(), false);
  assert.equal(runtime.pendingUserTurn(), undefined);
  assert.equal(runtime.pendingAuxState(), undefined);
  assert.ok(transcriptSyncCount >= 2);

  const events = runtime.drainEvents();
  const clearCompactionIndex = events.findIndex(
    (event) => event.kind === "update-pending-assistant-compaction" && event.text === "",
  );
  const removePendingIndex = events.findIndex((event) => event.kind === "remove-pending-assistant");
  const completedIndex = events.findIndex((event) => event.kind === "assistant-response-completed");
  assert.ok(
    events.some(
      (event) =>
        event.kind === "update-pending-assistant-compaction" &&
        event.text.includes("Summarizing earlier turns"),
    ),
  );
  assert.ok(clearCompactionIndex >= 0);
  assert.ok(removePendingIndex > clearCompactionIndex);
  assert.ok(completedIndex > removePendingIndex);
  assert.equal(
    events.some(
      (event) => event.kind === "replace-pending-assistant" && event.text.trim().length > 0,
    ),
    false,
  );
});

test("streaming context overflow via completion failure produces a failed turn result when history cannot be compacted further", async () => {
  const transport: LlmTransport<undefined, TestState> = {
    async startToolAgentRound() {
      throw new Error("should use streaming");
    },
    async startToolAgentRoundStreaming(): Promise<StartedToolAgentRound<TestState>> {
      async function* emptyStream(): AsyncGenerator<LlmStreamEvent> {
        // Provider reports context overflow on completion rather than as a stream event.
      }
      return {
        eventStream: emptyStream(),
        completion: Promise.resolve({
          kind: "failure",
          error: "maximum context length reached",
          errorKind: "context-overflow",
          requestTrace: [{ round: 1, stage: "completion-overflow" }],
        }),
      };
    },
    async compactHistoryManual(_config, history) {
      return {
        droppedMessages: 0,
        beforeLength: history.length,
        afterLength: history.length,
      };
    },
  };

  const runtime = new AgentRuntime<undefined, TestState, string>({
    config: undefined,
    llmTransport: transport,
    toolExecutor: createNoopToolExecutor(),
    createToolAgentState: (history, input) => ({
      messages: [...history, { role: "user", content: createLlmMessageContentFromText(input) }],
    }),
    appendToolResultMessage: (state) => state,
    extractAssistantText: () => undefined,
  });

  await runtime.startUserTurnStreaming("still too big");
  const result = await runtime.waitForCompletedTurnResult();

  assert.equal(result.kind, "failed");
  if (result.kind === "failed") {
    assert.equal(
      result.error,
      "Context limit detected, but history cannot be compacted further. Original error: maximum context length reached",
    );
    assert.deepEqual(result.requestTrace, [{ round: 1, stage: "completion-overflow" }]);
    assert.equal(result.compactions.length, 1);
    assert.equal(result.compactions[0]?.droppedMessages, 0);
  }
  assert.equal(runtime.isBusy(), false);
  assert.equal(runtime.pendingUserTurn(), undefined);
  assert.equal(runtime.pendingAuxState(), undefined);

  const events = runtime.drainEvents();
  assert.ok(events.some((event) => event.kind === "remove-pending-assistant"));
  assert.ok(events.some((event) => event.kind === "assistant-response-completed"));
  assert.equal(
    events.some(
      (event) => event.kind === "replace-pending-assistant" && event.text.trim().length > 0,
    ),
    false,
  );
});

test("non-streaming auto-compaction failure clears pendingUserTurn and compaction aux state", async () => {
  const transport: LlmTransport<undefined, TestState> = {
    async startToolAgentRound() {
      return {
        kind: "failure",
        error: "context window exceeded",
        errorKind: "context-overflow",
        requestTrace: [{ round: 1 }],
      };
    },
    async compactHistoryManual(_config, _history, onChunk) {
      onChunk?.("Compacting...");
      throw new Error("compaction failed");
    },
  };

  const runtime = new AgentRuntime<undefined, TestState, string>({
    config: undefined,
    llmTransport: transport,
    toolExecutor: createNoopToolExecutor(),
    createToolAgentState: (history, input) => ({
      messages: [...history, { role: "user", content: createLlmMessageContentFromText(input) }],
    }),
    appendToolResultMessage: (state) => state,
    extractAssistantText: () => undefined,
  });

  const result = await runtime.submitUserTurn("non-streaming overflow");

  assert.equal(result.kind, "failed");
  if (result.kind === "failed") {
    assert.equal(
      result.error,
      "Context compaction failed: compaction failed | Original error: context window exceeded",
    );
  }
  assert.equal(runtime.isBusy(), false);
  assert.equal(runtime.pendingUserTurn(), undefined);
  assert.equal(runtime.pendingAuxState(), undefined);
});
