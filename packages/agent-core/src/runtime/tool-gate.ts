import { describeError } from "../errors.js";
import {
  hookDeniedToolOutput,
  postHookToolInputFromPreGate,
  resolveDescribedApprovalGate,
  runPreToolUseGate,
  type PreToolUseGateResult,
  type ToolHookRuntime,
} from "../hooks/tool-hooks.js";
import type {
  AskQuestionsRequest,
  AuthorizationDecision,
  JsonObject,
  LlmMessage,
  PermissionMemoryTarget,
  ToolApprovalPrompt,
  ToolCallRequest,
  ToolExecutionHostUi,
  ToolExecutor,
} from "../ports.js";
import type { NestedAgentsNotification } from "../nested-agents.js";
import { prepareAndSyncRuntimeToolResultToHistory } from "./tool-output-append.js";
import type { AgentRuntimeOptions, RuntimeTurnContext, RuntimeTurnResult } from "./types.js";

export type ToolCallGateDenialKind =
  | "hook"
  | "authorization-error"
  | "permission-rule"
  | "unsupported-questions";

export type ToolCallGateOutcome<ToolRequest> =
  | {
      kind: "schema-error";
      error: unknown;
      outputText: string;
    }
  | {
      kind: "denied";
      request: ToolRequest;
      reasonKind: ToolCallGateDenialKind;
      outputText: string;
      preGate?: PreToolUseGateResult<ToolRequest>;
    }
  | {
      kind: "needs-questions";
      request: ToolRequest;
      questions: AskQuestionsRequest;
      preGate: PreToolUseGateResult<ToolRequest>;
      effectiveToolInput: JsonObject;
    }
  | {
      kind: "needs-approval";
      request: ToolRequest;
      prompt: ToolApprovalPrompt;
      rememberTarget?: PermissionMemoryTarget;
      preGate: PreToolUseGateResult<ToolRequest>;
      effectiveToolInput: JsonObject;
    }
  | {
      kind: "authorized";
      request: ToolRequest;
      preGate: PreToolUseGateResult<ToolRequest>;
      effectiveToolInput: JsonObject;
    };

export interface GateToolCallInput<ToolRequest> {
  toolExecutor: ToolExecutor<ToolRequest>;
  hookRuntime: ToolHookRuntime<ToolRequest>;
  call: ToolCallRequest;
  /** Custom parser for the initial call and PreToolUse updatedInput re-parses (defaults to `toolExecutor.requestFromFunctionCall`). */
  parseRequest?: (argumentsJson: string) => Promise<ToolRequest>;
  /** Already-parsed request (used by Code Mode inner execution after emitting started). */
  preParsedRequest?: ToolRequest;
  /** Reused PreToolUse result from an early-stream speculative gate. */
  earlyPreGate?: PreToolUseGateResult<ToolRequest>;
  /** Attach toolCallId/toolName metadata immediately after parsing (default: true). */
  attachMetadata?: boolean;
  /** Whether `need-questions` is permitted (true for Code Mode tool calls inside `execute`, false for direct tool calls). */
  allowQuestions?: boolean;
  /** Called once the request passes parse + PreToolUse allow, right before authorization. */
  onAuthorizedParse?: (request: ToolRequest) => void;
}

/**
 * Single tool-call gate pipeline: parse -> attachRequestMetadata -> PreToolUse hook ->
 * authorize -> approval/question resolution.
 */
export async function gateToolCall<ToolRequest>(
  input: GateToolCallInput<ToolRequest>,
): Promise<ToolCallGateOutcome<ToolRequest>> {
  const { toolExecutor, hookRuntime, call } = input;
  const attachMetadata = input.attachMetadata !== false;
  const parseRequest =
    input.parseRequest ??
    ((argumentsJson: string) => toolExecutor.requestFromFunctionCall(call.name, argumentsJson));

  const parseWithMetadata = async (argumentsJson: string): Promise<ToolRequest> => {
    const parsed = await parseRequest(argumentsJson);
    if (!attachMetadata) {
      return parsed;
    }
    return (
      toolExecutor.attachRequestMetadata?.(parsed, {
        toolCallId: call.id,
        toolName: call.name,
      }) ?? parsed
    );
  };

  let request: ToolRequest;
  let preGate: PreToolUseGateResult<ToolRequest>;

  try {
    if (input.earlyPreGate?.kind === "denied") {
      const requestForFailure =
        input.preParsedRequest ?? (await parseWithMetadata(call.argumentsJson));
      return {
        kind: "denied",
        request: requestForFailure,
        reasonKind: "hook",
        outputText: `[hook denied] ${hookDeniedToolOutput(input.earlyPreGate.error)}`,
        preGate: input.earlyPreGate,
      };
    }

    if (input.earlyPreGate) {
      preGate = input.earlyPreGate;
      request = input.earlyPreGate.request;
    } else {
      const initialRequest =
        input.preParsedRequest ?? (await parseWithMetadata(call.argumentsJson));
      preGate = await runPreToolUseGate(
        hookRuntime,
        call,
        initialRequest,
        input.parseRequest
          ? (updatedInput) => parseWithMetadata(JSON.stringify(updatedInput))
          : undefined,
      );
      if (preGate.kind === "denied") {
        return {
          kind: "denied",
          request: initialRequest,
          reasonKind: "hook",
          outputText: `[hook denied] ${hookDeniedToolOutput(preGate.error)}`,
          preGate,
        };
      }
      request = preGate.request;
    }
  } catch (error) {
    return {
      kind: "schema-error",
      error,
      outputText: `[tool schema error] ${describeError(error)}`,
    };
  }

  input.onAuthorizedParse?.(request);

  const effectiveToolInput = postHookToolInputFromPreGate(preGate, call.argumentsJson);

  let authorization: AuthorizationDecision;
  try {
    authorization = await toolExecutor.authorize(request);
  } catch (error) {
    return {
      kind: "denied",
      request,
      reasonKind: "authorization-error",
      outputText: `[authorization error] ${describeError(error)}`,
      preGate,
    };
  }

  if (authorization.kind === "need-questions") {
    if (input.allowQuestions) {
      return {
        kind: "needs-questions",
        request,
        questions: authorization.questions,
        preGate,
        effectiveToolInput,
      };
    }
    return {
      kind: "denied",
      request,
      reasonKind: "unsupported-questions",
      outputText: "[authorization error] Interactive questions are only supported inside execute.",
      preGate,
    };
  }

  const gateResolution = await resolveDescribedApprovalGate(toolExecutor, preGate, authorization);
  if (gateResolution?.kind === "denied") {
    return {
      kind: "denied",
      request,
      reasonKind: "permission-rule",
      outputText: `[denied by permission rule] ${gateResolution.reason}`,
      preGate,
    };
  }

  if (gateResolution?.kind === "needs-approval") {
    return {
      kind: "needs-approval",
      request,
      prompt: gateResolution.gate.prompt,
      ...(gateResolution.gate.rememberTarget !== undefined
        ? { rememberTarget: gateResolution.gate.rememberTarget }
        : {}),
      preGate,
      effectiveToolInput,
    };
  }

  return {
    kind: "authorized",
    request,
    preGate,
    effectiveToolInput,
  };
}

export interface CommitToolOutcomeRuntime<Config, State, ToolRequest> {
  options: AgentRuntimeOptions<Config, State, ToolRequest>;
  historyStore: LlmMessage[];
  takeCodeModeNestedAgentsNotifications(
    toolCallId: string,
  ): readonly NestedAgentsNotification[] | undefined;
  appendToolResultToState(state: State, toolCallId: string, content: string): State;
  consumeCodeModeFinishTaskResult(
    outerToolCallId: string,
    execution: { failed: boolean; hostUi?: ToolExecutionHostUi },
    state: State,
    turn: RuntimeTurnContext<ToolRequest>,
  ): RuntimeTurnResult<State, ToolRequest> | undefined;
}

export interface CommitToolOutcomeInput<State, ToolRequest> {
  state: State;
  toolCallId: string;
  toolName: string;
  request: ToolRequest;
  summaryText: string;
  failed: boolean;
  outputBudgetManaged?: boolean;
  hostUi?: ToolExecutionHostUi;
  turn: RuntimeTurnContext<ToolRequest>;
  /** When provided, builds the next state after syncing history instead of calling `appendToolResultToState`. */
  buildNextState?: (preparedOutput: string) => State;
}

export type CommittedToolOutcome<State, ToolRequest> =
  | {
      kind: "finished-turn";
      state: State;
      result: RuntimeTurnResult<State, ToolRequest>;
    }
  | {
      kind: "continue";
      state: State;
    };

/**
 * Single tail commit for a completed tool call: truncates/syncs output to history, appends to
 * model state, and checks whether Code Mode `finish_task` terminated the turn.
 */
export async function commitToolOutcome<Config, State, ToolRequest>(
  runtime: CommitToolOutcomeRuntime<Config, State, ToolRequest>,
  input: CommitToolOutcomeInput<State, ToolRequest>,
): Promise<CommittedToolOutcome<State, ToolRequest>> {
  const preparedOutput = await prepareAndSyncRuntimeToolResultToHistory(
    runtime,
    input.toolCallId,
    input.summaryText,
    {
      toolName: input.toolName,
      request: input.request,
      failed: input.failed,
      ...(input.outputBudgetManaged === true ? { outputBudgetManaged: true } : {}),
    },
  );
  const nextState = input.buildNextState
    ? input.buildNextState(preparedOutput)
    : runtime.appendToolResultToState(input.state, input.toolCallId, preparedOutput);

  const finishTurnResult = runtime.consumeCodeModeFinishTaskResult(
    input.toolCallId,
    {
      failed: input.failed,
      ...(input.hostUi ? { hostUi: input.hostUi } : {}),
    },
    nextState,
    input.turn,
  );
  if (finishTurnResult) {
    return {
      kind: "finished-turn",
      state: nextState,
      result: finishTurnResult,
    };
  }

  return {
    kind: "continue",
    state: nextState,
  };
}
