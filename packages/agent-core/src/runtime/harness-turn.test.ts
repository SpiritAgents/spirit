import { expect, it, vi } from "vitest";
import { AgentRuntime } from "../runtime.js";
import { createScriptedRuntimeOptions } from "../test-support/scripted-runtime-harness.js";

it("archives overlapping tool pairs in start order around intervening text", async () => {
  const options = createScriptedRuntimeOptions({});
  options.harnessTurn = async ({ emit }) => {
    const call = (toolCallId: string) => ({
      toolCallId,
      toolName: "inspect",
      request: { name: "inspect", argumentsJson: "{}" },
    });
    emit({ kind: "assistant-chunk", text: "before" });
    emit({ kind: "tool-call-started", ...call("a") });
    emit({ kind: "assistant-chunk", text: "between" });
    emit({ kind: "tool-call-started", ...call("b") });
    emit({ kind: "assistant-chunk", text: "after" });
    for (const id of ["b", "a"])
      emit({
        kind: "tool-execution-finished",
        execution: { ...call(id), output: id, failed: false },
      });
    return {};
  };
  const runtime = new AgentRuntime(options);
  await runtime.startUserTurnStreaming("Inspect");
  const result = await runtime.waitForCompletedTurnResult();
  expect(result).toMatchObject({
    kind: "completed",
    assistantText: "beforebetweenafter",
    toolExecutions: [{ toolCallId: "a" }, { toolCallId: "b" }],
  });
  expect(
    runtime
      .history()
      .slice(1)
      .map(
        (m) =>
          m.toolCalls?.[0]?.id ?? (m.toolCallId ? "output " + m.toolCallId : m.content[0]?.text),
      ),
  ).toEqual(["before", "a", "output a", "between", "b", "output b", "after"]);
});

it("retains the native card in the failed event and archive when stopped during approval", async () => {
  const options = createScriptedRuntimeOptions({});
  const providerTool = {
    headlines: { "en-US": { default: "Inspect", running: "Inspecting" } },
    detail: "docs",
  };
  options.harnessTurn = async ({ emit, approve }) => {
    const call = {
      toolCallId: "a",
      toolName: "external",
      request: { name: "external", argumentsJson: "{}" },
    };
    emit({ kind: "tool-call-started", ...call, hostUi: { providerTool } });
    await approve({ ...call, prompt: { kind: "hook", message: "Inspect?" } });
    return {};
  };
  const runtime = new AgentRuntime(options);
  await runtime.startUserTurnStreaming("Inspect");
  await vi.waitFor(() => expect(runtime.currentPendingApproval()).toBeDefined());
  const stopped = runtime.waitForHarnessStop();
  runtime.abort();
  await stopped;
  expect(
    runtime.drainEvents().filter((event) => event.kind === "tool-execution-finished"),
  ).toMatchObject([{ execution: { toolCallId: "a", failed: true, hostUi: { providerTool } } }]);
  expect(runtime.history().at(-1)).toMatchObject({
    role: "tool",
    toolCallId: "a",
    providerState: { failed: true, providerTool },
  });
});

it("delivers approval guidance once even if the provider throws after rejection", async () => {
  const options = createScriptedRuntimeOptions({});
  const requests: unknown[] = [];
  options.harnessTurn = async ({ approve, history, emit }) => {
    requests.push(history.at(-1)?.content);
    if (requests.length === 1) {
      const call = {
        toolName: "inspect",
        toolCallId: "a",
        request: { name: "inspect", argumentsJson: "{}" },
      };
      emit({ kind: "tool-call-started", ...call });
      await approve({ ...call, prompt: { kind: "hook", message: "Inspect?" } });
      throw new Error("Permission denied");
    }
    emit({ kind: "assistant-chunk", text: "Corrected" });
    return {};
  };
  const runtime = new AgentRuntime(options);
  await runtime.startUserTurnStreaming("Inspect");
  await vi.waitFor(() => expect(runtime.currentPendingApproval()).toBeDefined());
  await runtime.continuePendingApproval({ kind: "guidance", userMessage: "Only summarize" });
  expect(await runtime.waitForCompletedTurnResult()).toMatchObject({
    kind: "completed",
    assistantText: "Corrected",
    toolExecutions: [{ toolCallId: "a", failed: true }],
  });
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual([{ type: "text", text: expect.stringContaining("Only summarize") }]);
});

it("routes MCP prompts through the selected harness including assistant-prefilled continuations", async () => {
  const options = createScriptedRuntimeOptions({});
  const seen: unknown[] = [];
  options.harnessTurn = async ({ history, continuation, emit }) => {
    seen.push({ last: history.at(-1)?.content, continuation });
    emit({ kind: "assistant-chunk", text: "result" });
    return {};
  };
  const runtime = new AgentRuntime(options);
  const { result } = await runtime.applyMcpPrompt("local", "example");
  expect(result).toMatchObject({ kind: "completed", assistantText: "result" });
  options.toolExecutor.getMcpPrompt = async () => ({
    messages: [{ role: "assistant", content: "Start here" }],
  });
  await runtime.startApplyMcpPrompt("local", "prefill");
  expect(await runtime.waitForCompletedTurnResult()).toMatchObject({
    kind: "completed",
    assistantText: "result",
  });
  expect(seen).toEqual([
    {
      last: [{ type: "text", text: "prompt-user-message", source: "harness" }],
      continuation: false,
    },
    { last: [{ type: "text", text: "Start here" }], continuation: true },
  ]);
});

it("marks a native continuation so remote views reopen the existing response", async () => {
  const options = createScriptedRuntimeOptions({});
  options.harnessTurn = async ({ emit, continuation }) => {
    emit({ kind: "assistant-chunk", text: continuation ? "More" : "Partial" });
    return {};
  };
  const runtime = new AgentRuntime(options);
  await runtime.startUserTurnStreaming("Inspect");
  await runtime.waitForCompletedTurnResult();
  runtime.drainEvents();
  const harnessHistoryStart = runtime.history().length;
  await runtime.continueAssistantCompletionStreaming();
  expect(runtime.drainEvents()).toContainEqual({
    kind: "begin-assistant-response",
    origin: "continuation",
    harnessHistoryStart,
  });
  expect(await runtime.waitForCompletedTurnResult()).toMatchObject({
    kind: "completed",
    assistantText: "More",
  });
});
