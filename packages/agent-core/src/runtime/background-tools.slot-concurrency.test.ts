import assert from "node:assert/strict";
import { test } from "vitest";

import { CONTEXT_INJECTION_MAX_BYTES } from "../context-budget.js";
import {
  createToolExecutionTextOutput,
  type AuthorizationDecision,
  type JsonValue,
  type LlmMessage,
  type ToolExecutionOutput,
  type ToolExecutor,
} from "../ports.js";
import {
  pollPendingBackgroundToolExecution,
  scheduleBackgroundToolExecutionAsync,
  type BackgroundToolsRuntime,
} from "./background-tools.js";
import type { RuntimeEvent, RuntimeTurnContext } from "./types.js";

interface ShellToolRequest {
  name: "shell";
  command: string;
}

type TestState = { messages: string[] };

class DeferredShellExecutor implements ToolExecutor<ShellToolRequest> {
  readonly completions = new Map<string, () => void>();

  toolDefinitionsJson(): readonly import("../ports.js").ToolDefinition[] {
    return [];
  }

  async parseCommand(): Promise<ShellToolRequest> {
    throw new Error("not implemented");
  }

  async requestFromFunctionCall(): Promise<ShellToolRequest> {
    throw new Error("not implemented");
  }

  async authorize(): Promise<AuthorizationDecision> {
    return { kind: "allowed" };
  }

  async rememberApproval(): Promise<void> {}

  async execute(request: ShellToolRequest): Promise<ToolExecutionOutput> {
    await new Promise<void>((resolve) => {
      this.completions.set(request.command, resolve);
    });
    // Oversized output for "first" triggers real archive persistence so the test can pause inside the commit gap.
    const output =
      request.command === "first"
        ? `done:${request.command}\n${"x".repeat(CONTEXT_INJECTION_MAX_BYTES)}`
        : `done:${request.command}`;
    return createToolExecutionTextOutput(output);
  }

  shouldExecuteInBackground(request: ShellToolRequest): boolean {
    return request.name === "shell";
  }

  startMcpBackgroundRefresh(): void {}

  mcpStatusSnapshot() {
    return {
      revision: 0,
      state: "idle" as const,
      configuredServers: 0,
      loadedServers: 0,
      cachedTools: 0,
    };
  }

  async addMcpServer(): Promise<string> {
    throw new Error("not implemented");
  }

  async listMcpServers(): Promise<never[]> {
    return [];
  }

  async inspectMcpServer(): Promise<never> {
    throw new Error("not implemented");
  }

  async listMcpTools(): Promise<never[]> {
    return [];
  }

  async listMcpResources(): Promise<never[]> {
    return [];
  }

  async readMcpResource(): Promise<JsonValue> {
    throw new Error("not implemented");
  }

  async listCachedMcpPrompts(): Promise<never[]> {
    return [];
  }

  async listMcpPrompts(): Promise<never[]> {
    return [];
  }

  async getMcpPrompt(): Promise<JsonValue> {
    throw new Error("not implemented");
  }
}

function createBackgroundFixture() {
  const executor = new DeferredShellExecutor();
  const turn: RuntimeTurnContext<ShellToolRequest> = {
    requestTrace: [],
    toolExecutions: [],
    compactions: [],
    foregroundOverflowRetries: 0,
    deferredUserGuidances: [],
  };
  const state: TestState = { messages: [] };

  let signalArchiveStart!: () => void;
  const archiveStarted = new Promise<void>((resolve) => {
    signalArchiveStart = resolve;
  });
  let releaseArchiveWrite: (() => void) | undefined;
  const archiveGate = new Promise<void>((resolve) => {
    releaseArchiveWrite = resolve;
  });

  const runtime = {
    options: {
      toolExecutor: executor,
      persistToolOutputArchive: async () => {
        signalArchiveStart();
        await archiveGate;
        return undefined;
      },
      createContinuationState: (history: readonly LlmMessage[]) => {
        state.messages = history
          .filter((message) => message.role === "tool")
          .map(
            (message) =>
              `${message.toolCallId}:${message.content
                .filter((part) => part.type === "text")
                .map((part) => part.text)
                .join("")}`,
          );
        return state;
      },
      appendToolResultMessage: (currentState: TestState, toolCallId: string, content: string) => {
        currentState.messages.push(`${toolCallId}:${content}`);
        return currentState;
      },
    },
    historyStore: [],
    pendingBackgroundToolStatusStore: undefined,
    pendingBackgroundToolExecution: undefined,
    deferredBackgroundToolExecutions: [],
    completedManualToolCommandResultStore: undefined,
    emitEvent: (_event: RuntimeEvent<ShellToolRequest>) => {},
    recordContextMessage: () => {},
    startToolAgentRoundAsync: () => {},
    startStreamingRound: async () => {},
    queuePendingToolCallContinuation: () => {},
    processToolCallsAsync: async () => {},
    readOutstandingToolTurnFlags: () => ({
      hasPendingApproval: false,
      hasPendingContinuation: false,
      hasPendingQuestions: false,
      deferredBgCount: 0,
    }),
    advanceTurnToolState: () => {},
    resolveTurnToolState: (_turn: RuntimeTurnContext<ShellToolRequest>, fallback: TestState) =>
      fallback,
    takeCodeModeNestedAgentsNotifications: () => undefined,
  } as unknown as BackgroundToolsRuntime<unknown, TestState, ShellToolRequest>;

  const call = (command: string): ShellToolRequest => ({ name: "shell", command });

  scheduleBackgroundToolExecutionAsync(runtime, {
    pendingUserInput: "run",
    state,
    request: call("first"),
    toolCallId: "call_1",
    toolName: "shell",
    argumentsJson: "{}",
    turn,
  });
  return { executor, runtime, state, turn, call, archiveStarted, releaseArchiveWrite };
}

test("aborting during tool output persistence cannot restart a cancelled thread", async () => {
  const { executor, runtime, archiveStarted, releaseArchiveWrite } = createBackgroundFixture();
  runtime.startToolAgentRoundAsync = () => assert.fail("continued an aborted turn");
  runtime.startStreamingRound = async () => assert.fail("streamed an aborted turn");
  executor.completions.get("first")?.();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const commit = pollPendingBackgroundToolExecution(runtime);
  await archiveStarted;
  runtime.pendingBackgroundToolExecution = undefined;
  releaseArchiveWrite?.();
  await commit;
});

test("background slot handoff during commit gap defers late schedules without losing results", async () => {
  const { executor, runtime, state, turn, call, archiveStarted, releaseArchiveWrite } =
    createBackgroundFixture();
  scheduleBackgroundToolExecutionAsync(runtime, {
    pendingUserInput: "run",
    state,
    request: call("second"),
    toolCallId: "call_2",
    toolName: "shell",
    argumentsJson: "{}",
    turn,
  });
  assert.equal(runtime.deferredBackgroundToolExecutions.length, 1);

  executor.completions.get("first")?.();
  await new Promise((resolve) => setTimeout(resolve, 0));

  // Keep the slot occupied during asynchronous commit so a late arrival cannot displace queued work.
  const commit = pollPendingBackgroundToolExecution(runtime);
  await archiveStarted;

  scheduleBackgroundToolExecutionAsync(runtime, {
    pendingUserInput: "run",
    state,
    request: call("third"),
    toolCallId: "call_3",
    toolName: "shell",
    argumentsJson: "{}",
    turn,
  });
  assert.equal(
    runtime.pendingBackgroundToolExecution?.kind === "tool-call"
      ? runtime.pendingBackgroundToolExecution.toolCallId
      : undefined,
    "call_1",
  );
  assert.equal(runtime.deferredBackgroundToolExecutions.length, 2);

  releaseArchiveWrite?.();
  await commit;
  assert.equal(
    runtime.pendingBackgroundToolExecution?.kind === "tool-call"
      ? runtime.pendingBackgroundToolExecution.toolCallId
      : undefined,
    "call_2",
  );

  assert.equal(state.messages.length, 1);
  assert.ok(state.messages[0]?.startsWith("call_1:done:first"));

  executor.completions.get("second")?.();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await pollPendingBackgroundToolExecution(runtime);
  executor.completions.get("third")?.();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await pollPendingBackgroundToolExecution(runtime);

  const toolResultIds = runtime.historyStore
    .filter((message) => message.role === "tool")
    .map((message) => message.toolCallId);

  assert.equal(runtime.pendingBackgroundToolExecution, undefined);
  assert.equal(runtime.deferredBackgroundToolExecutions.length, 0);
  assert.equal(state.messages.length, 3);
  assert.ok(state.messages[0]?.startsWith("call_1:done:first"));
  assert.deepEqual(state.messages.slice(1), ["call_2:done:second", "call_3:done:third"]);
  assert.deepEqual(toolResultIds, ["call_1", "call_2", "call_3"]);
});
