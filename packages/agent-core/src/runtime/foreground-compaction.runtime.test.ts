import assert from "node:assert/strict";
import { test } from "vitest";

import { wrapCompactSummaryBlock } from "../llm-context-block.js";
import {
  createLlmMessageContentFromText,
  llmMessageTextContent,
  type LlmMessage,
  type ToolAgentRoundCompletion,
} from "../ports.js";
import { AgentRuntime } from "../runtime.js";
import {
  createScriptedRuntimeOptions,
  finalResponse,
  streamFromEvents,
  toolCalls,
} from "../test-support/scripted-runtime-harness.js";
import {
  finalAssistantHistoryMessageFromState,
  truncateHistoryForForegroundCompaction,
} from "../tool-agent.js";
import { rebuildToolAgentStateAfterForegroundCompaction } from "../tool-agent-helpers.js";
import type { SessionTranscriptMessage } from "../transcript.js";

const overflow = {
  kind: "failure",
  error: "context length exceeded",
  errorKind: "context-overflow",
  requestTrace: [{ round: 1 }],
} satisfies ToolAgentRoundCompletion;

const highUsage = { inputTokens: 900, outputTokens: 1, totalTokens: 901 };

function summarize(history: LlmMessage[]) {
  const beforeLength = history.length;
  history.splice(0, beforeLength, {
    role: "user",
    content: createLlmMessageContentFromText(wrapCompactSummaryBlock("Previous work")),
  });
  return { beforeLength, afterLength: 1, droppedMessages: beforeLength - 1 };
}

test("skipped manual compaction does not finalize an existing summary again", async () => {
  const options = createScriptedRuntimeOptions({
    async compactForeground() {
      return { beforeLength: 1, afterLength: 1, droppedMessages: 0 };
    },
  });
  const runtime = new AgentRuntime(options, [
    { role: "user", content: createLlmMessageContentFromText(wrapCompactSummaryBlock("Earlier")) },
  ]);
  assert.equal((await runtime.runForegroundCompaction()).summary, undefined);
  assert.ok(
    !runtime.drainEvents().some((event) => event.kind === "update-pending-assistant-compaction"),
  );
});

test.each(["threshold", "overflow"])(
  "MCP examples survive %s compaction until the first tool batch completes",
  async (trigger) => {
    const example = [
      { role: "user", content: "Example question" },
      { role: "assistant", content: "Example answer" },
    ];
    const expected = [
      ...example,
      { role: "user", content: trigger === "threshold" ? "Ask" : "Example question" },
    ];
    const prompt = trigger === "threshold" ? expected : example;
    let requests = 0;
    const prefixes: string[][] = [];
    const options = createScriptedRuntimeOptions({
      async startToolAgentRound(_, state) {
        requests++;
        if (requests === 1) {
          const ready = finalResponse(state, "Ready");
          if (trigger === "threshold") ready.result.usage = highUsage;
          return ready;
        }
        if (trigger === "overflow" && requests === 2) return overflow;
        if (prefixes.length === 1) {
          assert.deepEqual(state.messages.slice(-3), expected);
          const read = toolCalls(state, [{ id: "read", name: "read_file", argumentsJson: "{}" }]);
          read.result.usage = highUsage;
          return read;
        }
        return finalResponse(state, "Done");
      },
      async compactForeground(_, history) {
        prefixes.push(history.map((message) => message.role));
        return summarize(history);
      },
    });
    options.toolExecutor.getMcpPrompt = async () => ({ messages: prompt });
    options.rebuildRetryStateAfterForegroundCompaction = (history, _, retryState) =>
      rebuildToolAgentStateAfterForegroundCompaction({ history, retryState, model: "test" });
    const runtime = new AgentRuntime({ ...options, contextLength: 1000 });
    await runtime.submitUserTurn("Start");
    if (trigger === "threshold") {
      await runtime.startApplyMcpPrompt("test", "example");
      assert.equal((await runtime.waitForCompletedTurnResult()).kind, "completed");
    } else {
      assert.equal((await runtime.applyMcpPrompt("test", "example")).result.kind, "completed");
    }
    assert.deepEqual(prefixes, [
      ["user", "assistant"],
      ["user", "user", "assistant", "user", "assistant", "tool"],
    ]);
  },
);

test("an overflow after threshold compaction keeps the full MCP prompt out of both summaries", async () => {
  const prefixes: number[] = [];
  let attempts = 0;
  const options = createScriptedRuntimeOptions({
    async startToolAgentRound(_, state) {
      attempts++;
      if (attempts > 2) return overflow;
      const response = finalResponse(state, attempts === 1 ? "" : "Ready");
      if (attempts === 1) response.result.usage = highUsage;
      return response;
    },
    async compactForeground(_, history) {
      prefixes.push(history.length);
      if (history.length === 1) return { beforeLength: 1, afterLength: 1, droppedMessages: 0 };
      return summarize(history);
    },
  });
  options.toolExecutor.getMcpPrompt = async () => ({
    messages: [
      { role: "user", content: "Example" },
      { role: "assistant", content: "Answer" },
    ],
  });
  const runtime = new AgentRuntime({ ...options, contextLength: 1000 });
  assert.equal((await runtime.submitUserTurn("Start")).kind, "completed");
  const { result } = await runtime.applyMcpPrompt("test", "example", undefined, "Ask");
  assert.equal(result.kind, "failed");
  assert.deepEqual(prefixes, [2, 1]);
  assert.deepEqual(
    runtime.history().map((message) => message.role),
    ["user", "user", "assistant", "user"],
  );
});

test.each([true, false])(
  "overflow during an empty response retry retains provider tools and the retry limit (streaming %s)",
  async (streaming) => {
    const providerTools = [{ type: "provider-tool", id: "lookup", name: "lookup", status: "done" }];
    const empty = { role: "assistant", content: "", providerTools };
    let attempts = 0;
    const options = createScriptedRuntimeOptions({
      async startToolAgentRound(_, state) {
        attempts++;
        if (attempts === 1) {
          const response = finalResponse(state, "");
          response.result.state.messages.splice(-1, 1, empty);
          response.result.usage = highUsage;
          return response;
        }
        assert.deepEqual(state.messages.at(-1), empty);
        if (attempts === 2) return overflow;
        return finalResponse(state, "");
      },
      async compactForeground(_, history) {
        assert.equal(attempts, 2);
        return summarize(history);
      },
    });
    options.finalAssistantHistoryMessageFromState = finalAssistantHistoryMessageFromState;
    options.rebuildRetryStateAfterForegroundCompaction = (history, _, retryState) =>
      rebuildToolAgentStateAfterForegroundCompaction({ history, retryState, model: "test" });
    const runtime = new AgentRuntime({ ...options, contextLength: 1000 }, [
      { role: "user", content: createLlmMessageContentFromText("Start") },
      { role: "assistant", content: createLlmMessageContentFromText("Ready") },
    ]);
    if (streaming) await runtime.startUserTurnStreaming("Continue");
    else await runtime.startUserTurn("Continue");
    const result = await runtime.waitForCompletedTurnResult();
    assert.equal(result.kind, "failed");
    assert.match(result.error, /no usable assistant text/);
    assert.equal(attempts, 3);
    assert.equal(result.compactions.length, 1);
    assert.deepEqual(
      runtime.history().map((message) => message.role),
      ["user", "user"],
    );
  },
);

test("a context retry after approval archives the full tool output and sends an excerpt to compaction", async () => {
  const output = "x".repeat(40_000);
  const archivePath = "/sessions/test/tool-outputs/read.txt";
  const transcriptDir = "/sessions/test/transcript";
  const summary = wrapCompactSummaryBlock("compact summary");
  const read = { id: "read", name: "read_file", argumentsJson: '{"path":"README.md"}' };
  const history: LlmMessage[] = [
    { role: "user", content: createLlmMessageContentFromText("inspect") },
    { role: "assistant", content: [], toolCalls: [read] },
    { role: "tool", toolCallId: read.id, content: createLlmMessageContentFromText(output) },
  ];
  let transcript: SessionTranscriptMessage[] = [];
  let archived: string | undefined;
  let round = 0;
  const options = createScriptedRuntimeOptions({
    async startToolAgentRound(_config, state) {
      round += 1;
      if (round === 1) {
        return toolCalls(state, [
          { id: "remove", name: "delete_file", argumentsJson: '{"path":"old.md"}' },
        ]);
      }
      if (round === 2) return overflow;
      return finalResponse(state, "done");
    },
    async compactForeground(_config, messages, _onChunk, context) {
      assert.equal(context?.transcriptDirPath, transcriptDir);
      assert.deepEqual(
        transcript.flatMap((message) => message.toolCalls ?? []).map((call) => call.id),
        ["read", "remove"],
      );
      const excerpt = llmMessageTextContent(messages[2]!.content);
      assert.ok(excerpt.includes(archivePath));
      assert.ok(excerpt.length < output.length);
      const beforeLength = messages.length;
      messages.splice(0, beforeLength, {
        role: "system",
        content: createLlmMessageContentFromText(summary),
      });
      return { droppedMessages: beforeLength - 1, beforeLength, afterLength: 1 };
    },
  });
  options.syncSessionTranscript = async ({ messages }) => {
    transcript = messages;
    return transcriptDir;
  };
  options.truncateHistoryForForegroundCompaction = truncateHistoryForForegroundCompaction;
  options.persistToolOutputArchive = async ({ toolCallId, content }) => {
    if (toolCallId !== read.id) return undefined;
    archived = content;
    return archivePath;
  };
  const runtime = new AgentRuntime(options, history);
  assert.equal((await runtime.submitUserTurn("remove old file")).kind, "requires-approval");
  const result = await runtime.resumePendingApproval({ kind: "allow" });
  assert.equal(result.kind, "completed");
  assert.equal(archived, output);
  assert.equal(result.compactions[0]?.transcriptDirPath, transcriptDir);
  assert.equal(result.compactions[0]?.summary, "compact summary");
  assert.equal(llmMessageTextContent(runtime.history()[0]!.content), summary);
});

test("manual compaction reports transcript sync failures and continues without a transcript path", async () => {
  const options = createScriptedRuntimeOptions({
    async compactForeground(_config, history, _onChunk, context) {
      assert.equal(context?.transcriptDirPath, undefined);
      return { droppedMessages: 0, beforeLength: history.length, afterLength: history.length };
    },
  });
  options.syncSessionTranscript = async () => {
    throw new Error("disk full");
  };
  const runtime = new AgentRuntime(options, [
    { role: "user", content: createLlmMessageContentFromText("hello") },
  ]);
  assert.equal((await runtime.runForegroundCompaction()).transcriptDirPath, undefined);
  const failure = runtime
    .drainEvents()
    .find((event) => event.kind === "session-transcript-sync-failed");
  assert.match(failure?.error ?? "", /disk full/);
});

test("manual compaction syncs the transcript before a failed model request", async () => {
  const transcriptDirPath = "/sessions/test/transcript";
  const options = createScriptedRuntimeOptions({
    async compactForeground(_config, _history, _onChunk, context) {
      assert.equal(context?.transcriptDirPath, transcriptDirPath);
      throw new Error("model unavailable");
    },
  });
  options.syncSessionTranscript = async () => transcriptDirPath;
  const history: LlmMessage[] = [
    { role: "user", content: createLlmMessageContentFromText("hello") },
  ];
  const runtime = new AgentRuntime(options, history);
  await assert.rejects(runtime.runForegroundCompaction(), /model unavailable/);
  assert.deepEqual(runtime.history(), history);
});

test("streaming overflow clears partial compaction progress before ending a failed turn", async () => {
  const options = createScriptedRuntimeOptions({
    async startToolAgentRoundStreaming() {
      return {
        eventStream: streamFromEvents([
          { kind: "assistant-chunk", text: "partial text before overflow" },
          { kind: "error", error: overflow.error, errorKind: overflow.errorKind },
        ]),
        completion: Promise.resolve(overflow),
      };
    },
    async compactForeground(_config, _history, onChunk) {
      onChunk?.("Summarizing earlier turns…");
      throw new Error("compaction service unavailable");
    },
  });
  const runtime = new AgentRuntime(options);
  await runtime.startUserTurnStreaming("continue work");
  const result = await runtime.waitForCompletedTurnResult();
  assert.equal(result.kind, "failed");
  assert.match(result.error, /compaction service unavailable/);
  assert.ok(result.error.includes(overflow.error));
  assert.equal(result.compactions.length, 0);
  assert.equal(runtime.isBusy(), false);
  assert.equal(runtime.pendingUserTurn(), undefined);
  assert.equal(runtime.pendingAuxState(), undefined);

  const events = runtime.drainEvents();
  const clear = events.findIndex(
    (event) => event.kind === "update-pending-assistant-compaction" && event.text === "",
  );
  const remove = events.findIndex((event) => event.kind === "remove-pending-assistant");
  const completed = events.findIndex((event) => event.kind === "assistant-response-completed");
  assert.ok(
    events.some(
      (event) =>
        event.kind === "update-pending-assistant-compaction" &&
        event.text.includes("Summarizing earlier turns"),
    ),
  );
  assert.ok(clear >= 0 && remove > clear && completed > remove);
  assert.ok(
    !events.some((event) => event.kind === "replace-pending-assistant" && event.text.trim()),
  );
});

test("overflow reported at stream completion ends the turn when compaction makes no progress", async () => {
  const options = createScriptedRuntimeOptions({
    async startToolAgentRoundStreaming() {
      return { eventStream: streamFromEvents([]), completion: Promise.resolve(overflow) };
    },
    async compactForeground(_config, history) {
      return { droppedMessages: 0, beforeLength: history.length, afterLength: history.length };
    },
  });
  const runtime = new AgentRuntime(options);
  await runtime.startUserTurnStreaming("still too big");
  const result = await runtime.waitForCompletedTurnResult();
  assert.equal(result.kind, "failed");
  assert.ok(result.error.includes(overflow.error));
  assert.deepEqual(result.requestTrace, overflow.requestTrace);
  assert.deepEqual(
    result.compactions.map((entry) => entry.droppedMessages),
    [0],
  );
  assert.equal(runtime.isBusy(), false);
  assert.equal(runtime.pendingUserTurn(), undefined);
  assert.equal(runtime.pendingAuxState(), undefined);
  const events = runtime.drainEvents();
  assert.ok(events.some((event) => event.kind === "remove-pending-assistant"));
  assert.ok(events.some((event) => event.kind === "assistant-response-completed"));
  assert.ok(
    !events.some((event) => event.kind === "replace-pending-assistant" && event.text.trim()),
  );
});

test("non-streaming auto-compaction failure clears the pending turn and compaction progress", async () => {
  const runtime = new AgentRuntime(
    createScriptedRuntimeOptions({
      startToolAgentRound: async () => overflow,
      async compactForeground(_config, _history, onChunk) {
        onChunk?.("Compacting…");
        throw new Error("model unavailable");
      },
    }),
  );
  const result = await runtime.submitUserTurn("continue work");
  assert.equal(result.kind, "failed");
  assert.match(result.error, /model unavailable/);
  assert.ok(result.error.includes(overflow.error));
  assert.equal(runtime.isBusy(), false);
  assert.equal(runtime.pendingUserTurn(), undefined);
  assert.equal(runtime.pendingAuxState(), undefined);
});

test("missing usage waits for overflow and retries only once even if the retry overflows", async () => {
  let calls = 0;
  let attempts = 0;
  const options = createScriptedRuntimeOptions({
    async startToolAgentRound(_, state) {
      calls++;
      if (calls === 1) return finalResponse(state, "Ready.");
      return overflow;
    },
    async compactForeground(_, history) {
      attempts++;
      const beforeLength = history.length;
      history.splice(0, beforeLength, {
        role: "user",
        content: createLlmMessageContentFromText(wrapCompactSummaryBlock("Ready")),
      });
      return { beforeLength, afterLength: 1, droppedMessages: beforeLength - 1 };
    },
  });
  const runtime = new AgentRuntime({ ...options, contextLength: 1000 });
  await runtime.submitUserTurn("Start");
  const result = await runtime.submitUserTurn("Continue");
  assert.equal(result.kind, "failed");
  assert.equal(calls, 3);
  assert.equal(attempts, 1);
});

test("failed foreground sampling leaves even oversized tool results untouched", async () => {
  const options = createScriptedRuntimeOptions({
    async compactForeground(_, history) {
      assert.ok(llmMessageTextContent(history[0]!.content).length < 65536);
      throw new Error("Invalid summary");
    },
  });
  const output = "x".repeat(65536);
  const runtime = new AgentRuntime({ ...options, truncateHistoryForForegroundCompaction }, [
    { role: "tool", toolCallId: "call", content: createLlmMessageContentFromText(output) },
  ]);
  await assert.rejects(runtime.runForegroundCompaction(), /Invalid summary/);
  assert.equal(llmMessageTextContent(runtime.history()[0]!.content), output);
});
