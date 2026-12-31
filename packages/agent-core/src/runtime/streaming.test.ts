import assert from "node:assert/strict";
import { test } from "vitest";

import { createToolExecutionTextOutput } from "../ports.js";
import type { StreamingToolPreviewStreamEvent } from "../provider-transport.js";
import { AgentRuntime } from "../runtime.js";
import {
  createScriptedRuntimeOptions,
  createScriptedStream,
  finalResponse,
  streamFromEvents,
  toolCalls,
} from "../test-support/scripted-runtime-harness.js";
import { STREAM_STALL_TIMEOUT_MS } from "./constants.js";

test.each(["", "recovered"])(
  "an empty final response gets one retry (retry text: %j)",
  async (retryText) => {
    let attempts = 0;
    const runtime = new AgentRuntime(
      createScriptedRuntimeOptions({
        async startToolAgentRoundStreaming(_config, state) {
          attempts += 1;
          const text = attempts === 2 ? retryText : "";
          const response = finalResponse(state, text);
          response.result.requestTrace.push({ round: attempts });
          return {
            eventStream: streamFromEvents(
              text ? [{ kind: "assistant-chunk", text }, { kind: "done" }] : [{ kind: "done" }],
            ),
            completion: Promise.resolve(response),
          };
        },
      }),
    );
    await runtime.startUserTurnStreaming("hello");
    const result = await runtime.waitForCompletedTurnResult();

    assert.equal(attempts, 2);
    assert.equal(runtime.isBusy(), false);
    assert.equal(runtime.pendingUserTurn(), undefined);
    assert.deepEqual(result.requestTrace, [{ round: 1 }, { round: 2 }]);
    if (retryText) {
      assert.equal(result.kind, "completed");
      assert.equal(result.assistantText, retryText);
    } else {
      assert.equal(result.kind, "failed");
      assert.match(result.error, /no usable assistant text/u);
    }
    assert.ok(runtime.drainEvents().some((event) => event.kind === "assistant-response-completed"));
  },
);

test("a slow first response is allowed, but a mid-stream stall cancels the request and retains partial text", async () => {
  const stream = createScriptedStream();
  const decisions: string[] = [];
  const options = createScriptedRuntimeOptions({ startToolAgentRoundStreaming: stream.start });
  options.observeStream = () => ({
    run: (action) => action(),
    enqueue() {},
    consume() {},
    close() {},
    check(reason) {
      decisions.push(reason);
    },
  });
  const runtime = new AgentRuntime(options);
  await runtime.startUserTurnStreaming("stream and stall");
  await runtime.poll();
  runtime.handleStreamStallTimeout(Date.now() + STREAM_STALL_TIMEOUT_MS + 60_000);
  assert.equal(runtime.isBusy(), true);
  assert.equal(stream.cancelled, false);

  await stream.send({ kind: "assistant-chunk", text: "partial answer" });
  await runtime.poll();
  runtime.handleStreamStallTimeout(Date.now() + 30_000);
  assert.equal(runtime.isBusy(), true);
  assert.equal(stream.cancelled, false);

  await stream.send({ kind: "assistant-chunk", text: " queued" });
  runtime.handleStreamStallTimeout(Date.now() + STREAM_STALL_TIMEOUT_MS + 1_000);
  assert.equal(runtime.isBusy(), true);
  await runtime.poll();
  runtime.handleStreamStallTimeout(Date.now() + STREAM_STALL_TIMEOUT_MS + 1_000);
  assert.deepEqual(decisions, [
    "awaiting-first-event",
    "within-limit",
    "pending-raw-events",
    "expired",
  ]);
  assert.equal(runtime.isBusy(), false);
  assert.equal(stream.cancelled, true);
  assert.equal(runtime.pendingUserTurn(), undefined);
  const events = runtime.drainEvents();
  assert.ok(
    events.some(
      (event) => event.kind === "assistant-chunk" && event.text.includes("[stream timeout]"),
    ),
  );
  assert.equal(events.filter((event) => event.kind === "assistant-response-completed").length, 1);
  const result = runtime.takeCompletedTurnResult();
  assert.equal(result?.kind, "failed");
  assert.match(result.error, /timed out/u);
});

test("a stall during thinking replaces the empty assistant response", async () => {
  const stream = createScriptedStream();
  const runtime = new AgentRuntime(
    createScriptedRuntimeOptions({ startToolAgentRoundStreaming: stream.start }),
  );
  await runtime.startUserTurnStreaming("think and stall");
  await stream.send({ kind: "thinking-chunk", text: "analyzing…" });
  await runtime.poll();

  runtime.handleStreamStallTimeout(Date.now() + STREAM_STALL_TIMEOUT_MS + 1_000);
  assert.equal(stream.cancelled, true);
  assert.ok(
    runtime
      .drainEvents()
      .some(
        (event) => event.kind === "replace-pending-assistant" && event.text.includes("timed out"),
      ),
  );
  assert.equal(runtime.takeCompletedTurnResult()?.kind, "failed");
});

test("thinking resumes after a provider tool finishes mid-answer", async () => {
  const stream = createScriptedStream();
  const runtime = new AgentRuntime(
    createScriptedRuntimeOptions({ startToolAgentRoundStreaming: stream.start }),
  );
  await runtime.startUserTurnStreaming("inspect");
  await stream.send({ kind: "assistant-chunk", text: "Checking sources." });
  await runtime.poll();
  assert.equal(runtime.pendingAuxState(), undefined);
  await stream.send({ kind: "provider-tool", id: "lookup", name: "lookup", phase: "done" });
  await runtime.poll();
  assert.equal(runtime.pendingAuxState()?.kind, "thinking");
  runtime.abort();
});

function findLastIndex<T>(items: readonly T[], predicate: (item: T) => boolean): number {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (predicate(items[i]!)) {
      return i;
    }
  }
  return -1;
}

test("burst thinking chunks drain via head-index queue, coalesce updates, and flush final text before finalization", async () => {
  const chunkCount = 2_500;
  const chunk = "plan ";
  const expectedThinking = chunk.repeat(chunkCount);
  const events: Parameters<typeof streamFromEvents>[0] = [];
  for (let i = 0; i < chunkCount; i += 1) {
    events.push({ kind: "thinking-chunk", text: chunk });
  }
  events.push({ kind: "assistant-chunk", text: "answer" }, { kind: "done" });

  const runtime = new AgentRuntime(
    createScriptedRuntimeOptions({
      async startToolAgentRoundStreaming(_config, state) {
        return {
          eventStream: streamFromEvents(events),
          completion: Promise.resolve(finalResponse(state, "answer")),
        };
      },
    }),
  );

  await runtime.startUserTurnStreaming("think a lot");
  const result = await runtime.waitForCompletedTurnResult();
  assert.equal(result.kind, "completed");

  const drained = runtime.drainEvents();
  const thinkingUpdates = drained.filter(
    (event) => event.kind === "update-pending-assistant-thinking",
  );
  const finalizedIndex = drained.findIndex(
    (event) => event.kind === "assistant-thinking-segment-finalized",
  );
  const lastThinkingUpdateIndex = findLastIndex(
    drained,
    (event) => event.kind === "update-pending-assistant-thinking",
  );

  assert.ok(thinkingUpdates.length >= 1 && thinkingUpdates.length < 50);
  assert.equal(thinkingUpdates[thinkingUpdates.length - 1]?.text, expectedThinking);
  assert.ok(finalizedIndex > lastThinkingUpdateIndex);
  const finalized = drained[finalizedIndex];
  assert.equal(finalized?.kind, "assistant-thinking-segment-finalized");
  if (finalized?.kind === "assistant-thinking-segment-finalized") {
    assert.equal(finalized.text, expectedThinking);
  }
});

test("coalesced thinking and tool previews flush before stream error and abort", async () => {
  const stream = createScriptedStream();
  const runtime = new AgentRuntime(
    createScriptedRuntimeOptions({ startToolAgentRoundStreaming: stream.start }),
  );
  await runtime.startUserTurnStreaming("partial then fail");
  await stream.send(
    { kind: "thinking-chunk", text: "first " },
    { kind: "thinking-chunk", text: "second" },
  );
  await runtime.poll();
  // Send additional chunks within the coalesce window, then error.
  await stream.send(
    { kind: "thinking-chunk", text: " third" },
    {
      kind: "streaming-tool-preview",
      toolCallId: "tc-err",
      toolName: "read_file",
      argumentsJson: '{"path":"a',
      done: false,
    } as StreamingToolPreviewStreamEvent,
    {
      kind: "streaming-tool-preview",
      toolCallId: "tc-err",
      toolName: "read_file",
      argumentsJson: '{"path":"abc',
      done: false,
    } as StreamingToolPreviewStreamEvent,
    { kind: "error", error: "upstream disconnect" },
  );
  await runtime.poll();

  const events = runtime.drainEvents();
  const thinkingTexts = events
    .filter((event) => event.kind === "update-pending-assistant-thinking")
    .map((event) => event.text);
  const previewArgs = events
    .filter((event) => event.kind === "streaming-tool-preview")
    .map((event) => event.argumentsJson);

  assert.equal(thinkingTexts[thinkingTexts.length - 1], "first second third");
  assert.equal(previewArgs[previewArgs.length - 1], '{"path":"abc');
  assert.equal(runtime.takeCompletedTurnResult()?.kind, "failed");
});

test("streaming-tool-preview respects done=false and only starts early execution on done=true", async () => {
  const stream = createScriptedStream();
  let round = 0;
  let firstState: Parameters<typeof toolCalls>[0] | undefined;
  const executed: string[] = [];

  const options = createScriptedRuntimeOptions({
    async startToolAgentRoundStreaming(_config, state) {
      round += 1;
      if (round === 1) {
        firstState = state;
        return stream.start();
      }
      return {
        eventStream: streamFromEvents([{ kind: "assistant-chunk", text: "ok" }, { kind: "done" }]),
        completion: Promise.resolve(finalResponse(state, "ok")),
      };
    },
  });
  options.toolExecutor.execute = async (request) => {
    executed.push(request.argumentsJson);
    return createToolExecutionTextOutput("ok");
  };

  const runtime = new AgentRuntime(options);
  await runtime.startUserTurnStreaming("stream tool with done flag");

  // Even a syntactically valid JSON payload must wait while `done: false`.
  await stream.send(
    {
      kind: "streaming-tool-preview",
      toolCallId: "tc-done",
      toolName: "read_file",
      argumentsJson: '{"path":"a.ts"}',
      done: false,
    } as StreamingToolPreviewStreamEvent,
    {
      kind: "streaming-tool-preview",
      toolCallId: "tc-done",
      toolName: "read_file",
      argumentsJson: '{"path":"b.ts"',
      done: false,
    } as StreamingToolPreviewStreamEvent,
  );
  await runtime.poll();
  assert.deepEqual(executed, []);

  // Once `done: true` arrives, final preview flushes before tool-call-started and early exec runs once.
  await stream.send({
    kind: "streaming-tool-preview",
    toolCallId: "tc-done",
    toolName: "read_file",
    argumentsJson: '{"path":"b.ts"}',
    done: true,
  } as StreamingToolPreviewStreamEvent);
  await runtime.poll();
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(executed, ['{"path":"b.ts"}']);
  stream.finish(
    toolCalls(firstState!, [
      { id: "tc-done", name: "read_file", argumentsJson: '{"path":"b.ts"}' },
    ]),
  );
  const result = await runtime.waitForCompletedTurnResult();
  assert.equal(result.kind, "completed");
  assert.deepEqual(executed, ['{"path":"b.ts"}']);

  const events = runtime.drainEvents();
  const finalPreviewIndex = findLastIndex(
    events,
    (event) => event.kind === "streaming-tool-preview" && event.argumentsJson === '{"path":"b.ts"}',
  );
  const startedIndex = events.findIndex((event) => event.kind === "tool-call-started");
  assert.ok(finalPreviewIndex >= 0);
  assert.ok(startedIndex > finalPreviewIndex);
});

test("legacy streaming-tool-preview without done flag ignores braces inside string literals until balanced", async () => {
  const stream = createScriptedStream();
  let round = 0;
  let firstState: Parameters<typeof toolCalls>[0] | undefined;
  const executed: string[] = [];

  const options = createScriptedRuntimeOptions({
    async startToolAgentRoundStreaming(_config, state) {
      round += 1;
      if (round === 1) {
        firstState = state;
        return stream.start();
      }
      return {
        eventStream: streamFromEvents([{ kind: "assistant-chunk", text: "ok" }, { kind: "done" }]),
        completion: Promise.resolve(finalResponse(state, "ok")),
      };
    },
  });
  options.toolExecutor.execute = async (request) => {
    executed.push(request.argumentsJson);
    return createToolExecutionTextOutput("ok");
  };

  const runtime = new AgentRuntime(options);
  await runtime.startUserTurnStreaming("legacy preview");

  // Trailing `}` is inside an unclosed JSON string literal; must not execute early.
  await stream.send({
    kind: "streaming-tool-preview",
    toolCallId: "tc-legacy",
    toolName: "read_file",
    argumentsJson: '{"code":"function f() { return 1; }',
  });
  await runtime.poll();
  assert.deepEqual(executed, []);

  const finalArgs = '{"code":"function f() { return 1; }"}';
  await stream.send({
    kind: "streaming-tool-preview",
    toolCallId: "tc-legacy",
    toolName: "read_file",
    argumentsJson: finalArgs,
  });
  await runtime.poll();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(executed, [finalArgs]);

  stream.finish(
    toolCalls(firstState!, [{ id: "tc-legacy", name: "read_file", argumentsJson: finalArgs }]),
  );
  assert.equal((await runtime.waitForCompletedTurnResult()).kind, "completed");
  assert.deepEqual(executed, [finalArgs]);
});

test("abort and replaceHistory do not emit post-terminal coalesced previews", async () => {
  const stream = createScriptedStream();
  const runtime = new AgentRuntime(
    createScriptedRuntimeOptions({ startToolAgentRoundStreaming: stream.start }),
  );
  await runtime.startUserTurnStreaming("abort mid-coalesce");
  await stream.send({ kind: "thinking-chunk", text: "initial " }, {
    kind: "streaming-tool-preview",
    toolCallId: "tc-abort",
    toolName: "read_file",
    argumentsJson: '{"path":"a',
    done: false,
  } as StreamingToolPreviewStreamEvent);
  await runtime.poll();
  runtime.drainEvents();

  // Queue another preview delta inside the coalesce window, then abort before flushing.
  await stream.send({
    kind: "streaming-tool-preview",
    toolCallId: "tc-abort",
    toolName: "read_file",
    argumentsJson: '{"path":"ab',
    done: false,
  } as StreamingToolPreviewStreamEvent);
  await runtime.poll();
  runtime.abort();

  const abortEvents = runtime.drainEvents();
  const terminalIndex = findLastIndex(
    abortEvents,
    (event) =>
      event.kind === "assistant-response-completed" || event.kind === "remove-pending-assistant",
  );
  assert.ok(terminalIndex >= 0);
  const postTerminalPreviews = abortEvents
    .slice(terminalIndex + 1)
    .filter(
      (event) =>
        event.kind === "streaming-tool-preview" ||
        event.kind === "update-pending-assistant-thinking",
    );
  assert.deepEqual(postTerminalPreviews, []);

  // Also verify replaceHistory discards buffered thinking without leaking preview events.
  const stream2 = createScriptedStream();
  const runtime2 = new AgentRuntime(
    createScriptedRuntimeOptions({ startToolAgentRoundStreaming: stream2.start }),
  );
  await runtime2.startUserTurnStreaming("reset mid-coalesce");
  await stream2.send({ kind: "thinking-chunk", text: "first" });
  await runtime2.poll();
  runtime2.drainEvents();
  await stream2.send({ kind: "thinking-chunk", text: " buffered" });
  await runtime2.poll();
  runtime2.replaceHistory([]);
  const resetEvents = runtime2.drainEvents();
  assert.equal(
    resetEvents.some((event) => event.kind === "update-pending-assistant-thinking"),
    false,
  );
});

test("streaming-tool-preview emits toolName updates even when argumentsJson is unchanged", async () => {
  const stream = createScriptedStream();
  const runtime = new AgentRuntime(
    createScriptedRuntimeOptions({ startToolAgentRoundStreaming: stream.start }),
  );
  await runtime.startUserTurnStreaming("tool rename");
  await stream.send({
    kind: "streaming-tool-preview",
    toolCallId: "tc-rename",
    toolName: "pending_tool",
    argumentsJson: "{}",
    done: false,
  } as StreamingToolPreviewStreamEvent);
  await runtime.poll();
  await stream.send({
    kind: "streaming-tool-preview",
    toolCallId: "tc-rename",
    toolName: "ls",
    argumentsJson: "{}",
    done: true,
  } as StreamingToolPreviewStreamEvent);
  await runtime.poll();

  const previews = runtime.drainEvents().filter((event) => event.kind === "streaming-tool-preview");
  assert.deepEqual(
    previews.map((event) => ({ toolName: event.toolName, argumentsJson: event.argumentsJson })),
    [
      { toolName: "pending_tool", argumentsJson: "{}" },
      { toolName: "ls", argumentsJson: "{}" },
    ],
  );
  runtime.abort();
});

test("coalesced thinking and tool previews flush automatically across stream pauses", async () => {
  const stream = createScriptedStream();
  const runtime = new AgentRuntime(
    createScriptedRuntimeOptions({ startToolAgentRoundStreaming: stream.start }),
  );
  await runtime.startUserTurnStreaming("burst then pause");

  // Emit initial thinking chunk, then buffer a second chunk inside the coalesce window.
  await stream.send({ kind: "thinking-chunk", text: "step 1" });
  await runtime.poll();
  const initialThinking = runtime
    .drainEvents()
    .filter((event) => event.kind === "update-pending-assistant-thinking");
  assert.deepEqual(
    initialThinking.map((event) => event.text),
    ["step 1"],
  );

  await stream.send({ kind: "thinking-chunk", text: " + step 2" });
  await runtime.poll();
  assert.deepEqual(
    runtime.drainEvents().filter((event) => event.kind === "update-pending-assistant-thinking"),
    [],
  );

  // Without further stream events or poll() calls, the timer flushes buffered thinking after the pause.
  await new Promise((resolve) => setTimeout(resolve, 60));
  const flushedThinking = runtime
    .drainEvents()
    .filter((event) => event.kind === "update-pending-assistant-thinking");
  assert.deepEqual(
    flushedThinking.map((event) => event.text),
    ["step 1 + step 2"],
  );

  // Repeat for streaming-tool-preview: initial preview emits immediately, second delta buffers, then flushes on pause.
  await stream.send({
    kind: "streaming-tool-preview",
    toolCallId: "tc-pause",
    toolName: "read_file",
    argumentsJson: '{"path":"a',
    done: false,
  } as StreamingToolPreviewStreamEvent);
  await runtime.poll();
  const initialPreview = runtime
    .drainEvents()
    .filter((event) => event.kind === "streaming-tool-preview");
  assert.deepEqual(
    initialPreview.map((event) => event.argumentsJson),
    ['{"path":"a'],
  );

  await stream.send({
    kind: "streaming-tool-preview",
    toolCallId: "tc-pause",
    toolName: "read_file",
    argumentsJson: '{"path":"abc',
    done: false,
  } as StreamingToolPreviewStreamEvent);
  await runtime.poll();
  assert.deepEqual(
    runtime.drainEvents().filter((event) => event.kind === "streaming-tool-preview"),
    [],
  );

  await new Promise((resolve) => setTimeout(resolve, 60));
  const flushedPreview = runtime
    .drainEvents()
    .filter((event) => event.kind === "streaming-tool-preview");
  assert.deepEqual(
    flushedPreview.map((event) => event.argumentsJson),
    ['{"path":"abc'],
  );

  runtime.abort();
});
