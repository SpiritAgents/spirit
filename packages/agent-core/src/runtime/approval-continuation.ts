import type { NestedAgentsNotification } from "../nested-agents.js";
import type { LlmMessage, ToolExecutionHostUi } from "../ports.js";
import {
  enqueueDeferredToolOutputGuidance,
  enqueueDeferredUserGuidance,
  formatApprovalRejectionText,
} from "./helpers.js";
import type { ToolExecutionResult } from "./tool-execution.js";
import { commitToolOutcome } from "./tool-gate.js";
import { buildRuntimeToolExecution, commitSyntheticToolExecutionFailure } from "./turn-machine.js";
import type {
  AgentRuntimeOptions,
  FormalPendingApprovalState,
  QueuePendingToolCallContinuationOptions,
  RuntimeApprovalDecision,
  RuntimeEvent,
  RuntimeTurnContext,
  RuntimeTurnResult,
  ScheduleBackgroundToolExecutionOptions,
} from "./types.js";

export interface ApprovalContinuationRuntime<Config, State, ToolRequest> {
  readonly options: AgentRuntimeOptions<Config, State, ToolRequest>;
  readonly historyStore: LlmMessage[];
  emitEvent(event: RuntimeEvent<ToolRequest>): void;
  resolveTurnToolState(turn: RuntimeTurnContext<ToolRequest>, fallback: State): State;
  advanceTurnToolState(turn: RuntimeTurnContext<ToolRequest>, state: State): void;
  scheduleBackgroundToolExecutionAsync(
    input: ScheduleBackgroundToolExecutionOptions<State, ToolRequest>,
  ): void;
  queuePendingToolCallContinuation(
    input: QueuePendingToolCallContinuationOptions<State, ToolRequest>,
  ): void;
  performToolExecution(
    request: ToolRequest,
    toolName: string,
    toolCallId?: string,
  ): Promise<ToolExecutionResult>;
  takeCodeModeNestedAgentsNotifications(toolCallId: string): readonly NestedAgentsNotification[];
  consumeCodeModeFinishTaskResult(
    outerToolCallId: string,
    execution: { failed: boolean; hostUi?: ToolExecutionHostUi },
    state: State,
    turn: RuntimeTurnContext<ToolRequest>,
  ): RuntimeTurnResult<State, ToolRequest> | undefined;
  completeTurn(
    result: RuntimeTurnResult<State, ToolRequest>,
    options?: { viaFinishTask?: boolean },
  ): void;
  startStreamingRound(
    state: State,
    pendingUserInput: string,
    turn: RuntimeTurnContext<ToolRequest>,
    emitBeginResponse: boolean,
  ): Promise<void>;
  startToolAgentRoundAsync(
    state: State,
    pendingUserInput: string,
    turn: RuntimeTurnContext<ToolRequest>,
    emptyAssistantRetries?: number,
  ): void;
  appendToolResultMessageWithOutputTruncation(
    state: State,
    toolCallId: string,
    content: string,
  ): Promise<State>;
  resumeToolTurnAfterResolvedDenial(
    turn: RuntimeTurnContext<ToolRequest>,
    pendingUserInput: string,
    resumeAsStreaming: boolean,
    streamingEmitBeginResponse: boolean,
  ): Promise<void>;
}

export async function continueAllowedFormalApproval<Config, State, ToolRequest>(
  runtime: ApprovalContinuationRuntime<Config, State, ToolRequest>,
  pending: FormalPendingApprovalState<State, ToolRequest>,
  decision: Extract<RuntimeApprovalDecision, { kind: "allow" }>,
): Promise<void> {
  if (decision.remember && pending.rememberTarget !== undefined) {
    await runtime.options.toolExecutor.rememberApproval(pending.rememberTarget, decision.remember);
  }

  if (runtime.options.toolExecutor.shouldExecuteInBackground?.(pending.request) ?? false) {
    const executionState = runtime.resolveTurnToolState(pending.turn, pending.state);
    runtime.scheduleBackgroundToolExecutionAsync({
      pendingUserInput: pending.pendingUserInput,
      state: executionState,
      request: pending.request,
      toolCallId: pending.toolCallId,
      toolName: pending.toolName,
      argumentsJson: pending.argumentsJson,
      turn: pending.turn,
      resumeAsStreaming: pending.resumeAsStreaming,
      streamingEmitBeginResponse: pending.streamingEmitBeginResponse,
      ...(pending.earlyToolExecutions ? { earlyToolExecutions: pending.earlyToolExecutions } : {}),
    });
    if (pending.remainingCalls.length > 0) {
      runtime.queuePendingToolCallContinuation({
        state: executionState,
        pendingUserInput: pending.pendingUserInput,
        calls: pending.remainingCalls,
        turn: pending.turn,
        resumeAsStreaming: pending.resumeAsStreaming,
        streamingEmitBeginResponse: pending.streamingEmitBeginResponse,
        ...(pending.earlyToolExecutions
          ? { earlyToolExecutions: pending.earlyToolExecutions }
          : {}),
      });
    }
    return;
  }

  const execution = await runtime.performToolExecution(
    pending.request,
    pending.toolName,
    pending.toolCallId,
  );
  const finished = buildRuntimeToolExecution({
    toolCallId: pending.toolCallId,
    toolName: pending.toolName,
    request: pending.request,
    output: execution.output,
    failed: execution.failed,
  });
  pending.turn.toolExecutions.push(finished);
  runtime.emitEvent({ kind: "tool-execution-finished", execution: finished });
  enqueueDeferredToolOutputGuidance(pending.turn, pending.toolName, execution.output);

  const committed = await commitToolOutcome(
    {
      options: runtime.options,
      historyStore: runtime.historyStore,
      takeCodeModeNestedAgentsNotifications: (id) =>
        runtime.takeCodeModeNestedAgentsNotifications(id),
      appendToolResultToState: (state, toolCallId, content) =>
        runtime.options.appendToolResultMessage(state, toolCallId, content),
      consumeCodeModeFinishTaskResult: (outerToolCallId, exec, state, turn) =>
        runtime.consumeCodeModeFinishTaskResult(outerToolCallId, exec, state, turn),
    },
    {
      state: pending.state,
      toolCallId: pending.toolCallId,
      toolName: pending.toolName,
      request: pending.request,
      summaryText: execution.output.summaryText,
      failed: execution.failed,
      ...(execution.output.execution?.outputBudgetManaged === true
        ? { outputBudgetManaged: true }
        : {}),
      ...(execution.output.hostUi ? { hostUi: execution.output.hostUi } : {}),
      turn: pending.turn,
    },
  );
  if (committed.kind === "finished-turn") {
    runtime.completeTurn(committed.result, { viaFinishTask: true });
    return;
  }

  if (pending.remainingCalls.length > 0) {
    runtime.queuePendingToolCallContinuation({
      state: committed.state,
      pendingUserInput: pending.pendingUserInput,
      calls: pending.remainingCalls,
      turn: pending.turn,
      resumeAsStreaming: pending.resumeAsStreaming,
      streamingEmitBeginResponse: pending.streamingEmitBeginResponse,
      ...(pending.earlyToolExecutions ? { earlyToolExecutions: pending.earlyToolExecutions } : {}),
    });
    return;
  }

  if (pending.resumeAsStreaming) {
    await runtime.startStreamingRound(
      committed.state,
      pending.pendingUserInput,
      pending.turn,
      pending.streamingEmitBeginResponse,
    );
    return;
  }

  runtime.startToolAgentRoundAsync(committed.state, pending.pendingUserInput, pending.turn);
}

export async function continueRejectedFormalApproval<Config, State, ToolRequest>(
  runtime: ApprovalContinuationRuntime<Config, State, ToolRequest>,
  pending: FormalPendingApprovalState<State, ToolRequest>,
  decision: Extract<RuntimeApprovalDecision, { kind: "deny" | "guidance" }>,
): Promise<void> {
  const rejectionText = formatApprovalRejectionText(decision);
  commitSyntheticToolExecutionFailure(
    runtime,
    pending.turn,
    pending.request,
    pending.toolCallId,
    pending.toolName,
    rejectionText,
  );
  const resumedState = await runtime.appendToolResultMessageWithOutputTruncation(
    pending.state,
    pending.toolCallId,
    rejectionText,
  );
  runtime.advanceTurnToolState(pending.turn, resumedState);

  const hasGuidanceMessage = decision.kind === "guidance" && decision.userMessage.trim().length > 0;
  if (hasGuidanceMessage) {
    enqueueDeferredUserGuidance(pending.turn, decision.userMessage.trim());
  }

  if (pending.remainingCalls.length > 0) {
    runtime.queuePendingToolCallContinuation({
      state: resumedState,
      pendingUserInput: pending.pendingUserInput,
      calls: pending.remainingCalls,
      turn: pending.turn,
      resumeAsStreaming: pending.resumeAsStreaming,
      streamingEmitBeginResponse: pending.streamingEmitBeginResponse,
      ...(pending.earlyToolExecutions ? { earlyToolExecutions: pending.earlyToolExecutions } : {}),
    });
    return;
  }

  await runtime.resumeToolTurnAfterResolvedDenial(
    pending.turn,
    pending.pendingUserInput,
    pending.resumeAsStreaming,
    hasGuidanceMessage ? true : pending.streamingEmitBeginResponse,
  );
}
