import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { product } from "@spiritagent/product";
import { test } from "vitest";

import { emptyHookRunResult } from "../hooks/types.js";
import {
  createLlmMessageContentFromText,
  createToolExecutionTextOutput,
  llmMessageTextContent,
  type JsonObject,
  type ToolCallRequest,
  type ToolExecutor,
} from "../ports.js";
import { AgentRuntime } from "../runtime.js";
import {
  createDeferred,
  createScriptedHookRunner,
  createScriptedRuntimeOptions,
  createScriptedStream,
  finalResponse,
  streamFromEvents,
  toolCalls,
  type ScriptedState,
  type ScriptedToolRequest,
} from "../test-support/scripted-runtime-harness.js";
import { hasUnansweredAssistantToolCalls } from "./helpers.js";

const read = { id: "read", name: "read_file", argumentsJson: '{"path":"README.md"}' };
const remove = { id: "delete", name: "delete_file", argumentsJson: '{"path":"old.md"}' };

function toolTurn(calls: ToolCallRequest[], assistantFields?: JsonObject) {
  let first = true;
  return createScriptedRuntimeOptions({
    async startToolAgentRound(_config, state) {
      if (!first) return finalResponse(state, "done");
      first = false;
      return toolCalls(state, calls, assistantFields);
    },
  });
}

test("direct turns show generated media but replay only its text summary when chat resumes", async () => {
  const path = "/assets/clip.mp4";
  const summaryText = `![Generated video](${product.urlProtocol}://generated/video/clip.mp4)`;
  const request = { name: "tool_call", argumentsJson: "{}" };
  const runtime = new AgentRuntime({
    ...createScriptedRuntimeOptions({}),
    directToolTurn: () => ({
      ...request,
      request,
      execute: async () => ({
        summaryText,
        content: [{ type: "video", path }],
      }),
    }),
  });
  try {
    const result = await runtime.submitUserTurn("Make a clip");
    assert.equal(result.kind, "completed");
    const finished = runtime
      .drainEvents()
      .find((event) => event.kind === "tool-execution-finished");
    assert.deepEqual(finished?.execution.artifacts, [{ kind: "video", path }]);
    const toolCallId = finished.execution.toolCallId;
    assert.deepEqual(runtime.history().at(-1), {
      role: "tool",
      toolCallId,
      content: createLlmMessageContentFromText(summaryText),
    });
    runtime.replaceHostOptions(
      createScriptedRuntimeOptions({
        async startToolAgentRound(_config, state) {
          assert.deepEqual(state.messages.at(-2), {
            role: "tool",
            tool_call_id: toolCallId,
            content: summaryText,
          });
          return finalResponse(state, "Ready.");
        },
      }),
    );
    assert.equal((await runtime.submitUserTurn("Show the link")).kind, "completed");
  } finally {
    await runtime.shutdown();
  }
});

test("denying an approval pairs the rejection with the call before continuing", async () => {
  const runtime = new AgentRuntime(toolTurn([remove]));
  assert.equal((await runtime.submitUserTurn("remove old file")).kind, "requires-approval");
  const result = await runtime.resumePendingApproval({ kind: "deny" });
  assert.equal(result.kind, "completed");
  assert.equal(result.assistantText, "done");
  const rejection = runtime.history().find((message) => message.role === "tool");
  assert.equal(rejection?.toolCallId, remove.id);
  assert.match(llmMessageTextContent(rejection.content), /denied by user/);
});

test("resuming a batch preserves the assistant message and reports the effective input to each post hook", async () => {
  const providerState = {
    producer: { instanceId: "demo-inst", model: "demo-model" },
    data: { signature: "signature" },
  };
  const calls = [remove, read];
  const options = toolTurn(calls, { content: "updating files", providerState });
  const executed: unknown[] = [];
  const postInputs: JsonObject[] = [];
  options.toolExecutor.execute = async (request) => {
    executed.push(JSON.parse(request.argumentsJson));
    return createToolExecutionTextOutput("ok");
  };
  options.hookRunner = createScriptedHookRunner({
    runPreToolUse: async ({ toolName }) => ({
      ...emptyHookRunResult(),
      permission: "allow",
      updatedInput: toolName === "read_file" ? { path: "rewritten.md" } : undefined,
    }),
    runPostToolUse: async ({ toolInput }) => {
      postInputs.push(toolInput);
      return emptyHookRunResult();
    },
  });
  const runtime = new AgentRuntime(options);
  const pending = await runtime.submitUserTurn("update files");
  assert.equal(pending.kind, "requires-approval");
  assert.equal(pending.approval.toolCallId, remove.id);
  const events = runtime.drainEvents();
  assert.deepEqual(
    events
      .filter((event) => event.kind === "tool-call-started" || event.kind === "approval-requested")
      .map((event) => event.kind),
    ["tool-call-started", "approval-requested"],
  );
  assert.deepEqual(executed, []);
  assert.deepEqual(runtime.history().at(-1), {
    role: "assistant",
    content: createLlmMessageContentFromText("updating files"),
    toolCalls: calls,
    providerState,
  });

  const result = await runtime.resumePendingApproval({ kind: "allow" });
  assert.equal(result.kind, "completed");
  assert.deepEqual(executed, [{ path: "old.md" }, { path: "rewritten.md" }]);
  assert.deepEqual(postInputs, executed);
  assert.deepEqual(
    runtime.history().map((message) => message.toolCallId ?? message.role),
    ["user", "assistant", remove.id, read.id, "assistant"],
  );
});

test.each([false, true])(
  "a hook can require approval for an allowed read (preview available: %s)",
  async (withPreview) => {
    const options = toolTurn([read]);
    const preview = {
      kind: "read_path" as const,
      operation: "read_file" as const,
      path: "/w/README.md",
      fileContentPreview: { path: "/w/README.md", content: "hi\n" },
    };
    options.hookRunner = createScriptedHookRunner({
      runPreToolUse: async () => ({
        ...emptyHookRunResult(),
        permission: "ask",
        userMessage: "confirm",
      }),
    });
    if (withPreview) options.toolExecutor.describeApproval = async () => preview;

    const runtime = new AgentRuntime(options);
    const result = await runtime.submitUserTurn("read");
    assert.equal(result.kind, "requires-approval");
    assert.equal(result.approval.toolCallId, read.id);
    assert.deepEqual(result.approval.prompt, {
      kind: "hook",
      message: "confirm",
      ...(withPreview ? { request: preview } : {}),
    });
    runtime.abort();
  },
);

test("schema errors and permission denials finish their calls without execution", async () => {
  const invalid = { id: "invalid", name: "invalid_tool", argumentsJson: "{}" };
  const options = toolTurn([invalid, read]);
  options.toolExecutor.requestFromFunctionCall = async (name, argumentsJson) => {
    if (name === invalid.name) throw new Error("unknown tool");
    return { name, argumentsJson };
  };
  options.toolExecutor.authorize = async () => ({ kind: "denied", reason: "blocked by rule" });
  let executed = false;
  options.toolExecutor.execute = async () => {
    executed = true;
    return createToolExecutionTextOutput("unexpected");
  };
  const runtime = new AgentRuntime(options);
  const result = await runtime.submitUserTurn("read");
  assert.equal(result.kind, "completed");
  assert.equal(executed, false);
  const finished = runtime
    .drainEvents()
    .filter((event) => event.kind === "tool-execution-finished");
  assert.deepEqual(
    finished.map((event) => event.execution),
    result.toolExecutions,
  );
  assert.deepEqual(
    result.toolExecutions.map(({ toolCallId, failed }) => [toolCallId, failed]),
    [
      [invalid.id, true],
      [read.id, true],
    ],
  );
  assert.match(result.toolExecutions[0]!.output, /schema error.*unknown tool/);
  assert.match(result.toolExecutions[1]!.output, /denied by permission rule.*blocked by rule/);
});

test.each(["session", "config"] as const)(
  "approval remembers the exact target for %s",
  async (scope) => {
    const options = toolTurn([read]);
    const target = { kind: "read_file" as const, path: "/w/README.md" };
    options.toolExecutor.authorize = async () => ({
      kind: "need-approval",
      approval: { kind: "read_path", operation: "read_file", path: target.path },
      rememberTarget: target,
    });
    const remembered: unknown[] = [];
    options.toolExecutor.rememberApproval = async (value, duration) => {
      remembered.push({ target: value, scope: duration });
    };
    const runtime = new AgentRuntime(options);
    assert.equal((await runtime.submitUserTurn("read")).kind, "requires-approval");
    await runtime.continuePendingApproval({ kind: "allow", remember: scope });
    assert.equal((await runtime.waitForCompletedTurnResult()).kind, "completed");
    assert.deepEqual(remembered, [{ target, scope }]);
  },
);

test("continuation repairs only missing results before sending a partial batch to the model", async () => {
  let sent: ScriptedState | undefined;
  const options = createScriptedRuntimeOptions({
    async startToolAgentRound(_config, state) {
      sent = state;
      return finalResponse(state, "continued");
    },
  });
  const runtime = new AgentRuntime(options, [
    { role: "user", content: createLlmMessageContentFromText("inspect files") },
    { role: "assistant", content: [], toolCalls: [remove, read] },
    { role: "tool", toolCallId: read.id, content: createLlmMessageContentFromText("contents") },
    { role: "assistant", content: createLlmMessageContentFromText("partial reply") },
  ]);

  assert.equal(hasUnansweredAssistantToolCalls(runtime.history()), true);
  await runtime.continueAssistantCompletionStreaming();
  assert.equal((await runtime.waitForCompletedTurnResult()).kind, "completed");
  assert.equal(hasUnansweredAssistantToolCalls(runtime.history()), false);
  assert.ok(sent);
  const repaired = sent.messages[2];
  assert.ok(repaired && typeof repaired === "object" && !Array.isArray(repaired));
  assert.equal(repaired.role, "tool");
  assert.equal(repaired.tool_call_id, remove.id);
  assert.ok(repaired.content);
  assert.deepEqual(sent.messages.slice(3), [
    { role: "tool", tool_call_id: read.id, content: "contents" },
    { role: "assistant", content: "partial reply" },
  ]);
});

async function startPreviewTurn(overrides: Partial<ToolExecutor<ScriptedToolRequest>> = {}) {
  const stream = createScriptedStream();
  let initialState!: ScriptedState;
  const options = createScriptedRuntimeOptions({
    async startToolAgentRoundStreaming(_config, state) {
      if (!initialState) {
        initialState = state;
        return stream.start();
      }
      return {
        eventStream: streamFromEvents([
          { kind: "assistant-chunk", text: "done" },
          { kind: "done" },
        ]),
        completion: Promise.resolve(finalResponse(state, "done")),
      };
    },
  });
  const executed: string[] = [];
  options.toolExecutor.execute = async (request) => {
    executed.push(request.argumentsJson);
    return createToolExecutionTextOutput("ok");
  };
  Object.assign(options.toolExecutor, overrides);
  const runtime = new AgentRuntime(options);
  await runtime.startUserTurnStreaming("run tools");
  return {
    runtime,
    executed,
    async preview(...calls: ToolCallRequest[]) {
      await stream.send(
        ...calls.map(({ id, name, argumentsJson }) => ({
          kind: "streaming-tool-preview" as const,
          toolCallId: id,
          toolName: name,
          argumentsJson,
        })),
      );
      await runtime.poll();
      await setImmediate();
    },
    finish: (...calls: ToolCallRequest[]) => stream.finish(toolCalls(initialState, calls)),
  };
}

test("streamed tool calls execute once after complete JSON even when repeated at completion", async () => {
  const { runtime, executed, preview, finish } = await startPreviewTurn();
  await preview({ ...read, argumentsJson: '{"path":"README.md"' });
  assert.deepEqual(executed, []);
  await preview(read);
  assert.deepEqual(executed, [read.argumentsJson]);
  await finish({ ...read, argumentsJson: '{ "path": "README.md" }' });
  assert.equal((await runtime.waitForCompletedTurnResult()).kind, "completed");
  assert.deepEqual(executed, [read.argumentsJson]);
  const events = runtime.drainEvents();
  assert.equal(events.filter((event) => event.kind === "tool-call-started").length, 1);
  assert.equal(events.filter((event) => event.kind === "tool-execution-finished").length, 1);
});

test("preview approvals follow call order even when authorization finishes out of order", async () => {
  const slow = createDeferred<void>();
  const second = { ...remove, id: "second", argumentsJson: '{"path":"second.md"}' };
  const { runtime, executed, preview, finish } = await startPreviewTurn({
    async authorize(request) {
      if (request.argumentsJson === remove.argumentsJson) await slow.promise;
      return {
        kind: "need-approval",
        approval: { kind: "delete_file", path: JSON.parse(request.argumentsJson).path },
      };
    },
    shouldExecuteInBackground: () => true,
  });
  await preview(remove, second);
  assert.equal(runtime.hasPendingApproval(), false);
  slow.resolve();
  await setImmediate();
  assert.equal(runtime.currentPendingApproval()?.toolCallId, remove.id);
  assert.deepEqual(executed, []);
  await runtime.continuePendingApproval({ kind: "allow" });
  await setImmediate();
  assert.equal(runtime.currentPendingApproval()?.toolCallId, second.id);
  assert.deepEqual(executed, [remove.argumentsJson]);
  await runtime.continuePendingApproval({ kind: "allow" });
  await finish(remove, second);
  const result = await runtime.waitForCompletedTurnResult();
  assert.equal(result.kind, "completed");
  assert.deepEqual(executed, [remove.argumentsJson, second.argumentsJson]);
  assert.deepEqual(
    result.toolExecutions.map((entry) => entry.toolCallId),
    [remove.id, second.id],
  );
});

test("a changed preview requires a fresh decision and rejects a stale approval", async () => {
  const { runtime, executed, preview, finish } = await startPreviewTurn();
  await preview(remove);
  const first = runtime.currentPendingApproval();
  assert.ok(first?.requestId);
  const changed = { ...remove, argumentsJson: '{"path":"changed.md"}' };
  await preview(changed);
  const second = runtime.currentPendingApproval();
  assert.ok(second?.requestId);
  assert.notEqual(first.requestId, second.requestId);
  assert.deepEqual(second.prompt, {
    kind: "tool",
    request: { kind: "delete_file", path: "changed.md" },
  });
  await assert.rejects(
    runtime.continuePendingApproval({ kind: "allow" }, first.requestId),
    /no longer pending/,
  );
  assert.equal(runtime.currentPendingApproval()?.requestId, second.requestId);
  await runtime.continuePendingApproval({ kind: "deny" }, second.requestId);
  await finish(changed);
  const result = await runtime.waitForCompletedTurnResult();
  assert.equal(result.toolExecutions[0]?.failed, true);
  assert.deepEqual(executed, []);
});

test.each(["preview", "formal"])(
  "formal and preview approvals share one slot when %s arrives first",
  async (first) => {
    const releasePreview = createDeferred<void>();
    const { runtime, executed, preview, finish } = await startPreviewTurn({
      async authorize(request) {
        if (request.name === remove.name) {
          if (first === "formal") await releasePreview.promise;
          return { kind: "need-approval", approval: { kind: "delete_file", path: "old.md" } };
        }
        return {
          kind: "need-approval",
          approval: { kind: "read_path", operation: "read_file", path: "README.md" },
        };
      },
    });
    await preview(remove);
    await finish(read, remove);
    const polling = runtime.poll();
    await setImmediate();
    releasePreview.resolve();
    await setImmediate();
    const [current, queued] = first === "formal" ? [read, remove] : [remove, read];
    assert.equal(runtime.currentPendingApproval()?.toolCallId, current.id);
    assert.deepEqual(executed, []);
    await runtime.continuePendingApproval({ kind: "allow" });
    await polling;
    assert.equal(runtime.currentPendingApproval()?.toolCallId, queued.id);
    assert.deepEqual(executed, [current.argumentsJson]);
    await runtime.continuePendingApproval({ kind: "deny" });
    assert.equal((await runtime.waitForCompletedTurnResult()).kind, "completed");
    assert.deepEqual(executed, [current.argumentsJson]);
    assert.deepEqual(
      runtime
        .drainEvents()
        .filter((event) => event.kind === "approval-requested")
        .map((event) => event.approval.toolCallId),
      [current.id, queued.id],
    );
  },
);

test("aborting pending and queued previews releases a formal call waiting for approval", async () => {
  const { runtime, executed, preview, finish } = await startPreviewTurn();
  const queued = { ...remove, id: "queued" };
  const formal = { ...remove, id: "formal" };
  await preview(remove, queued);
  await finish(formal, remove, queued);
  const polling = runtime.poll();
  await setImmediate();
  assert.equal(runtime.currentPendingApproval()?.toolCallId, remove.id);
  runtime.abort();
  await polling;
  assert.equal(runtime.isBusy(), false);
  assert.equal(runtime.hasPendingApproval(), false);
  assert.deepEqual(executed, []);
});
