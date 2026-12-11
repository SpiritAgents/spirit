import { setImmediate as waitForImmediate } from "node:timers/promises";

import { isExecuteToolRequest } from "../code-mode.js";
import { toolInputFromArgumentsJson } from "../hooks/integration.js";
import {
  postHookToolInputFromPreGate,
  runPostToolUseSideEffects,
  type PreToolUseGateResult,
} from "../hooks/tool-hooks.js";
import type { NestedAgentsNotification } from "../nested-agents.js";
import type {
  JsonObject,
  JsonValue,
  LlmMessage,
  ToolAgentRoundCompletion,
  ToolCallRequest,
  ToolExecutionHostUi,
  ToolExecutionOutput,
} from "../ports.js";
import {
  cloneLlmMessageContent,
  cloneLlmProviderState,
  createLlmMessageContentFromText,
} from "../ports.js";
import { prepareStateForContextRetryAsync } from "./compaction.js";
import { emitContextUsageUpdated } from "./context-usage.js";
import {
  appendLoopContinuationGuidance,
  applyDeferredUserGuidance,
  buildToolContinuationStateFromHistory,
  enqueueDeferredToolOutputGuidance,
  enqueueDeferredUserGuidance,
  formatApprovalRejectionText,
  hasUnansweredAssistantToolCalls,
  renderError,
  resolveFinalAssistantHistoryMessage,
  toolArtifactsFromOutput,
} from "./helpers.js";
import {
  ApprovalQueueController,
  createRuntimePendingApproval,
  type ApprovalQueueCallbacks,
} from "./state/approval-queue.js";
import type { ToolExecutionResult } from "./tool-execution.js";
import { commitToolOutcome, gateToolCall } from "./tool-gate.js";
import type {
  AgentRuntimeOptions,
  DeferredUserGuidance,
  PendingEarlyToolExecution,
  PendingEarlyToolExecutionOutcome,
  PendingToolAgentRound,
  ProcessToolCallsAsyncOptions,
  QueuePendingToolCallContinuationOptions,
  RuntimeApprovalDecision,
  RuntimeCompactionRecord,
  RuntimeEvent,
  RuntimeToolExecution,
  RuntimeTurnContext,
  RuntimeTurnResult,
  ScheduleBackgroundToolExecutionOptions,
  StartBackgroundToolExecutionOptions,
  StartHistoryCompactionOptions,
} from "./types.js";

export interface TurnMachineRuntime<Config, State, ToolRequest> {
  options: AgentRuntimeOptions<Config, State, ToolRequest>;
  historyStore: LlmMessage[];
  requestTraceStore: JsonValue[];
  pendingUserTurnStore: string | undefined;
  approvals: ApprovalQueueController<State, ToolRequest>;
  pendingToolAgentRound: PendingToolAgentRound<State, ToolRequest> | undefined;
  appendTrace(trace: JsonValue[], turn: RuntimeTurnContext<ToolRequest>): void;
  clearStreamingUiState(): void;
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
  drainRuntimeDeferredGuidances(): DeferredUserGuidance[];
  flushPendingHookContexts(): boolean;
  takeCodeModeNestedAgentsNotifications(
    toolCallId: string,
  ): readonly NestedAgentsNotification[] | undefined;
  emitEvent(event: RuntimeEvent<ToolRequest>): void;
  recordContextMessage(role: "system" | "user" | "assistant", content: string): void;
  performToolExecution(
    request: ToolRequest,
    toolName: string,
    toolCallId?: string,
  ): Promise<ToolExecutionResult>;
  startBackgroundToolExecutionAsync(
    input: StartBackgroundToolExecutionOptions<State, ToolRequest>,
  ): void;
  scheduleBackgroundToolExecutionAsync(
    input: ScheduleBackgroundToolExecutionOptions<State, ToolRequest>,
  ): void;
  resolveTurnToolState(turn: RuntimeTurnContext<ToolRequest>, fallback: State): State;
  advanceTurnToolState(turn: RuntimeTurnContext<ToolRequest>, state: State): void;
  startHistoryCompactionAsync(input: StartHistoryCompactionOptions<State, ToolRequest>): void;
  startStreamingRound(
    state: State,
    pendingUserInput: string,
    turn: RuntimeTurnContext<ToolRequest>,
    emitBeginResponse: boolean,
  ): Promise<void>;
  queuePendingToolCallContinuation(
    input: QueuePendingToolCallContinuationOptions<State, ToolRequest>,
  ): void;
  takeCompletedTurnResult(): RuntimeTurnResult<State, ToolRequest> | undefined;
  compactHistoryImmediate(): Promise<RuntimeCompactionRecord>;
  loopEnabled(): boolean;
  isBusy(): boolean;
  poll(): Promise<void>;
}

export interface EarlyToolExecutionContext<State, ToolRequest> {
  pendingUserInput: string;
  state: State;
  turn: RuntimeTurnContext<ToolRequest>;
  resumeAsStreaming?: boolean;
  streamingEmitBeginResponse?: boolean;
}

function approvalCallbacks<Config, State, ToolRequest>(
  runtime: TurnMachineRuntime<Config, State, ToolRequest>,
): ApprovalQueueCallbacks<State, ToolRequest> {
  return {
    emitEvent: (event) => runtime.emitEvent(event),
    resolveTurnToolState: (turn, fallback) => runtime.resolveTurnToolState(turn, fallback),
  };
}

function commitOutcomeAdapter<Config, State, ToolRequest>(
  runtime: TurnMachineRuntime<Config, State, ToolRequest>,
) {
  return {
    options: runtime.options,
    historyStore: runtime.historyStore,
    takeCodeModeNestedAgentsNotifications: (toolCallId: string) =>
      runtime.takeCodeModeNestedAgentsNotifications(toolCallId),
    appendToolResultToState: (state: State, toolCallId: string, content: string) =>
      runtime.options.appendToolResultMessage(state, toolCallId, content),
    consumeCodeModeFinishTaskResult: (
      outerToolCallId: string,
      execution: { failed: boolean; hostUi?: ToolExecutionHostUi },
      state: State,
      turn: RuntimeTurnContext<ToolRequest>,
    ) => runtime.consumeCodeModeFinishTaskResult(outerToolCallId, execution, state, turn),
  };
}

export async function resumePendingApproval<Config, State, ToolRequest>(
  runtime: TurnMachineRuntime<Config, State, ToolRequest>,
  decision: RuntimeApprovalDecision,
): Promise<RuntimeTurnResult<State, ToolRequest>> {
  const pending = runtime.approvals.pendingApproval;
  if (!pending || pending.source === "code-mode") {
    throw new Error("There is no pending tool call to confirm.");
  }

  runtime.approvals.pendingApproval = undefined;
  runtime.emitEvent({
    kind: "approval-resolved",
    toolCallId: pending.toolCallId,
    toolName: pending.toolName,
    request: pending.request,
    decisionKind: decision.kind,
  });

  if (decision.kind === "allow") {
    if (decision.remember && pending.rememberTarget !== undefined) {
      await runtime.options.toolExecutor.rememberApproval(
        pending.rememberTarget,
        decision.remember,
      );
    }

    return executeAuthorizedToolCall(runtime, {
      pendingUserInput: pending.pendingUserInput,
      state: pending.state,
      request: pending.request,
      toolCallId: pending.toolCallId,
      toolName: pending.toolName,
      remainingCalls: pending.remainingCalls,
      turn: pending.turn,
      toolArgumentsJson: pending.argumentsJson,
    });
  }

  const rejectionText = formatApprovalRejectionText(decision);
  commitSyntheticToolExecutionFailure(
    runtime,
    pending.turn,
    pending.request,
    pending.toolCallId,
    pending.toolName,
    rejectionText,
  );
  const resumedState = runtime.options.appendToolResultMessage(
    pending.state,
    pending.toolCallId,
    rejectionText,
  );

  if (decision.kind === "guidance") {
    const guidanceMessage = decision.userMessage.trim();
    if (!guidanceMessage) {
      return runTurnLoop(runtime, resumedState, pending.pendingUserInput, pending.turn);
    }

    enqueueDeferredUserGuidance(pending.turn, guidanceMessage);
    if (pending.remainingCalls.length > 0) {
      return processToolCalls(
        runtime,
        resumedState,
        pending.pendingUserInput,
        pending.remainingCalls,
        pending.turn,
      );
    }
    return runTurnLoop(runtime, resumedState, pending.pendingUserInput, pending.turn);
  }

  return processToolCalls(
    runtime,
    resumedState,
    pending.pendingUserInput,
    pending.remainingCalls,
    pending.turn,
  );
}

export async function runTurnLoop<Config, State, ToolRequest>(
  runtime: TurnMachineRuntime<Config, State, ToolRequest>,
  state: State,
  pendingUserInput: string,
  turn: RuntimeTurnContext<ToolRequest>,
): Promise<RuntimeTurnResult<State, ToolRequest>> {
  let currentPendingUserInput = pendingUserInput;
  let currentState = state;
  ({ state: currentState, pendingUserInput: currentPendingUserInput } = applyDeferredUserGuidance(
    runtime,
    currentState,
    currentPendingUserInput,
    turn,
  ));
  let emptyAssistantRetries = 0;

  while (true) {
    const completion = await runtime.options.llmTransport.startToolAgentRound(
      runtime.options.config,
      currentState,
      runtime.options.toolExecutor.toolDefinitionsJson(),
    );

    if (completion.kind === "failure") {
      runtime.appendTrace(completion.requestTrace, turn);

      if (
        completion.errorKind === "context-overflow" &&
        turn.autoCompactAttempts < (runtime.options.maxAutoCompactRetries ?? 1)
      ) {
        turn.autoCompactAttempts += 1;
        const preparedRetry = await prepareStateForContextRetryAsync(runtime.options, currentState);

        try {
          const compaction = await runtime.compactHistoryImmediate();
          turn.compactions.push(compaction);

          if (compaction.droppedMessages === 0 && !preparedRetry.changed) {
            return {
              kind: "failed",
              error: `Context limit detected, but history cannot be compacted further. Original error: ${completion.error}`,
              state: preparedRetry.state,
              requestTrace: [...turn.requestTrace],
              toolExecutions: [...turn.toolExecutions],
              compactions: [...turn.compactions],
            };
          }

          currentState =
            compaction.droppedMessages === 0
              ? preparedRetry.state
              : runtime.options.rebuildRetryStateAfterCompaction
                ? runtime.options.rebuildRetryStateAfterCompaction(
                    runtime.historyStore,
                    currentPendingUserInput,
                    preparedRetry.state,
                  )
                : runtime.options.createToolAgentState(
                    runtime.historyStore,
                    currentPendingUserInput,
                  );
          continue;
        } catch (error) {
          return {
            kind: "failed",
            error: `Context compaction failed: ${renderError(error)} | Original error: ${completion.error}`,
            state: currentState,
            requestTrace: [...turn.requestTrace],
            toolExecutions: [...turn.toolExecutions],
            compactions: [...turn.compactions],
          };
        }
      }

      return {
        kind: "failed",
        error: completion.error,
        ...(completion.providerError ? { providerError: completion.providerError } : {}),
        state: currentState,
        requestTrace: [...turn.requestTrace],
        toolExecutions: [...turn.toolExecutions],
        compactions: [...turn.compactions],
      };
    }

    const round = completion.result;
    runtime.appendTrace(round.requestTrace, turn);
    currentState = round.state;

    if (round.step.kind === "tool-calls") {
      return processToolCalls(
        runtime,
        currentState,
        currentPendingUserInput,
        round.step.calls,
        turn,
      );
    }

    const assistantText = runtime.options.extractAssistantText(currentState)?.trim();
    if (!assistantText) {
      emptyAssistantRetries += 1;
      if (emptyAssistantRetries > 1) {
        return {
          kind: "failed",
          error: "The model returned final-response-ready, but there is no usable assistant text.",
          state: currentState,
          requestTrace: [...turn.requestTrace],
          toolExecutions: [...turn.toolExecutions],
          compactions: [...turn.compactions],
        };
      }
      continue;
    }

    runtime.historyStore.push(
      resolveFinalAssistantHistoryMessage(runtime.options, currentState, assistantText),
    );
    if (runtime.loopEnabled()) {
      currentState = appendLoopContinuationGuidance(runtime, currentState, currentPendingUserInput);
      emptyAssistantRetries = 0;
      continue;
    }
    runtime.pendingUserTurnStore = undefined;

    return {
      kind: "completed",
      assistantText,
      state: currentState,
      requestTrace: [...turn.requestTrace],
      toolExecutions: [...turn.toolExecutions],
      compactions: [...turn.compactions],
    };
  }
}

export async function processToolCalls<Config, State, ToolRequest>(
  runtime: TurnMachineRuntime<Config, State, ToolRequest>,
  state: State,
  pendingUserInput: string,
  calls: ToolCallRequest[],
  turn: RuntimeTurnContext<ToolRequest>,
): Promise<RuntimeTurnResult<State, ToolRequest>> {
  let currentState = state;
  const remaining = [...calls];

  persistAssistantToolCalls(runtime, state, calls);

  while (remaining.length > 0) {
    const call = remaining.shift();
    if (!call) {
      break;
    }

    const gate = await gateToolCall({
      toolExecutor: runtime.options.toolExecutor,
      hookRuntime: runtime,
      call,
      onAuthorizedParse: (request) => {
        runtime.emitEvent({
          kind: "tool-call-started",
          toolCallId: call.id,
          toolName: call.name,
          request,
        });
      },
    });

    if (gate.kind === "schema-error") {
      commitToolCallSchemaError(runtime, turn, call, gate.error);
      currentState = runtime.options.appendToolResultMessage(
        currentState,
        call.id,
        gate.outputText,
      );
      continue;
    }

    if (gate.kind === "denied") {
      commitSyntheticToolExecutionFailure(
        runtime,
        turn,
        gate.request,
        call.id,
        call.name,
        gate.outputText,
      );
      currentState = runtime.options.appendToolResultMessage(
        currentState,
        call.id,
        gate.outputText,
      );
      continue;
    }

    if (gate.kind === "needs-approval") {
      const approval = createRuntimePendingApproval(
        gate.prompt,
        gate.request,
        call.id,
        call.name,
        gate.rememberTarget,
      );
      runtime.approvals.pendingApproval = {
        requestId: approval.requestId,
        pendingUserInput,
        state: currentState,
        request: gate.request,
        prompt: gate.prompt,
        ...(gate.rememberTarget !== undefined ? { rememberTarget: gate.rememberTarget } : {}),
        toolCallId: call.id,
        toolName: call.name,
        argumentsJson: call.argumentsJson,
        remainingCalls: remaining,
        turn,
        resumeAsStreaming: false,
        streamingEmitBeginResponse: true,
      };
      runtime.emitEvent({
        kind: "approval-requested",
        approval,
      });

      return {
        kind: "requires-approval",
        approval,
        requestTrace: [...turn.requestTrace],
        toolExecutions: [...turn.toolExecutions],
        compactions: [...turn.compactions],
      };
    }

    if (gate.kind === "authorized") {
      return executeAuthorizedToolCall(runtime, {
        pendingUserInput,
        state: currentState,
        request: gate.request,
        toolCallId: call.id,
        toolName: call.name,
        remainingCalls: remaining,
        turn,
        toolArgumentsJson: call.argumentsJson,
        postHookToolInput: gate.effectiveToolInput,
      });
    }
  }

  return runTurnLoop(runtime, currentState, pendingUserInput, turn);
}

interface ExecuteAuthorizedToolCallInput<State, ToolRequest> {
  pendingUserInput: string;
  state: State;
  request: ToolRequest;
  toolCallId: string;
  toolName: string;
  remainingCalls: ToolCallRequest[];
  turn: RuntimeTurnContext<ToolRequest>;
  toolArgumentsJson?: string;
  postHookToolInput?: JsonObject;
}

export async function executeAuthorizedToolCall<Config, State, ToolRequest>(
  runtime: TurnMachineRuntime<Config, State, ToolRequest>,
  input: ExecuteAuthorizedToolCallInput<State, ToolRequest>,
): Promise<RuntimeTurnResult<State, ToolRequest>> {
  const toolArgumentsJson = input.toolArgumentsJson ?? "{}";
  const startedAt = Date.now();
  const execution = await runtime.performToolExecution(
    input.request,
    input.toolName,
    input.toolCallId,
  );
  commitToolExecutionOutput(runtime, input.turn, {
    toolCallId: input.toolCallId,
    toolName: input.toolName,
    request: input.request,
    output: execution.output,
    failed: execution.failed,
  });
  await runPostToolUseSideEffects(
    runtime,
    { id: input.toolCallId, name: input.toolName, argumentsJson: toolArgumentsJson },
    input.postHookToolInput ?? toolInputFromArgumentsJson(toolArgumentsJson),
    execution.output,
    Date.now() - startedAt,
    execution.failed,
  );

  const committed = await commitToolOutcome(commitOutcomeAdapter(runtime), {
    state: input.state,
    toolCallId: input.toolCallId,
    toolName: input.toolName,
    request: input.request,
    summaryText: execution.output.summaryText,
    failed: execution.failed,
    ...(execution.output.execution?.outputBudgetManaged === true
      ? { outputBudgetManaged: true }
      : {}),
    ...(execution.output.hostUi ? { hostUi: execution.output.hostUi } : {}),
    turn: input.turn,
  });
  if (committed.kind === "finished-turn") {
    return committed.result;
  }
  if (input.remainingCalls.length > 0) {
    return processToolCalls(
      runtime,
      committed.state,
      input.pendingUserInput,
      input.remainingCalls,
      input.turn,
    );
  }

  return runTurnLoop(runtime, committed.state, input.pendingUserInput, input.turn);
}

export function startToolAgentRoundAsync<Config, State, ToolRequest>(
  runtime: TurnMachineRuntime<Config, State, ToolRequest>,
  state: State,
  pendingUserInput: string,
  turn: RuntimeTurnContext<ToolRequest>,
  emptyAssistantRetries = 0,
): void {
  ({ state, pendingUserInput } = applyDeferredUserGuidance(runtime, state, pendingUserInput, turn));
  runtime.clearStreamingUiState();

  const pending: PendingToolAgentRound<State, ToolRequest> = {
    pendingUserInput,
    state,
    turn,
    completion: undefined,
    completionHandled: false,
    emptyAssistantRetries,
  };
  runtime.pendingToolAgentRound = pending;

  void runtime.options.llmTransport
    .startToolAgentRound(
      runtime.options.config,
      state,
      runtime.options.toolExecutor.toolDefinitionsJson(),
    )
    .then((completion) => {
      if (runtime.pendingToolAgentRound === pending) {
        pending.completion = completion;
      }
    })
    .catch((error: unknown) => {
      if (runtime.pendingToolAgentRound === pending) {
        pending.completion = {
          kind: "failure",
          error: renderError(error),
          requestTrace: [],
        };
      }
    });
}

export async function pollPendingToolAgentRound<Config, State, ToolRequest>(
  runtime: TurnMachineRuntime<Config, State, ToolRequest>,
): Promise<void> {
  const pending = runtime.pendingToolAgentRound;
  if (!pending || pending.completionHandled || !pending.completion) {
    return;
  }

  pending.completionHandled = true;
  runtime.pendingToolAgentRound = undefined;
  await handlePendingToolAgentRoundCompletion(runtime, pending, pending.completion);
}

export async function handlePendingToolAgentRoundCompletion<Config, State, ToolRequest>(
  runtime: TurnMachineRuntime<Config, State, ToolRequest>,
  pending: PendingToolAgentRound<State, ToolRequest>,
  completion: ToolAgentRoundCompletion<State>,
): Promise<void> {
  if (completion.kind === "failure") {
    runtime.appendTrace(completion.requestTrace, pending.turn);

    if (
      completion.errorKind === "context-overflow" &&
      pending.turn.autoCompactAttempts < (runtime.options.maxAutoCompactRetries ?? 1)
    ) {
      pending.turn.autoCompactAttempts += 1;
      const preparedRetry = await prepareStateForContextRetryAsync(runtime.options, pending.state);
      runtime.startHistoryCompactionAsync({
        retryState: preparedRetry.state,
        pendingUserInput: pending.pendingUserInput,
        turn: pending.turn,
        originalError: completion.error,
        toolTruncationApplied: preparedRetry.changed,
      });
      return;
    }

    runtime.completeTurn({
      kind: "failed",
      error: completion.error,
      ...(completion.providerError ? { providerError: completion.providerError } : {}),
      state: pending.state,
      requestTrace: [...pending.turn.requestTrace],
      toolExecutions: [...pending.turn.toolExecutions],
      compactions: [...pending.turn.compactions],
    });
    return;
  }

  const round = completion.result;
  runtime.appendTrace(round.requestTrace, pending.turn);
  emitContextUsageUpdated(runtime.emitEvent.bind(runtime), round.usage);

  if (round.step.kind === "tool-calls") {
    await processToolCallsAsync(runtime, {
      state: round.state,
      pendingUserInput: pending.pendingUserInput,
      calls: round.step.calls,
      turn: pending.turn,
    });
    return;
  }

  const assistantText = runtime.options.extractAssistantText(round.state)?.trim();
  if (!assistantText) {
    if (pending.emptyAssistantRetries >= 1) {
      runtime.completeTurn({
        kind: "failed",
        error: "The model returned final-response-ready, but there is no usable assistant text.",
        state: round.state,
        requestTrace: [...pending.turn.requestTrace],
        toolExecutions: [...pending.turn.toolExecutions],
        compactions: [...pending.turn.compactions],
      });
      return;
    }

    startToolAgentRoundAsync(
      runtime,
      round.state,
      pending.pendingUserInput,
      pending.turn,
      pending.emptyAssistantRetries + 1,
    );
    return;
  }

  runtime.historyStore.push(
    resolveFinalAssistantHistoryMessage(runtime.options, round.state, assistantText),
  );
  if (runtime.loopEnabled()) {
    const continuationState = appendLoopContinuationGuidance(
      runtime,
      round.state,
      pending.pendingUserInput,
    );
    startToolAgentRoundAsync(runtime, continuationState, pending.pendingUserInput, pending.turn);
    return;
  }
  runtime.pendingUserTurnStore = undefined;
  runtime.completeTurn({
    kind: "completed",
    assistantText,
    state: round.state,
    requestTrace: [...pending.turn.requestTrace],
    toolExecutions: [...pending.turn.toolExecutions],
    compactions: [...pending.turn.compactions],
  });
}

export async function processToolCallsAsync<Config, State, ToolRequest>(
  runtime: TurnMachineRuntime<Config, State, ToolRequest>,
  input: ProcessToolCallsAsyncOptions<State, ToolRequest>,
): Promise<void> {
  const { pendingUserInput, turn, earlyToolExecutions } = input;
  const resumeAsStreaming = input.resumeAsStreaming ?? false;
  const streamingEmitBeginResponse = input.streamingEmitBeginResponse ?? true;

  let currentState = input.state;
  const remaining = [...input.calls];

  const pauseIfMoreRemaining = (): boolean => {
    if (remaining.length === 0) {
      return false;
    }
    runtime.queuePendingToolCallContinuation({
      state: currentState,
      pendingUserInput,
      calls: remaining,
      turn,
      resumeAsStreaming,
      streamingEmitBeginResponse,
      ...(earlyToolExecutions ? { earlyToolExecutions } : {}),
    });
    return true;
  };

  const commitFailureAndAppend = (
    request: ToolRequest,
    call: ToolCallRequest,
    outputText: string,
  ): void => {
    commitSyntheticToolExecutionFailure(runtime, turn, request, call.id, call.name, outputText);
    currentState = runtime.options.appendToolResultMessage(currentState, call.id, outputText);
  };

  persistAssistantToolCalls(runtime, input.state, input.calls);

  while (remaining.length > 0) {
    const call = remaining.shift();
    if (!call) {
      break;
    }

    const earlyOutcome = await matchingEarlyToolExecutionOutcome(call, earlyToolExecutions);
    if (earlyOutcome?.kind === "completed") {
      commitPreparedToolExecution(
        runtime,
        turn,
        earlyOutcome.execution,
        earlyOutcome.output,
        false,
        earlyOutcome.enqueueDeferredGuidance,
      );
      await runPostToolUseSideEffects(
        runtime,
        call,
        earlyOutcome.postHookToolInput ?? toolInputFromArgumentsJson(call.argumentsJson),
        earlyOutcome.output,
        0,
        earlyOutcome.execution.failed,
      );
      if (earlyOutcome.fatalError !== undefined) {
        runtime.completeTurn({
          kind: "failed",
          error: earlyOutcome.fatalError,
          state: currentState,
          requestTrace: [...turn.requestTrace],
          toolExecutions: [...turn.toolExecutions],
          compactions: [...turn.compactions],
        });
        return;
      }
      const committed = await commitToolOutcome(commitOutcomeAdapter(runtime), {
        state: currentState,
        toolCallId: call.id,
        toolName: call.name,
        request: earlyOutcome.request,
        summaryText: earlyOutcome.output.summaryText,
        failed: earlyOutcome.execution.failed,
        ...(earlyOutcome.output.execution?.outputBudgetManaged === true
          ? { outputBudgetManaged: true }
          : {}),
        ...(earlyOutcome.output.hostUi ? { hostUi: earlyOutcome.output.hostUi } : {}),
        turn,
      });
      currentState = committed.state;
      if (committed.kind === "finished-turn") {
        runtime.completeTurn(committed.result, { viaFinishTask: true });
        return;
      }
      if (pauseIfMoreRemaining()) {
        return;
      }
      continue;
    }

    if (earlyOutcome?.kind === "background-scheduled") {
      if (pauseIfMoreRemaining()) {
        return;
      }
      continue;
    }

    if (earlyOutcome?.kind === "rejected") {
      commitFailureAndAppend(earlyOutcome.request, call, earlyOutcome.resultText);
      if (pauseIfMoreRemaining()) {
        return;
      }
      continue;
    }

    const earlyPreGate = await resolveEarlyPreGateForFormalCall(call, earlyToolExecutions);
    const gate = await gateToolCall({
      toolExecutor: runtime.options.toolExecutor,
      hookRuntime: runtime,
      call,
      ...(earlyPreGate ? { earlyPreGate } : {}),
      onAuthorizedParse: (request) => {
        runtime.emitEvent({
          kind: "tool-call-started",
          toolCallId: call.id,
          toolName: call.name,
          request,
        });
      },
    });

    if (gate.kind === "schema-error") {
      commitToolCallSchemaError(runtime, turn, call, gate.error);
      currentState = runtime.options.appendToolResultMessage(
        currentState,
        call.id,
        gate.outputText,
      );
      if (pauseIfMoreRemaining()) {
        return;
      }
      continue;
    }

    if (gate.kind === "denied") {
      commitFailureAndAppend(gate.request, call, gate.outputText);
      if (pauseIfMoreRemaining()) {
        return;
      }
      continue;
    }

    if (gate.kind === "needs-approval") {
      // Approval is single-slot: wait if an early-stream approval currently occupies it.
      while (runtime.approvals.pendingApproval !== undefined) {
        const canProceed = await runtime.approvals.waitForSlot();
        if (!canProceed) {
          return;
        }
      }
      const approval = createRuntimePendingApproval(
        gate.prompt,
        gate.request,
        call.id,
        call.name,
        gate.rememberTarget,
      );
      runtime.approvals.pendingApproval = {
        requestId: approval.requestId,
        pendingUserInput,
        state: currentState,
        request: gate.request,
        prompt: gate.prompt,
        ...(gate.rememberTarget !== undefined ? { rememberTarget: gate.rememberTarget } : {}),
        toolCallId: call.id,
        toolName: call.name,
        argumentsJson: call.argumentsJson,
        remainingCalls: remaining,
        turn,
        resumeAsStreaming,
        streamingEmitBeginResponse,
        ...(earlyToolExecutions ? { earlyToolExecutions } : {}),
      };

      if (resumeAsStreaming) {
        runtime.emitEvent({
          kind: "approval-requested",
          approval,
        });
      } else {
        runtime.completeTurn({
          kind: "requires-approval",
          approval,
          requestTrace: [...turn.requestTrace],
          toolExecutions: [...turn.toolExecutions],
          compactions: [...turn.compactions],
        });
      }
      return;
    }

    if (gate.kind !== "authorized") {
      continue;
    }

    if (runtime.options.toolExecutor.shouldExecuteInBackground?.(gate.request) ?? false) {
      runtime.scheduleBackgroundToolExecutionAsync({
        pendingUserInput,
        state: currentState,
        request: gate.request,
        toolCallId: call.id,
        toolName: call.name,
        argumentsJson: call.argumentsJson,
        turn,
        resumeAsStreaming,
        streamingEmitBeginResponse,
        ...(earlyToolExecutions ? { earlyToolExecutions } : {}),
        postHookToolInput: gate.effectiveToolInput,
      });
      pauseIfMoreRemaining();
      return;
    }

    const startedAt = Date.now();
    const execution = await runtime.performToolExecution(gate.request, call.name, call.id);
    commitToolExecutionOutput(runtime, turn, {
      toolCallId: call.id,
      toolName: call.name,
      request: gate.request,
      output: execution.output,
      failed: execution.failed,
    });
    await runPostToolUseSideEffects(
      runtime,
      call,
      gate.effectiveToolInput,
      execution.output,
      Date.now() - startedAt,
      execution.failed,
    );
    const committed = await commitToolOutcome(commitOutcomeAdapter(runtime), {
      state: currentState,
      toolCallId: call.id,
      toolName: call.name,
      request: gate.request,
      summaryText: execution.output.summaryText,
      failed: execution.failed,
      ...(execution.output.execution?.outputBudgetManaged === true
        ? { outputBudgetManaged: true }
        : {}),
      ...(execution.output.hostUi ? { hostUi: execution.output.hostUi } : {}),
      turn,
    });
    currentState = committed.state;
    if (committed.kind === "finished-turn") {
      runtime.completeTurn(committed.result, { viaFinishTask: true });
      return;
    }
    if (pauseIfMoreRemaining()) {
      return;
    }
  }

  if (hasUnansweredAssistantToolCalls(runtime.historyStore)) {
    return;
  }

  const continuationState = buildToolContinuationStateFromHistory(
    runtime.options,
    runtime.historyStore,
    pendingUserInput,
  );

  if (resumeAsStreaming) {
    await runtime.startStreamingRound(
      continuationState,
      pendingUserInput,
      turn,
      streamingEmitBeginResponse,
    );
    return;
  }

  startToolAgentRoundAsync(runtime, continuationState, pendingUserInput, turn);
}

export interface CommitToolExecutionOutputOptions<ToolRequest> {
  toolCallId: string;
  toolName: string;
  request: ToolRequest;
  output: ToolExecutionOutput;
  failed: boolean;
}

export function buildRuntimeToolExecution<ToolRequest>(
  options: CommitToolExecutionOutputOptions<ToolRequest>,
): RuntimeToolExecution<ToolRequest> {
  const artifacts = toolArtifactsFromOutput(options.output);
  return {
    toolCallId: options.toolCallId,
    toolName: options.toolName,
    request: options.request,
    output: options.output.summaryText,
    failed: options.failed,
    ...(artifacts ? { artifacts } : {}),
    ...(options.output.hostUi ? { hostUi: options.output.hostUi } : {}),
  };
}

export function shouldSkipPersistAssistantToolCalls(
  historyStore: readonly LlmMessage[],
  calls: ToolCallRequest[],
): boolean {
  if (calls.length === 0) {
    return true;
  }

  const pendingIds = new Set(calls.map((call) => call.id));
  const answeredIds = new Set<string>();
  for (let index = historyStore.length - 1; index >= 0; index -= 1) {
    const message = historyStore[index]!;
    if (message.role === "tool") {
      if (message.toolCallId) {
        answeredIds.add(message.toolCallId);
      }
      continue;
    }
    if (message.role === "assistant" && message.toolCalls?.length) {
      const existingIds = new Set(message.toolCalls.map((toolCall) => toolCall.id));
      if (
        [...pendingIds].every((id) => existingIds.has(id)) &&
        [...pendingIds].some((id) => !answeredIds.has(id))
      ) {
        return true;
      }
    }
    break;
  }

  return false;
}

function persistAssistantToolCalls<Config, State, ToolRequest>(
  runtime: Pick<TurnMachineRuntime<Config, State, ToolRequest>, "historyStore" | "options">,
  state: State,
  calls: ToolCallRequest[],
): void {
  if (calls.length === 0) {
    return;
  }

  if (shouldSkipPersistAssistantToolCalls(runtime.historyStore, calls)) {
    return;
  }

  const preservedMessage = runtime.options.assistantToolCallMessageFromState?.(state, calls);
  if (preservedMessage) {
    runtime.historyStore.push({
      role: "assistant",
      content: cloneLlmMessageContent(preservedMessage.content),
      ...(preservedMessage.toolCalls !== undefined
        ? {
            toolCalls: preservedMessage.toolCalls.map((toolCall) => ({
              id: toolCall.id,
              name: toolCall.name,
              argumentsJson: toolCall.argumentsJson,
            })),
          }
        : {}),
      ...(preservedMessage.providerState !== undefined
        ? { providerState: cloneLlmProviderState(preservedMessage.providerState) }
        : {}),
    });
    return;
  }

  runtime.historyStore.push({
    role: "assistant",
    content: [],
    toolCalls: calls.map((call) => ({
      id: call.id,
      name: call.name,
      argumentsJson: call.argumentsJson,
    })),
  });
}

function requestStubFromToolCall(call: ToolCallRequest): Record<string, unknown> {
  try {
    const parsed = JSON.parse(call.argumentsJson) as Record<string, unknown>;
    return { name: call.name, ...parsed };
  } catch {
    return { name: call.name };
  }
}

export function commitToolCallSchemaError<Config, State, ToolRequest>(
  runtime: Pick<TurnMachineRuntime<Config, State, ToolRequest>, "emitEvent" | "historyStore">,
  turn: RuntimeTurnContext<ToolRequest>,
  call: ToolCallRequest,
  error: unknown,
): RuntimeToolExecution<ToolRequest> {
  const outputText = `[tool schema error] ${renderError(error)}`;
  return commitSyntheticToolExecutionFailure(
    runtime,
    turn,
    requestStubFromToolCall(call) as ToolRequest,
    call.id,
    call.name,
    outputText,
  );
}

export function commitSyntheticToolExecutionFailure<Config, State, ToolRequest>(
  runtime: Pick<TurnMachineRuntime<Config, State, ToolRequest>, "emitEvent" | "historyStore">,
  turn: RuntimeTurnContext<ToolRequest>,
  request: ToolRequest,
  toolCallId: string,
  toolName: string,
  outputText: string,
): RuntimeToolExecution<ToolRequest> {
  const content = createLlmMessageContentFromText(outputText);
  runtime.historyStore.push({
    role: "tool",
    toolCallId,
    content,
  });

  return commitToolExecutionOutput(runtime, turn, {
    toolCallId,
    toolName,
    request,
    output: {
      content,
      summaryText: outputText,
    },
    failed: true,
  });
}

export function commitToolExecutionOutput<Config, State, ToolRequest>(
  runtime: Pick<TurnMachineRuntime<Config, State, ToolRequest>, "emitEvent">,
  turn: RuntimeTurnContext<ToolRequest>,
  options: CommitToolExecutionOutputOptions<ToolRequest>,
): RuntimeToolExecution<ToolRequest> {
  const finished = buildRuntimeToolExecution(options);
  return commitPreparedToolExecution(runtime, turn, finished, options.output, true);
}

export function commitPreparedToolExecution<Config, State, ToolRequest>(
  runtime: Pick<TurnMachineRuntime<Config, State, ToolRequest>, "emitEvent">,
  turn: RuntimeTurnContext<ToolRequest>,
  execution: RuntimeToolExecution<ToolRequest>,
  output: ToolExecutionOutput,
  emitFinishedEvent: boolean,
  enqueueDeferredGuidance = true,
): RuntimeToolExecution<ToolRequest> {
  if (!turn.toolExecutions.some((item) => item.toolCallId === execution.toolCallId)) {
    turn.toolExecutions.push(execution);
  }
  if (emitFinishedEvent) {
    runtime.emitEvent({ kind: "tool-execution-finished", execution });
  }
  if (enqueueDeferredGuidance) {
    enqueueDeferredToolOutputGuidance(turn, execution.toolName, output);
  }
  return execution;
}

export function canonicalizeToolArguments(argumentsJson: string): string | undefined {
  try {
    return JSON.stringify(stableJsonValue(JSON.parse(argumentsJson) as JsonValue));
  } catch {
    return undefined;
  }
}

export function resolveEarlyToolCallArguments(
  _name: string,
  argumentsJson: string,
): { argumentsJson: string; canonicalArgumentsJson: string } | undefined {
  const directCanonical = canonicalizeToolArguments(argumentsJson);
  if (directCanonical === undefined) {
    return undefined;
  }

  return { argumentsJson, canonicalArgumentsJson: directCanonical };
}

export function startEarlyToolExecution<Config, State, ToolRequest>(
  runtime: TurnMachineRuntime<Config, State, ToolRequest>,
  call: ToolCallRequest,
  earlyToolExecutions: Map<string, PendingEarlyToolExecution<ToolRequest>>,
  context?: EarlyToolExecutionContext<State, ToolRequest>,
): PendingEarlyToolExecution<ToolRequest> | undefined {
  const resolved = resolveEarlyToolCallArguments(call.name, call.argumentsJson);
  if (resolved === undefined) {
    return undefined;
  }

  const existing = earlyToolExecutions.get(call.id);
  if (existing) {
    if (existing.canonicalArgumentsJson === resolved.canonicalArgumentsJson) {
      return existing;
    }
    if (!runtime.approvals.tryInvalidateUnapprovedEarly(approvalCallbacks(runtime), call.id)) {
      return existing;
    }
    earlyToolExecutions.delete(call.id);
  }

  const executionCall: ToolCallRequest = {
    ...call,
    argumentsJson: resolved.argumentsJson,
  };
  const orderTurn = runtime.approvals.attachEarlyOrderTurn();
  const record: PendingEarlyToolExecution<ToolRequest> = {
    toolCallId: call.id,
    toolName: call.name,
    argumentsJson: resolved.argumentsJson,
    canonicalArgumentsJson: resolved.canonicalArgumentsJson,
    outcome: runEarlyToolExecution(
      runtime,
      executionCall,
      earlyToolExecutions,
      context,
      orderTurn,
    ).finally(() => orderTurn.releaseTurn()),
  };
  earlyToolExecutions.set(call.id, record);
  return record;
}

async function runEarlyToolExecution<Config, State, ToolRequest>(
  runtime: TurnMachineRuntime<Config, State, ToolRequest>,
  call: ToolCallRequest,
  earlyToolExecutions: Map<string, PendingEarlyToolExecution<ToolRequest>>,
  context: EarlyToolExecutionContext<State, ToolRequest> | undefined,
  orderTurn?: { waitTurn: Promise<void>; releaseTurn: () => void },
): Promise<PendingEarlyToolExecutionOutcome<ToolRequest>> {
  const gate = await gateToolCall({
    toolExecutor: runtime.options.toolExecutor,
    hookRuntime: runtime,
    call,
  });

  if (gate.kind === "schema-error") {
    return { kind: "deferred", reason: "schema-error" };
  }

  if (gate.kind === "denied") {
    return {
      kind: "deferred",
      reason: "authorization-error",
      ...(gate.preGate ? { preGate: gate.preGate } : {}),
    };
  }

  if (gate.kind === "needs-questions") {
    return { kind: "deferred", reason: "authorization-error", preGate: gate.preGate };
  }

  const { request, preGate } = gate;

  if (gate.kind === "needs-approval") {
    if (!context) {
      return { kind: "deferred", reason: "approval-required", preGate };
    }

    if (orderTurn) {
      await orderTurn.waitTurn;
    }
    const decisionPromise = runtime.approvals.enqueueEarlyApproval(approvalCallbacks(runtime), {
      pendingUserInput: context.pendingUserInput,
      state: context.state,
      request,
      prompt: gate.prompt,
      ...(gate.rememberTarget !== undefined ? { rememberTarget: gate.rememberTarget } : {}),
      toolCallId: call.id,
      toolName: call.name,
      argumentsJson: call.argumentsJson,
      canonicalArgumentsJson: canonicalizeToolArguments(call.argumentsJson) ?? call.argumentsJson,
      turn: context.turn,
      earlyToolExecutions,
      resumeAsStreaming: context.resumeAsStreaming ?? true,
      streamingEmitBeginResponse: context.streamingEmitBeginResponse ?? true,
    });
    orderTurn?.releaseTurn();
    const decision = await decisionPromise;

    if (decision.kind === "allow") {
      if (decision.remember && gate.rememberTarget !== undefined) {
        await runtime.options.toolExecutor.rememberApproval(gate.rememberTarget, decision.remember);
      }
    } else if (decision.kind === "guidance") {
      const guidanceText = formatApprovalRejectionText(decision);
      const guidanceMessage = decision.userMessage.trim();
      if (guidanceMessage) {
        enqueueDeferredUserGuidance(context.turn, guidanceMessage);
      }
      return {
        kind: "rejected",
        request,
        resultText: guidanceText,
        preGate,
      };
    } else {
      return {
        kind: "rejected",
        request,
        resultText: formatApprovalRejectionText(decision),
        preGate,
      };
    }
  }

  orderTurn?.releaseTurn();

  if (runtime.options.toolExecutor.shouldExecuteInBackground?.(request) ?? false) {
    if (!context) {
      return { kind: "deferred", reason: "background-required", preGate };
    }
    const executionState = runtime.resolveTurnToolState(context.turn, context.state);
    runtime.emitEvent({
      kind: "tool-call-started",
      toolCallId: call.id,
      toolName: call.name,
      request,
    });
    runtime.scheduleBackgroundToolExecutionAsync({
      pendingUserInput: context.pendingUserInput,
      state: executionState,
      request,
      toolCallId: call.id,
      toolName: call.name,
      argumentsJson: call.argumentsJson,
      turn: context.turn,
      resumeAsStreaming: context.resumeAsStreaming ?? true,
      streamingEmitBeginResponse: context.streamingEmitBeginResponse ?? true,
      earlyToolExecutions,
      postHookToolInput: postHookToolInputFromPreGate(preGate, call.argumentsJson),
    });
    return {
      kind: "background-scheduled",
      request,
      postHookToolInput: postHookToolInputFromPreGate(preGate, call.argumentsJson),
      preGate,
    };
  }

  if (isExecuteToolRequest(request)) {
    return { kind: "deferred", reason: "internal-deferred", preGate };
  }

  runtime.emitEvent({
    kind: "tool-call-started",
    toolCallId: call.id,
    toolName: call.name,
    request,
  });

  const external = await performEarlyExternalToolExecution(runtime, request);
  const execution = buildRuntimeToolExecution({
    toolCallId: call.id,
    toolName: call.name,
    request,
    output: external.output,
    failed: external.failed,
  });
  runtime.emitEvent({ kind: "tool-execution-finished", execution });
  return {
    kind: "completed",
    request,
    execution,
    output: external.output,
    enqueueDeferredGuidance: true,
    postHookToolInput: postHookToolInputFromPreGate(preGate, call.argumentsJson),
  };
}

export function pumpEarlyApprovalQueue<Config, State, ToolRequest>(
  runtime: TurnMachineRuntime<Config, State, ToolRequest>,
): void {
  runtime.approvals.pumpEarlyQueue(approvalCallbacks(runtime));
}

async function performEarlyExternalToolExecution<Config, State, ToolRequest>(
  runtime: TurnMachineRuntime<Config, State, ToolRequest>,
  request: ToolRequest,
): Promise<ToolExecutionResult> {
  try {
    const output = await runtime.options.toolExecutor.execute(request);
    return {
      output,
      failed: output.execution?.failed === true,
      backgroundExecution: false,
    };
  } catch (error) {
    const summaryText = `[tool error] ${renderError(error)}`;
    return {
      output: {
        content: createLlmMessageContentFromText(summaryText),
        summaryText,
      },
      failed: true,
      backgroundExecution: false,
    };
  }
}

async function resolveEarlyPreGateForFormalCall<ToolRequest>(
  call: ToolCallRequest,
  earlyToolExecutions: Map<string, PendingEarlyToolExecution<ToolRequest>> | undefined,
): Promise<PreToolUseGateResult<ToolRequest> | undefined> {
  const early = earlyToolExecutions?.get(call.id);
  if (!early || early.toolName !== call.name) {
    return undefined;
  }

  const canonicalArgumentsJson = canonicalizeToolArguments(call.argumentsJson);
  if (
    canonicalArgumentsJson === undefined ||
    canonicalArgumentsJson !== early.canonicalArgumentsJson
  ) {
    return undefined;
  }

  const outcome = await early.outcome;
  if (outcome.kind === "deferred" && outcome.preGate) {
    return outcome.preGate;
  }
  return undefined;
}

async function matchingEarlyToolExecutionOutcome<ToolRequest>(
  call: ToolCallRequest,
  earlyToolExecutions: Map<string, PendingEarlyToolExecution<ToolRequest>> | undefined,
): Promise<PendingEarlyToolExecutionOutcome<ToolRequest> | undefined> {
  const early = earlyToolExecutions?.get(call.id);
  if (!early || early.toolName !== call.name) {
    return undefined;
  }

  const canonicalArgumentsJson = canonicalizeToolArguments(call.argumentsJson);
  if (
    canonicalArgumentsJson === undefined ||
    canonicalArgumentsJson !== early.canonicalArgumentsJson
  ) {
    return undefined;
  }

  const outcome = await early.outcome;
  if (
    outcome.kind === "completed" ||
    outcome.kind === "background-scheduled" ||
    outcome.kind === "rejected"
  ) {
    return outcome;
  }
  return undefined;
}

function stableJsonValue(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(stableJsonValue);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, stableJsonValue(item)]),
    );
  }
  return value;
}

export async function waitForCompletedTurnResult<Config, State, ToolRequest>(
  runtime: TurnMachineRuntime<Config, State, ToolRequest>,
): Promise<RuntimeTurnResult<State, ToolRequest>> {
  while (true) {
    const existing = runtime.takeCompletedTurnResult();
    if (existing) {
      return existing;
    }

    if (!runtime.isBusy()) {
      throw new Error("runtime went idle before producing a result.");
    }

    await runtime.poll();

    const result = runtime.takeCompletedTurnResult();
    if (result) {
      return result;
    }

    if (!runtime.isBusy()) {
      throw new Error("runtime went idle before producing a result.");
    }

    await waitForImmediate();
  }
}
