import assert from "node:assert/strict";
import { describe, test } from "vitest";

import {
  createToolExecutionTextOutput,
  type AuthorizationDecision,
  type LlmMessage,
  type ToolCallRequest,
  type ToolExecutor,
} from "../ports.js";
import { ApprovalQueueController } from "./state/approval-queue.js";
import { commitToolOutcome, gateToolCall } from "./tool-gate.js";
import { createTurnContext } from "./helpers.js";
import type { RuntimeEvent } from "./types.js";

interface TestRequest {
  name: string;
  value?: string;
}

function createStubExecutor(
  overrides: Partial<ToolExecutor<TestRequest>> = {},
): ToolExecutor<TestRequest> {
  return {
    toolDefinitionsJson: () => [],
    parseCommand: async () => ({ name: "manual" }),
    requestFromFunctionCall: async (name, argumentsJson) => {
      const parsed = JSON.parse(argumentsJson) as { value?: string };
      return { name, ...(parsed.value !== undefined ? { value: parsed.value } : {}) };
    },
    authorize: async (): Promise<AuthorizationDecision> => ({ kind: "allowed" }),
    rememberApproval: async () => {},
    execute: async () => createToolExecutionTextOutput("ok"),
    startMcpBackgroundRefresh: () => {},
    mcpStatusSnapshot: () => ({
      revision: 0,
      state: "idle",
      configuredServers: 0,
      loadedServers: 0,
      cachedTools: 0,
    }),
    addMcpServer: async () => "ok",
    listMcpServers: async () => [],
    inspectMcpServer: async () => ({}),
    listMcpTools: async () => [],
    listMcpResources: async () => [],
    readMcpResource: async () => ({}),
    listCachedMcpPrompts: async () => [],
    listMcpPrompts: async () => [],
    getMcpPrompt: async () => ({}),
    ...overrides,
  };
}

describe("gateToolCall", () => {
  const sampleCall: ToolCallRequest = {
    id: "call_1",
    name: "read_file",
    argumentsJson: '{"value":"README.md"}',
  };

  test("returns schema-error when request parsing throws", async () => {
    const toolExecutor = createStubExecutor({
      requestFromFunctionCall: async () => {
        throw new Error("missing required field path");
      },
    });
    const outcome = await gateToolCall({
      toolExecutor,
      hookRuntime: { options: { toolExecutor } },
      call: sampleCall,
    });

    assert.equal(outcome.kind, "schema-error");
    assert.equal(outcome.outputText, "[tool schema error] missing required field path");
  });

  test("returns denied with permission-rule prefix when authorize denies", async () => {
    const toolExecutor = createStubExecutor({
      authorize: async () => ({ kind: "denied", reason: "blocked by policy" }),
    });
    const outcome = await gateToolCall({
      toolExecutor,
      hookRuntime: { options: { toolExecutor } },
      call: sampleCall,
    });

    assert.equal(outcome.kind, "denied");
    assert.equal(outcome.reasonKind, "permission-rule");
    assert.equal(outcome.outputText, "[denied by permission rule] blocked by policy");
  });

  test("rejects need-questions when allowQuestions is false and surfaces it when true", async () => {
    const executor = createStubExecutor({
      authorize: async () => ({
        kind: "need-questions",
        questions: {
          questions: [{ id: "q1", title: "Pick one?", options: [] }],
        },
      }),
    });

    const directCall = await gateToolCall({
      toolExecutor: executor,
      hookRuntime: { options: { toolExecutor: executor } },
      call: sampleCall,
      allowQuestions: false,
    });
    assert.equal(directCall.kind, "denied");
    assert.equal(directCall.reasonKind, "unsupported-questions");

    const codeModeInner = await gateToolCall({
      toolExecutor: executor,
      hookRuntime: { options: { toolExecutor: executor } },
      call: sampleCall,
      allowQuestions: true,
    });
    assert.equal(codeModeInner.kind, "needs-questions");
    assert.equal(codeModeInner.questions.questions[0]?.id, "q1");
  });

  test("returns needs-approval with rememberTarget when authorize requires approval", async () => {
    const toolExecutor = createStubExecutor({
      authorize: async () => ({
        kind: "need-approval",
        approval: { kind: "shell", command: "echo hi", terminal: "zsh" },
        rememberTarget: { kind: "shell", command: "echo hi" },
      }),
    });
    const outcome = await gateToolCall({
      toolExecutor,
      hookRuntime: { options: { toolExecutor } },
      call: sampleCall,
    });

    assert.equal(outcome.kind, "needs-approval");
    assert.equal(outcome.prompt.kind, "tool");
    assert.deepEqual(outcome.rememberTarget, { kind: "shell", command: "echo hi" });
  });

  test("returns authorized and fires onAuthorizedParse before authorize", async () => {
    const trace: string[] = [];
    const toolExecutor = createStubExecutor({
      authorize: async () => {
        trace.push("authorize");
        return { kind: "allowed" };
      },
    });
    const outcome = await gateToolCall({
      toolExecutor,
      hookRuntime: { options: { toolExecutor } },
      call: sampleCall,
      onAuthorizedParse: () => {
        trace.push("parsed");
      },
    });

    assert.equal(outcome.kind, "authorized");
    assert.deepEqual(trace, ["parsed", "authorize"]);
  });
});

describe("commitToolOutcome", () => {
  test("appends result to history & state and returns finished-turn when finish_task triggers", async () => {
    const historyStore: LlmMessage[] = [];
    const turn = createTurnContext<TestRequest>();
    const committed = await commitToolOutcome(
      {
        options: {
          config: undefined,
          toolExecutor: createStubExecutor(),
          llmTransport: {} as never,
          createToolAgentState: () => ({ entries: [] as string[] }),
          appendToolResultMessage: (state, toolCallId, content) => ({
            entries: [...state.entries, `${toolCallId}:${content}`],
          }),
          extractAssistantText: () => undefined,
        },
        historyStore,
        takeCodeModeNestedAgentsNotifications: () => undefined,
        appendToolResultToState: (state, toolCallId, content) => ({
          entries: [...state.entries, `${toolCallId}:${content}`],
        }),
        consumeCodeModeFinishTaskResult: (_id, _exec, state) => ({
          kind: "completed",
          assistantText: "all done",
          state,
          requestTrace: [],
          toolExecutions: [],
          compactions: [],
        }),
      },
      {
        state: { entries: [] as string[] },
        toolCallId: "call_finish",
        toolName: "execute",
        request: { name: "execute" },
        summaryText: "done",
        failed: false,
        turn,
      },
    );

    assert.equal(committed.kind, "finished-turn");
    assert.equal(committed.result.kind, "completed");
    assert.deepEqual(committed.state.entries, ["call_finish:done"]);
    assert.equal(historyStore.length, 1);
    assert.equal(historyStore[0]?.role, "tool");
  });
});

describe("ApprovalQueueController", () => {
  test("serializes early-stream approvals in FIFO order and wakes slot waiters", async () => {
    const controller = new ApprovalQueueController<{ step: number }, TestRequest>();
    const events: RuntimeEvent<TestRequest>[] = [];
    const callbacks = {
      emitEvent: (event: RuntimeEvent<TestRequest>) => events.push(event),
      resolveTurnToolState: (_turn: unknown, fallback: { step: number }) => fallback,
    };
    const turn = createTurnContext<TestRequest>();

    const firstDecision = controller.enqueueEarlyApproval(callbacks, {
      pendingUserInput: "go",
      state: { step: 1 },
      request: { name: "shell", value: "first" },
      prompt: { kind: "tool", request: { kind: "shell", command: "first", terminal: "zsh" } },
      toolCallId: "call_1",
      toolName: "shell",
      argumentsJson: "{}",
      canonicalArgumentsJson: "{}",
      turn,
      earlyToolExecutions: new Map(),
      resumeAsStreaming: true,
      streamingEmitBeginResponse: true,
    });
    const secondDecision = controller.enqueueEarlyApproval(callbacks, {
      pendingUserInput: "go",
      state: { step: 1 },
      request: { name: "shell", value: "second" },
      prompt: { kind: "tool", request: { kind: "shell", command: "second", terminal: "zsh" } },
      toolCallId: "call_2",
      toolName: "shell",
      argumentsJson: "{}",
      canonicalArgumentsJson: "{}",
      turn,
      earlyToolExecutions: new Map(),
      resumeAsStreaming: true,
      streamingEmitBeginResponse: true,
    });

    assert.equal(controller.pendingApproval?.toolCallId, "call_1");
    assert.equal(controller.earlyApprovalQueue.length, 1);
    assert.equal(events.length, 1);

    const slotWaiter = controller.waitForSlot();
    controller.clearEarlyWaiters("cancelled");

    assert.deepEqual(await firstDecision, { kind: "deny", resultText: "cancelled" });
    assert.deepEqual(await secondDecision, { kind: "deny", resultText: "cancelled" });
    assert.equal(await slotWaiter, false);
  });
});
