import { expect, it } from "vitest";
import { AgentRuntime } from "../runtime.js";
import { createScriptedRuntimeOptions } from "../test-support/scripted-runtime-harness.js";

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
  await runtime.continueAssistantCompletionStreaming();
  expect(runtime.drainEvents()).toContainEqual({
    kind: "begin-assistant-response",
    origin: "continuation",
  });
  expect(await runtime.waitForCompletedTurnResult()).toMatchObject({
    kind: "completed",
    assistantText: "More",
  });
});
