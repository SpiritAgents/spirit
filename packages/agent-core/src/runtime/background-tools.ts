import {
  createToolExecutionTextOutput,
  type LlmMessage,
  type ToolExecutionHostUi,
} from "../ports.js";
import { toolInputFromArgumentsJson } from "../hooks/integration.js";
import { runPostToolUseSideEffects } from "../hooks/tool-hooks.js";
import type { NestedAgentsNotification } from "../nested-agents.js";

import { buildToolContinuationStateFromHistory, renderError } from "./helpers.js";
import { commitToolOutcome } from "./tool-gate.js";
import { commitToolExecutionOutput } from "./turn-machine.js";
import type {
  AgentRuntimeOptions,
  DeferredBackgroundToolExecutionSpec,
  PendingBackgroundToolExecution,
  PendingManualBackgroundToolExecution,
  PendingToolCallBackgroundToolExecution,
  ProcessToolCallsAsyncOptions,
  QueuePendingToolCallContinuationOptions,
  RuntimeCompletedManualToolCommandResult,
  RuntimeEvent,
  RuntimeTurnContext,
  RuntimeTurnResult,
  ScheduleBackgroundToolExecutionOptions,
  StartBackgroundToolExecutionOptions,
  StartedBackgroundToolExecution,
} from "./types.js";

export interface BackgroundToolsRuntime<Config, State, ToolRequest> {
  options: AgentRuntimeOptions<Config, State, ToolRequest>;
  historyStore: LlmMessage[];
  pendingBackgroundToolStatusStore: string | undefined;
  pendingBackgroundToolExecution: PendingBackgroundToolExecution<State, ToolRequest> | undefined;
  deferredBackgroundToolExecutions: DeferredBackgroundToolExecutionSpec<State, ToolRequest>[];
  completedManualToolCommandResultStore:
    | RuntimeCompletedManualToolCommandResult<ToolRequest>
    | undefined;
  emitEvent(event: RuntimeEvent<ToolRequest>): void;
  recordContextMessage(role: "system" | "user" | "assistant", content: string): void;
  startToolAgentRoundAsync(
    state: State,
    pendingUserInput: string,
    turn: RuntimeTurnContext<ToolRequest>,
    emptyAssistantRetries?: number,
  ): void;
  startStreamingRound(
    state: State,
    pendingUserInput: string,
    turn: RuntimeTurnContext<ToolRequest>,
    emitBeginResponse: boolean,
  ): Promise<void>;
  queuePendingToolCallContinuation(
    input: QueuePendingToolCallContinuationOptions<State, ToolRequest>,
  ): void;
  processToolCallsAsync(input: ProcessToolCallsAsyncOptions<State, ToolRequest>): Promise<void>;
  readOutstandingToolTurnFlags(): {
    hasPendingApproval: boolean;
    hasPendingContinuation: boolean;
    hasPendingQuestions: boolean;
    deferredBgCount: number;
  };
  advanceTurnToolState(turn: RuntimeTurnContext<ToolRequest>, state: State): void;
  resolveTurnToolState(turn: RuntimeTurnContext<ToolRequest>, fallback: State): State;
  completeTurn(
    result: RuntimeTurnResult<State, ToolRequest>,
    options?: { viaFinishTask?: boolean },
  ): void;
  consumeCodeModeFinishTaskResult(
    outerToolCallId: string,
    execution: { failed: boolean; hostUi?: ToolExecutionHostUi },
    state: State,
    turn: RuntimeTurnContext<ToolRequest>,
  ): RuntimeTurnResult<State, ToolRequest> | undefined;
  takeCodeModeNestedAgentsNotifications(
    toolCallId: string,
  ): readonly NestedAgentsNotification[] | undefined;
}

function hasOutstandingToolTurnWork<Config, State, ToolRequest>(
  runtime: BackgroundToolsRuntime<Config, State, ToolRequest>,
): boolean {
  const flags = runtime.readOutstandingToolTurnFlags();
  return (
    flags.hasPendingApproval ||
    flags.hasPendingContinuation ||
    flags.hasPendingQuestions ||
    flags.deferredBgCount > 0
  );
}

/** persistAssistantToolCalls only writes historyStore; the resumed LLM run must rebuild state from history, avoiding pending.state missing assistant tool_calls. */
function buildBackgroundToolContinuationState<Config, State, ToolRequest>(
  runtime: BackgroundToolsRuntime<Config, State, ToolRequest>,
  pendingUserInput: string,
): State {
  return buildToolContinuationStateFromHistory(
    runtime.options,
    runtime.historyStore,
    pendingUserInput,
  );
}

function executeBackgroundRequest<Config, State, ToolRequest>(
  runtime: BackgroundToolsRuntime<Config, State, ToolRequest>,
  request: ToolRequest,
  toolCallId: string,
  toolName: string,
): StartedBackgroundToolExecution {
  const startedAtUnixMs = Date.now();
  const result = (async () => {
    try {
      const requestForExecution =
        runtime.options.toolExecutor.attachRequestMetadata?.(request, {
          toolCallId,
          toolName,
          onOutputChunk: (chunk) =>
            runtime.emitEvent({
              kind: "tool-execution-output-chunk",
              toolCallId,
              toolName,
              request,
              chunk,
            }),
        }) ?? request;
      const output = await runtime.options.toolExecutor.execute(requestForExecution);
      return { output, failed: output.execution?.failed === true };
    } catch (error) {
      return {
        output: createToolExecutionTextOutput(`[tool error] ${renderError(error)}`),
        failed: true,
      };
    }
  })();
  return { startedAtUnixMs, result };
}

export function startBackgroundToolExecutionAsync<Config, State, ToolRequest>(
  runtime: BackgroundToolsRuntime<Config, State, ToolRequest>,
  input: StartBackgroundToolExecutionOptions<State, ToolRequest>,
): void {
  const statusText = runtime.options.toolExecutor.backgroundStatusText?.(input.request);
  runtime.pendingBackgroundToolStatusStore = statusText;
  runtime.emitEvent({
    kind: "background-tool-status",
    phase: "started",
    toolName: input.toolName,
    request: input.request,
    ...(statusText !== undefined ? { statusText } : {}),
  });

  const execution =
    input.startedExecution ??
    executeBackgroundRequest(runtime, input.request, input.toolCallId, input.toolName);
  const pending: PendingToolCallBackgroundToolExecution<State, ToolRequest> = {
    kind: "tool-call",
    pendingUserInput: input.pendingUserInput,
    state: input.state,
    request: input.request,
    toolCallId: input.toolCallId,
    toolName: input.toolName,
    argumentsJson: input.argumentsJson,
    startedAtUnixMs: execution.startedAtUnixMs,
    ...(input.postHookToolInput ? { postHookToolInput: input.postHookToolInput } : {}),
    remainingCalls: [...input.remainingCalls],
    turn: input.turn,
    resumeAsStreaming: input.resumeAsStreaming ?? false,
    streamingEmitBeginResponse: input.streamingEmitBeginResponse ?? true,
    ...(input.earlyToolExecutions ? { earlyToolExecutions: input.earlyToolExecutions } : {}),
    statusText,
    output: undefined,
    failed: undefined,
  };
  runtime.pendingBackgroundToolExecution = pending;

  void execution.result.then(({ output, failed }) => {
    if (runtime.pendingBackgroundToolExecution === pending) {
      pending.output = output;
      pending.failed = failed;
    }
  });
}

export function scheduleBackgroundToolExecutionAsync<Config, State, ToolRequest>(
  runtime: BackgroundToolsRuntime<Config, State, ToolRequest>,
  input: ScheduleBackgroundToolExecutionOptions<State, ToolRequest>,
): void {
  if (runtime.pendingBackgroundToolExecution !== undefined) {
    runtime.deferredBackgroundToolExecutions.push({
      pendingUserInput: input.pendingUserInput,
      request: input.request,
      toolCallId: input.toolCallId,
      toolName: input.toolName,
      argumentsJson: input.argumentsJson,
      turn: input.turn,
      resumeAsStreaming: input.resumeAsStreaming ?? false,
      streamingEmitBeginResponse: input.streamingEmitBeginResponse ?? true,
      ...(input.earlyToolExecutions ? { earlyToolExecutions: input.earlyToolExecutions } : {}),
      ...(input.postHookToolInput ? { postHookToolInput: input.postHookToolInput } : {}),
      ...(runtime.options.toolExecutor.canExecuteConcurrently?.(input.request)
        ? {
            startedExecution: executeBackgroundRequest(
              runtime,
              input.request,
              input.toolCallId,
              input.toolName,
            ),
          }
        : {}),
    });
    return;
  }

  startBackgroundToolExecutionAsync(runtime, {
    ...input,
    remainingCalls: [],
  });
}

function startNextDeferredBackgroundToolExecution<Config, State, ToolRequest>(
  runtime: BackgroundToolsRuntime<Config, State, ToolRequest>,
  resumedState: State,
): void {
  const next = runtime.deferredBackgroundToolExecutions.shift();
  if (!next) {
    return;
  }

  startBackgroundToolExecutionAsync(runtime, {
    pendingUserInput: next.pendingUserInput,
    state: resumedState,
    request: next.request,
    toolCallId: next.toolCallId,
    toolName: next.toolName,
    argumentsJson: next.argumentsJson,
    remainingCalls: [],
    turn: next.turn,
    resumeAsStreaming: next.resumeAsStreaming,
    streamingEmitBeginResponse: next.streamingEmitBeginResponse,
    ...(next.earlyToolExecutions ? { earlyToolExecutions: next.earlyToolExecutions } : {}),
    ...(next.postHookToolInput ? { postHookToolInput: next.postHookToolInput } : {}),
    ...(next.startedExecution ? { startedExecution: next.startedExecution } : {}),
  });
}

export function startManualBackgroundToolExecution<Config, State, ToolRequest>(
  runtime: BackgroundToolsRuntime<Config, State, ToolRequest>,
  request: ToolRequest,
  toolName: string,
): string | undefined {
  const statusText = runtime.options.toolExecutor.backgroundStatusText?.(request);
  runtime.pendingBackgroundToolStatusStore = statusText;
  runtime.emitEvent({
    kind: "background-tool-status",
    phase: "started",
    toolName,
    request,
    ...(statusText !== undefined ? { statusText } : {}),
  });

  const pending: PendingManualBackgroundToolExecution<ToolRequest> = {
    kind: "manual",
    request,
    toolName,
    statusText,
    output: undefined,
    failed: undefined,
  };
  runtime.pendingBackgroundToolExecution = pending;

  const requestForExecution =
    runtime.options.toolExecutor.attachRequestMetadata?.(request, {
      toolName,
      onOutputChunk: (chunk) => {
        runtime.emitEvent({
          kind: "tool-execution-output-chunk",
          toolCallId: `manual:${toolName}`,
          toolName,
          request,
          chunk,
        });
      },
    }) ?? request;

  void runtime.options.toolExecutor
    .execute(requestForExecution)
    .then((output) => {
      if (runtime.pendingBackgroundToolExecution === pending) {
        pending.output = output;
        pending.failed = output.execution?.failed === true;
      }
    })
    .catch((error: unknown) => {
      if (runtime.pendingBackgroundToolExecution === pending) {
        pending.output = createToolExecutionTextOutput(`[tool error] ${renderError(error)}`);
        pending.failed = true;
      }
    });

  return statusText;
}

export async function pollPendingBackgroundToolExecution<Config, State, ToolRequest>(
  runtime: BackgroundToolsRuntime<Config, State, ToolRequest>,
): Promise<void> {
  const pending = runtime.pendingBackgroundToolExecution;
  if (!pending || pending.output === undefined || pending.failed === undefined) {
    return;
  }

  // Keep the finished execution occupying the slot for the whole async commit below.
  // The slot is released only synchronously with starting the next deferred execution;
  // clearing it earlier would open a window where a concurrently-scheduled early execution
  // starts in the free slot and is then overwritten by the deferred start, losing its result.
  runtime.pendingBackgroundToolStatusStore = undefined;
  runtime.emitEvent({
    kind: "background-tool-status",
    phase: "finished",
    toolName: pending.toolName,
    request: pending.request,
    ...(pending.statusText !== undefined ? { statusText: pending.statusText } : {}),
    failed: pending.failed,
  });

  if (pending.kind === "manual") {
    runtime.pendingBackgroundToolExecution = undefined;
    runtime.completedManualToolCommandResultStore = {
      kind: "completed",
      request: pending.request,
      toolName: pending.toolName,
      output: pending.output.summaryText,
      failed: pending.failed,
      backgroundExecution: true,
    };
    return;
  }

  commitToolExecutionOutput(runtime, pending.turn, {
    toolCallId: pending.toolCallId,
    toolName: pending.toolName,
    request: pending.request,
    output: pending.output,
    failed: pending.failed,
  });

  let committed;
  try {
    await runPostToolUseSideEffects(
      runtime,
      {
        id: pending.toolCallId,
        name: pending.toolName,
        argumentsJson: pending.argumentsJson,
      },
      pending.postHookToolInput ?? toolInputFromArgumentsJson(pending.argumentsJson),
      pending.output,
      Math.max(0, Date.now() - pending.startedAtUnixMs),
      pending.failed,
    );

    committed = await commitToolOutcome(
      {
        options: runtime.options,
        historyStore: runtime.historyStore,
        takeCodeModeNestedAgentsNotifications: (toolCallId) =>
          runtime.takeCodeModeNestedAgentsNotifications(toolCallId),
        appendToolResultToState: (state, toolCallId, content) =>
          runtime.options.appendToolResultMessage(state, toolCallId, content),
        consumeCodeModeFinishTaskResult: (outerToolCallId, execution, state, turn) =>
          runtime.consumeCodeModeFinishTaskResult(outerToolCallId, execution, state, turn),
      },
      {
        state: pending.state,
        toolCallId: pending.toolCallId,
        toolName: pending.toolName,
        request: pending.request,
        summaryText: pending.output.summaryText,
        failed: pending.failed,
        ...(pending.output.execution?.outputBudgetManaged === true
          ? { outputBudgetManaged: true }
          : {}),
        ...(pending.output.hostUi ? { hostUi: pending.output.hostUi } : {}),
        turn: pending.turn,
        buildNextState: () => {
          const next = buildBackgroundToolContinuationState(runtime, pending.pendingUserInput);
          runtime.advanceTurnToolState(pending.turn, next);
          return next;
        },
      },
    );
  } catch (error) {
    // On commit failure, release the slot so the finished execution is not re-committed on
    // the next poll; the result is lost either way, so surface the error unchanged.
    if (runtime.pendingBackgroundToolExecution === pending) {
      runtime.pendingBackgroundToolExecution = undefined;
    }
    throw error;
  }

  const continuationState = committed.state;
  if (committed.kind === "finished-turn") {
    runtime.pendingBackgroundToolExecution = undefined;
    runtime.deferredBackgroundToolExecutions = [];
    runtime.completeTurn(committed.result, { viaFinishTask: true });
    return;
  }

  // Release the slot and hand off to the next deferred execution atomically (no await in
  // between), so no concurrently-scheduled execution can slip into the free slot here.
  runtime.pendingBackgroundToolExecution = undefined;
  if (runtime.deferredBackgroundToolExecutions.length > 0) {
    startNextDeferredBackgroundToolExecution(runtime, continuationState);
    return;
  }
  if (pending.remainingCalls.length > 0) {
    runtime.queuePendingToolCallContinuation({
      state: continuationState,
      pendingUserInput: pending.pendingUserInput,
      calls: pending.remainingCalls,
      turn: pending.turn,
      resumeAsStreaming: pending.resumeAsStreaming,
      streamingEmitBeginResponse: pending.streamingEmitBeginResponse,
      ...(pending.earlyToolExecutions ? { earlyToolExecutions: pending.earlyToolExecutions } : {}),
    });
    return;
  }

  if (hasOutstandingToolTurnWork(runtime)) {
    return;
  }

  if (pending.resumeAsStreaming) {
    await runtime.startStreamingRound(
      continuationState,
      pending.pendingUserInput,
      pending.turn,
      pending.streamingEmitBeginResponse,
    );
    return;
  }

  runtime.startToolAgentRoundAsync(continuationState, pending.pendingUserInput, pending.turn);
}
