import assert from "node:assert/strict";
import { ReadableStream, type ReadableStreamDefaultController } from "node:stream/web";
import { describe, expect, it } from "vitest";

import {
  createLlmMessageContentFromText,
  createToolExecutionTextOutput,
  llmMessageTextContent,
  type LlmMessage,
  type LlmStreamEvent,
  type ToolAgentRoundCompletion,
} from "../ports.js";
import { AgentRuntime } from "../runtime.js";
import { MemoryBackgroundTaskStore } from "../test-support/memory-background-task-store.js";
import {
  createDeferred,
  createScriptedRuntimeOptions,
  createScriptedStream,
  finalResponse,
  toolCalls,
  type ScriptedState,
} from "../test-support/scripted-runtime-harness.js";
import { STREAM_EVENT_BUDGET_PER_POLL } from "./constants.js";
import {
  MISSING_TOOL_RESULT_PLACEHOLDER,
  hasUnansweredAssistantToolCalls,
  repairMissingToolResultsInHistory,
} from "./helpers.js";
import { SessionTaskManager } from "./session-tasks.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("event-driven wait loops and cached contexts (CORE-06)", () => {
  it("completes a delayed turn without busy-spinning poll()", async () => {
    let pollCalls = 0;
    const runtime = new AgentRuntime(
      createScriptedRuntimeOptions({
        async startToolAgentRound(_config, state) {
          await sleep(40);
          return finalResponse(state, "delayed-ok");
        },
      }),
    );
    const origPoll = runtime.poll.bind(runtime);
    runtime.poll = async (options) => {
      pollCalls += 1;
      return origPoll(options);
    };

    const result = await runtime.submitUserTurn("hello");
    assert.equal(result.kind, "completed");
    assert.equal(result.assistantText, "delayed-ok");
    expect(pollCalls).toBeLessThanOrEqual(5);
  });

  it("wakes immediately when abort() interrupts a parked turn waiter", async () => {
    const never = createDeferred<ToolAgentRoundCompletion<ScriptedState>>();
    const runtime = new AgentRuntime(
      createScriptedRuntimeOptions({
        startToolAgentRound: () => never.promise,
      }),
    );

    const waiting = runtime.submitUserTurn("hang");
    await sleep(15);
    runtime.abort();
    await expect(waiting).rejects.toThrow("runtime went idle before producing a result.");
  });

  it("wakes immediately when non-streaming transport rejects", async () => {
    const runtime = new AgentRuntime(
      createScriptedRuntimeOptions({
        async startToolAgentRound() {
          await sleep(15);
          throw new Error("transport exploded");
        },
      }),
    );

    const result = await runtime.submitUserTurn("fail");
    assert.equal(result.kind, "failed");
    assert.match(result.error, /transport exploded/);
  });

  it.each(["completion-first", "stream-first"] as const)(
    "handles streaming completion and stream end races (%s) with more than one poll budget of chunks",
    async (order) => {
      const chunkCount = STREAM_EVENT_BUDGET_PER_POLL + 35;
      const chunks: LlmStreamEvent[] = Array.from({ length: chunkCount }, (_, index) => ({
        kind: "assistant-chunk",
        text: `${index},`,
      }));
      const expectedText = chunks
        .map((event) => (event.kind === "assistant-chunk" ? event.text : ""))
        .join("");

      let controller!: ReadableStreamDefaultController<LlmStreamEvent>;
      let closed = false;
      const closeStream = (): void => {
        if (!closed) {
          closed = true;
          controller.close();
        }
      };
      const eventStream = new ReadableStream<LlmStreamEvent>({
        start(sink) {
          controller = sink;
        },
      });
      const completion = createDeferred<ToolAgentRoundCompletion<ScriptedState>>();
      let capturedState!: ScriptedState;
      const runtime = new AgentRuntime(
        createScriptedRuntimeOptions({
          async startToolAgentRoundStreaming(_config, state) {
            capturedState = state;
            return {
              eventStream,
              completion: completion.promise,
              cancel: closeStream,
            };
          },
        }),
      );

      await runtime.startUserTurnStreaming("stream many chunks");
      const waiting = runtime.waitForCompletedTurnResult();

      await sleep(10);
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }

      if (order === "completion-first") {
        // Resolve completion while the stream is still open so the waiter parks on !streamConsumerFinished.
        completion.resolve(finalResponse(capturedState, expectedText));
        await sleep(15);
        controller.enqueue({ kind: "done" });
        closeStream();
      } else {
        controller.enqueue({ kind: "done" });
        closeStream();
        await sleep(15);
        completion.resolve(finalResponse(capturedState, expectedText));
      }

      const result = await waiting;
      assert.equal(result.kind, "completed");
      assert.equal(result.assistantText, expectedText);
    },
  );

  it.each([
    { label: "allow", decision: { kind: "allow" as const }, remember: false, asyncArchive: false },
    {
      label: "allow+remember",
      decision: { kind: "allow" as const, remember: "session" as const },
      remember: true,
      asyncArchive: false,
    },
    {
      label: "allow+asyncArchive",
      decision: { kind: "allow" as const },
      remember: false,
      asyncArchive: true,
    },
    { label: "deny", decision: { kind: "deny" as const }, remember: false, asyncArchive: false },
    {
      label: "guidance",
      decision: { kind: "guidance" as const, userMessage: "skip deletion instead" },
      remember: false,
      asyncArchive: false,
    },
  ])(
    "keeps a parked streaming turn waiter alive across async approval continuation ($label)",
    async ({ decision, remember, asyncArchive }) => {
      let round = 0;
      const options = createScriptedRuntimeOptions({
        async startToolAgentRoundStreaming(_config, state) {
          round += 1;
          const stream = createScriptedStream();
          const started = await stream.start();
          if (round === 1) {
            setTimeout(() => {
              void stream.finish(
                toolCalls(state, [
                  {
                    id: "del_1",
                    name: "delete_file",
                    argumentsJson: '{"path":"old.txt"}',
                  },
                ]),
              );
            }, 10);
            return started;
          }
          setTimeout(() => {
            void stream.send({ kind: "assistant-chunk", text: "after-approval" }, { kind: "done" });
            void stream.finish(finalResponse(state, "after-approval"));
          }, 10);
          return started;
        },
      });
      if (remember) {
        options.toolExecutor.authorize = async () => ({
          kind: "need-approval",
          approval: { kind: "delete_file", path: "old.txt" },
          rememberTarget: { kind: "read_file", path: "old.txt" },
        });
        options.toolExecutor.rememberApproval = async () => {
          await sleep(15);
        };
      }
      if (asyncArchive) {
        options.toolExecutor.execute = async () =>
          createToolExecutionTextOutput("x".repeat(40_000));
        options.persistToolOutputArchive = async () => {
          await sleep(15);
          return "/archive/del_1.txt";
        };
      }

      const runtime = new AgentRuntime(options);
      await runtime.startUserTurnStreaming("delete old file");
      const waiting = runtime.waitForCompletedTurnResult();

      for (let i = 0; i < 40 && !runtime.hasPendingApproval(); i += 1) {
        await sleep(5);
      }
      assert.equal(runtime.hasPendingApproval(), true);

      await runtime.continuePendingApproval(decision);
      const result = await waiting;
      assert.equal(result.kind, "completed");
      assert.equal(result.assistantText, "after-approval");
    },
  );

  it("handles abort() during an in-flight approval continuation and preserves manual guidance/deny", async () => {
    const rememberGate = createDeferred<void>();
    const options = createScriptedRuntimeOptions({
      async startToolAgentRoundStreaming(_config, state) {
        const stream = createScriptedStream();
        const started = await stream.start();
        setTimeout(() => {
          void stream.finish(
            toolCalls(state, [
              { id: "del_abort", name: "delete_file", argumentsJson: '{"path":"old.txt"}' },
            ]),
          );
        }, 10);
        return started;
      },
      async startToolAgentRound(_config, state) {
        await sleep(10);
        return finalResponse(state, "manual-guidance-ok");
      },
    });
    options.toolExecutor.authorize = async (request) =>
      request.name === "delete_file"
        ? {
            kind: "need-approval",
            approval: { kind: "delete_file", path: "old.txt" },
            rememberTarget: { kind: "read_file", path: "old.txt" },
          }
        : { kind: "allowed" };
    options.toolExecutor.rememberApproval = () => rememberGate.promise;

    const runtime = new AgentRuntime(options);
    await runtime.startUserTurnStreaming("delete old file");
    const waiting = runtime.waitForCompletedTurnResult();
    for (let i = 0; i < 40 && !runtime.hasPendingApproval(); i += 1) {
      await sleep(5);
    }
    assert.equal(runtime.hasPendingApproval(), true);

    const continuing = runtime.continuePendingApproval({ kind: "allow", remember: "session" });
    await sleep(10);
    assert.equal(runtime.isBusy(), true);
    runtime.abort();
    assert.equal(runtime.isBusy(), false);
    await expect(waiting).rejects.toThrow("runtime went idle before producing a result.");
    rememberGate.resolve();
    await continuing.catch(() => {});
    runtime.abort();

    // Manual approval deny stays idle, and manual approval guidance can start a user turn.
    const manualDenyStart = await runtime.startManualToolCommand("delete demo");
    assert.equal(manualDenyStart.kind, "requires-approval");
    await runtime.continuePendingApproval({ kind: "deny" }, manualDenyStart.approval.requestId);
    assert.equal(runtime.isBusy(), false);

    const manualGuidanceStart = await runtime.startManualToolCommand("delete demo");
    assert.equal(manualGuidanceStart.kind, "requires-approval");
    await runtime.continuePendingApproval(
      { kind: "guidance", userMessage: "explain instead" },
      manualGuidanceStart.approval.requestId,
    );
    const guidanceTurn = await runtime.waitForCompletedTurnResult();
    assert.equal(guidanceTurn.kind, "completed");
    assert.equal(guidanceTurn.assistantText, "manual-guidance-ok");
  });

  it("does not livelock when another waiter's completed result store is left unconsumed", async () => {
    const options = createScriptedRuntimeOptions({
      async startToolAgentRound(_config, state) {
        await sleep(15);
        return finalResponse(state, "turn-ok");
      },
      async compactHistory(_config, history) {
        await sleep(15);
        return { droppedMessages: 0, beforeLength: history.length, afterLength: history.length };
      },
    });
    options.toolExecutor.execute = async (request) => {
      await sleep(15);
      return createToolExecutionTextOutput(`done:${request.name}`);
    };
    const runtime = new AgentRuntime(options);

    // Leave completedTurnResultStore unconsumed after a streaming turn finishes via poll().
    await runtime.startUserTurnStreaming("first");
    for (let i = 0; i < 40 && runtime.isBusy(); i += 1) {
      await runtime.poll();
      await sleep(5);
    }
    assert.equal(runtime.isBusy(), false);

    // Manual compaction and manual background tool waiters must still park cleanly and complete.
    const compacted = await runtime.runForegroundCompaction();
    assert.equal(compacted.droppedMessages, 0);

    const manual = await runtime.executeManualToolCommand("search runtime parity");
    assert.equal(manual.kind, "completed");

    // Leave completedManualResult unconsumed via continuePendingApproval, then run submitUserTurn.
    const approvalStart = await runtime.startManualToolCommand("delete demo");
    assert.equal(approvalStart.kind, "requires-approval");
    await runtime.continuePendingApproval({ kind: "allow" }, approvalStart.approval.requestId);
    const turn = await runtime.submitUserTurn("second");
    assert.equal(turn.kind, "completed");
    assert.equal(turn.assistantText, "turn-ok");
  });

  it("wakes parked manual compaction waiter on abort and on error", async () => {
    const never = createDeferred<{
      droppedMessages: number;
      beforeLength: number;
      afterLength: number;
    }>();
    const runtimeAbort = new AgentRuntime(
      createScriptedRuntimeOptions({
        compactHistory: () => never.promise,
      }),
      [{ role: "user", content: createLlmMessageContentFromText("hello") }],
    );

    const compacting = runtimeAbort.runForegroundCompaction();
    await sleep(15);
    runtimeAbort.abort();
    await expect(compacting).rejects.toThrow(
      "runtime went idle before producing a manual compaction result.",
    );

    const runtimeFail = new AgentRuntime(
      createScriptedRuntimeOptions({
        async compactHistory() {
          await sleep(15);
          throw new Error("compaction boom");
        },
      }),
      [{ role: "user", content: createLlmMessageContentFromText("hello") }],
    );
    await expect(runtimeFail.runForegroundCompaction()).rejects.toThrow(/compaction boom/);
  });

  it("wakes parked manual background tool waiter on abort and on error", async () => {
    const never = createDeferred<ReturnType<typeof createToolExecutionTextOutput>>();
    const abortOptions = createScriptedRuntimeOptions({});
    abortOptions.toolExecutor.execute = () => never.promise;
    const runtimeAbort = new AgentRuntime(abortOptions);

    const running = runtimeAbort.executeManualToolCommand("search runtime parity");
    await sleep(15);
    runtimeAbort.abort();
    await expect(running).rejects.toThrow(
      "runtime went idle before producing a manual tool result.",
    );

    const failOptions = createScriptedRuntimeOptions({});
    failOptions.toolExecutor.execute = async () => {
      await sleep(15);
      throw new Error("grep crashed");
    };
    const runtimeFail = new AgentRuntime(failOptions);
    const failed = await runtimeFail.executeManualToolCommand("search runtime parity");
    assert.equal(failed.kind, "completed");
    assert.equal(failed.failed, true);
    assert.match(failed.output, /grep crashed/);
  });

  it("reads updated host options through cached context adapters after replaceHostOptions", async () => {
    const runtime = new AgentRuntime(
      createScriptedRuntimeOptions({
        async startToolAgentRound(_config, state) {
          return finalResponse(state, "first-host");
        },
      }),
    );

    const first = await runtime.submitUserTurn("one");
    assert.equal(first.kind, "completed");
    assert.equal(first.assistantText, "first-host");

    runtime.replaceHostOptions(
      createScriptedRuntimeOptions({
        async startToolAgentRound(_config, state) {
          return finalResponse(state, "second-host");
        },
      }),
    );

    const second = await runtime.submitUserTurn("two");
    assert.equal(second.kind, "completed");
    assert.equal(second.assistantText, "second-host");
  });
});

describe("O(M + T) history tool-call scanning and repair (CORE-10)", () => {
  it.each(["replace", "restore"])("isolates nested data while repairing history on %s", (mode) => {
    const runtime = new AgentRuntime(createScriptedRuntimeOptions({}));
    const call = { id: "missing", name: "read_file", argumentsJson: "{}" };
    const state = { items: ["saved"] };
    const output = { paths: ["example.txt"] };
    const history: LlmMessage[] = [
      {
        role: "assistant",
        content: [{ type: "provider-tool", id: "p", name: "inspect", status: "done", output }],
        providerState: { local: state },
        toolCalls: [call],
      },
    ];
    const expected = structuredClone(history[0]);
    if (mode === "replace") runtime.replaceHistory(history);
    else runtime.replaceFromArchive({ messages: [], assistantAux: [], llmHistory: history });

    call.id = "changed";
    state.items.push("changed");
    output.paths.length = 0;
    assert.deepEqual(runtime.history(), [
      expected,
      {
        role: "tool",
        toolCallId: "missing",
        content: createLlmMessageContentFromText(MISSING_TOOL_RESULT_PLACEHOLDER),
      },
    ]);
  });

  it("detects unanswered calls when results precede calls or repeat IDs", () => {
    const toolBeforeAssistant: LlmMessage[] = [
      { role: "tool", toolCallId: "c1", content: createLlmMessageContentFromText("early") },
      {
        role: "assistant",
        content: [],
        toolCalls: [{ id: "c1", name: "read_file", argumentsJson: "{}" }],
      },
    ];
    assert.equal(hasUnansweredAssistantToolCalls(toolBeforeAssistant), true);

    const repeatedIdMissingSecond: LlmMessage[] = [
      {
        role: "assistant",
        content: [],
        toolCalls: [{ id: "dup", name: "read_file", argumentsJson: "{}" }],
      },
      { role: "tool", toolCallId: "dup", content: createLlmMessageContentFromText("first ok") },
      {
        role: "assistant",
        content: [],
        toolCalls: [{ id: "dup", name: "read_file", argumentsJson: "{}" }],
      },
    ];
    assert.equal(hasUnansweredAssistantToolCalls(repeatedIdMissingSecond), true);

    const repeatedIdBothAnswered: LlmMessage[] = [
      ...repeatedIdMissingSecond,
      { role: "tool", toolCallId: "dup", content: createLlmMessageContentFromText("second ok") },
    ];
    assert.equal(hasUnansweredAssistantToolCalls(repeatedIdBothAnswered), false);
  });

  it("repairs missing tool results in exact toolCalls order without duplicating answered calls", () => {
    const history: LlmMessage[] = [
      { role: "user", content: createLlmMessageContentFromText("start") },
      { role: "tool", toolCallId: "before", content: createLlmMessageContentFromText("orphan") },
      {
        role: "assistant",
        content: [],
        toolCalls: [
          { id: "before", name: "read_file", argumentsJson: "{}" },
          { id: "ok_1", name: "read_file", argumentsJson: "{}" },
          { id: "missing_2", name: "read_file", argumentsJson: "{}" },
          { id: "ok_2", name: "read_file", argumentsJson: "{}" },
        ],
      },
      // Answered out of order relative to toolCalls
      { role: "tool", toolCallId: "ok_2", content: createLlmMessageContentFromText("res 2") },
      { role: "tool", toolCallId: "ok_1", content: createLlmMessageContentFromText("res 1") },
      {
        role: "assistant",
        content: [],
        toolCalls: [{ id: "ok_1", name: "read_file", argumentsJson: "{}" }],
      },
    ];

    const repaired = repairMissingToolResultsInHistory(history);
    assert.equal(hasUnansweredAssistantToolCalls(repaired), false);
    assert.deepEqual(
      repaired.map((message) => [message.role, message.toolCallId ?? null]),
      [
        ["user", null],
        ["tool", "before"],
        ["assistant", null],
        ["tool", "before"],
        ["tool", "missing_2"],
        ["tool", "ok_2"],
        ["tool", "ok_1"],
        ["assistant", null],
        ["tool", "ok_1"],
      ],
    );
    assert.equal(llmMessageTextContent(repaired[3]!.content), MISSING_TOOL_RESULT_PLACEHOLDER);
    assert.equal(llmMessageTextContent(repaired[4]!.content), MISSING_TOOL_RESULT_PLACEHOLDER);
    assert.equal(llmMessageTextContent(repaired[8]!.content), MISSING_TOOL_RESULT_PLACEHOLDER);
    // Input history must remain unmodified
    assert.equal(history.length, 6);
  });

  it("abort() cancels unanswered tool calls once without duplicating answered or repeated IDs", async () => {
    const store = new MemoryBackgroundTaskStore();
    const manager = new SessionTaskManager({ ownerSessionId: "test", store, onError: () => {} });
    const hangTool = createDeferred<ReturnType<typeof createToolExecutionTextOutput>>();
    const options = createScriptedRuntimeOptions({
      async startToolAgentRound(_config, state) {
        return toolCalls(state, [
          { id: "done_1", name: "read_file", argumentsJson: '{"path":"a.txt"}' },
          { id: "open_1", name: "grep", argumentsJson: '{"query":"x"}' },
          { id: "open_2", name: "grep", argumentsJson: '{"query":"y"}' },
        ]);
      },
    });
    options.toolExecutor.execute = async (request) => {
      if (request.name === "grep") {
        return hangTool.promise;
      }
      return createToolExecutionTextOutput("done");
    };
    const runtime = new AgentRuntime({
      ...options,
      backgroundTasks: {
        manager,
        scope: { runtimeId: "main" },
        persistHistory: async () => {},
      },
    });

    await runtime.startUserTurn("go");
    // Poll until done_1 finishes and open_1 (background grep) is in-flight.
    for (let i = 0; i < 10; i += 1) {
      await runtime.poll();
      await sleep(5);
    }
    assert.equal(runtime.isBusy(), true);
    assert.equal(hasUnansweredAssistantToolCalls(runtime.history()), true);

    runtime.abort();
    assert.equal(runtime.isBusy(), false);
    assert.equal(hasUnansweredAssistantToolCalls(runtime.history()), false);

    const cancelledIds = runtime
      .history()
      .filter(
        (message) =>
          message.role === "tool" &&
          llmMessageTextContent(message.content).includes("[tool cancelled]"),
      )
      .map((message) => message.toolCallId);
    assert.deepEqual(cancelledIds, ["open_1", "open_2"]);
  });
});
