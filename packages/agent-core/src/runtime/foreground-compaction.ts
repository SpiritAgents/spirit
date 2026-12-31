import { type BackgroundCompaction, coversPrefix, adoptPrefix } from "./background-compaction.js";
import {
  didCompact,
  startSummary,
  settledLength,
  rebuildAfterCompaction,
  prepareHistoryForCompaction,
} from "./compaction.js";
import { MANUAL_COMPACTION_SKIPPED_STATUS } from "../compaction-ui-status.js";
import type { LlmMessage } from "../ports.js";

import { resolveHookSessionContext } from "../hooks/integration.js";
import { prepareToolOutputTruncationForToolAgentState } from "../tool-output-truncation.js";

import { renderError } from "./helpers.js";
import type {
  AgentRuntimeOptions,
  PendingForegroundCompaction,
  PendingManualForegroundCompaction,
  PendingAutoForegroundCompaction,
  RuntimeEvent,
  RuntimeManualForegroundCompactionResult,
  RuntimeTurnContext,
  RuntimeTurnResult,
  StartForegroundCompactionOptions,
} from "./types.js";

export interface ForegroundCompactionRuntime<Config, State, ToolRequest> {
  options: AgentRuntimeOptions<Config, State, ToolRequest>;
  background: BackgroundCompaction;
  historyStore: LlmMessage[];
  compactionTextStore: string;
  pendingForegroundCompaction: PendingForegroundCompaction<State, ToolRequest> | undefined;
  completedManualForegroundCompactionResultStore:
    | RuntimeManualForegroundCompactionResult
    | undefined;
  emitEvent(event: RuntimeEvent<ToolRequest>): void;
  completeTurn(result: RuntimeTurnResult<State, ToolRequest>): void;
  startToolAgentRoundAsync(
    state: State,
    pendingUserInput: string,
    turn: RuntimeTurnContext<ToolRequest>,
  ): void;
  startStreamingRound(
    state: State,
    pendingUserInput: string,
    turn: RuntimeTurnContext<ToolRequest>,
    emitBeginResponse: boolean,
  ): Promise<void>;
  takeCompletedManualForegroundCompactionResult():
    | RuntimeManualForegroundCompactionResult
    | undefined;
  isBusy(): boolean;
  poll(): Promise<void>;
  notifyStateChange(): void;
  stateChangeVersion(): number;
  waitForStateChange(observedVersion: number): Promise<void>;
  syncSessionTranscriptFromHistory(history?: readonly LlmMessage[]): Promise<string | undefined>;
}

function failForegroundCompactionTurn<Config, State, ToolRequest>(
  runtime: ForegroundCompactionRuntime<Config, State, ToolRequest>,
  pending: PendingAutoForegroundCompaction<State, ToolRequest>,
  error: string,
): void {
  const hadCompactionText = runtime.compactionTextStore.length > 0;
  runtime.compactionTextStore = "";
  if (hadCompactionText) {
    runtime.emitEvent({
      kind: "update-pending-assistant-compaction",
      text: "",
    });
  }
  runtime.completeTurn({
    kind: "failed",
    error,
    state: pending.retryState,
    requestTrace: [...pending.turn.requestTrace],
    toolExecutions: [...pending.turn.toolExecutions],
    compactions: [...pending.turn.compactions],
  });
}

function isToolAgentStateValue(value: unknown): value is import("../tool-agent.js").ToolAgentState {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Array.isArray((value as Record<string, unknown>).messages)
  );
}

export async function prepareStateForContextRetryAsync<Config, State, ToolRequest>(
  options: AgentRuntimeOptions<Config, State, ToolRequest>,
  state: State,
): Promise<{ state: State; changed: boolean }> {
  if (
    (!options.truncateStateForContextRetry && !options.persistToolOutputArchive) ||
    !isToolAgentStateValue(state)
  ) {
    return { state, changed: false };
  }

  const sessionId = resolveHookSessionContext(options).sessionId;
  const prepareOptions = {
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(options.persistToolOutputArchive !== undefined
      ? { persistArchive: options.persistToolOutputArchive }
      : {}),
  };
  const prepared = await prepareToolOutputTruncationForToolAgentState(state, prepareOptions);
  return { state: prepared.state as State, changed: prepared.changed };
}

const FOREGROUND_COMPACTION_THRESHOLD = 0.9;

export function shouldStartForegroundCompaction(
  inputTokens?: number,
  contextLength?: number,
): boolean {
  return (
    inputTokens !== undefined &&
    Number.isFinite(inputTokens) &&
    contextLength !== undefined &&
    Number.isFinite(contextLength) &&
    contextLength > 0 &&
    inputTokens >= contextLength * FOREGROUND_COMPACTION_THRESHOLD
  );
}

export function startForegroundCompactionAsync<Config, State, ToolRequest>(
  runtime: ForegroundCompactionRuntime<Config, State, ToolRequest>,
  input: StartForegroundCompactionOptions<State, ToolRequest>,
): void {
  runtime.compactionTextStore = "";
  const pending: PendingAutoForegroundCompaction<State, ToolRequest> = {
    kind: "auto-retry",
    pendingUserInput: input.pendingUserInput,
    retryState: input.retryState,
    turn: input.turn,
    trigger: input.trigger,
    toolTruncationApplied: input.toolTruncationApplied,
    resumeAsStreaming: input.resumeAsStreaming ?? false,
    streamingEmitBeginResponse: input.streamingEmitBeginResponse ?? true,
    compactedHistory: undefined,
    result: undefined,
    failure: undefined,
  };
  launchForegroundCompaction(runtime, pending);
}

export function startManualForegroundCompactionAsync<Config, State, ToolRequest>(
  runtime: ForegroundCompactionRuntime<Config, State, ToolRequest>,
): void {
  runtime.compactionTextStore = "";
  const pending: PendingManualForegroundCompaction = {
    kind: "manual",
    compactedHistory: undefined,
    result: undefined,
    failure: undefined,
  };
  launchForegroundCompaction(runtime, pending);
}

function launchForegroundCompaction<Config, State, ToolRequest>(
  runtime: ForegroundCompactionRuntime<Config, State, ToolRequest>,
  pending: PendingForegroundCompaction<State, ToolRequest>,
): void {
  runtime.pendingForegroundCompaction = pending;
  const progress = (text: string) => {
    if (runtime.pendingForegroundCompaction !== pending) return;
    runtime.compactionTextStore = text;
    runtime.emitEvent({ kind: "update-pending-assistant-compaction", text });
  };
  const background =
    pending.kind === "auto-retry" ? runtime.background.take(runtime.historyStore) : undefined;
  if (background) {
    pending.abortController = background.controller;
    background.onProgress = progress;
    if (!background.ready && background.text) progress(background.text);
  }

  void (async () => {
    try {
      const prepared = background && (await background.completion);
      if (runtime.pendingForegroundCompaction !== pending) return;
      if (
        background &&
        prepared &&
        pending.kind === "auto-retry" &&
        coversPrefix(background, runtime.historyStore)
      ) {
        // The fork predates the tool batch that may have caused the overflow.
        // Excerpt that suffix for the retry and keep full results in session history.
        if (pending.trigger.kind === "overflow") {
          const suffix = await prepareHistoryForCompaction(
            runtime,
            runtime.historyStore.slice(background.prefix.length),
            true,
          );
          if (runtime.pendingForegroundCompaction !== pending) return;
          pending.retryHistory = [...prepared.history, ...suffix];
        }
        pending.alreadyPresented = background.ready !== undefined;
        pending.compactedHistory = adoptPrefix(
          pending.turn,
          runtime.historyStore,
          background.prefix.length,
          prepared,
        );
        pending.result = prepared.record;
      } else {
        // A failed speculative request must not consume the foreground recovery attempt.
        if (background) progress("");
        const source = runtime.historyStore;
        const cut = pending.kind === "manual" ? source.length : settledLength(source, pending.turn);
        const controller = new AbortController();
        pending.abortController = controller;
        const job = startSummary(
          runtime,
          source.slice(0, cut),
          controller,
          pending.kind === "auto-retry" && pending.trigger.kind === "overflow",
          progress,
        );
        const result = await job;
        if (runtime.pendingForegroundCompaction !== pending) return;
        if (pending.kind === "auto-retry" && pending.turn.pendingMcpPromptStart !== undefined)
          pending.turn.pendingMcpPromptStart = result.history.length;
        pending.compactedHistory = [...result.history, ...source.slice(cut)];
        pending.result = result.record;
      }
      runtime.notifyStateChange();
    } catch (error: unknown) {
      if (runtime.pendingForegroundCompaction === pending) {
        pending.failure = renderError(error);
        runtime.notifyStateChange();
      }
    }
  })();
}

export async function pollPendingForegroundCompaction<Config, State, ToolRequest>(
  runtime: ForegroundCompactionRuntime<Config, State, ToolRequest>,
): Promise<void> {
  const pending = runtime.pendingForegroundCompaction;
  if (!pending || (pending.result === undefined && pending.failure === undefined)) {
    return;
  }

  runtime.pendingForegroundCompaction = undefined;
  if (pending.kind === "manual") {
    if (pending.failure !== undefined) {
      if (runtime.compactionTextStore)
        runtime.emitEvent({ kind: "update-pending-assistant-compaction", text: "" });
      runtime.emitEvent({
        kind: "replace-pending-assistant",
        text: `Compaction failed: ${pending.failure}`,
      });
      runtime.emitEvent({ kind: "assistant-response-completed" });
      runtime.compactionTextStore = "";
      runtime.completedManualForegroundCompactionResultStore = {
        kind: "failed",
        error: `Compaction failed: ${pending.failure}`,
      };
      return;
    }

    const result = pending.result;
    const compactedHistory = pending.compactedHistory;
    if (!result || !compactedHistory) {
      runtime.emitEvent({
        kind: "replace-pending-assistant",
        text: "Compaction failed: no valid result produced",
      });
      runtime.emitEvent({ kind: "assistant-response-completed" });
      runtime.compactionTextStore = "";
      runtime.completedManualForegroundCompactionResultStore = {
        kind: "failed",
        error: "Compaction failed: no valid result was produced",
      };
      return;
    }

    runtime.historyStore = compactedHistory;
    const compacted = didCompact(result);
    if (compacted) {
      runtime.options.nestedAgentsTracker?.resetForCompaction();
    }
    if (result.summary?.trim()) {
      runtime.compactionTextStore = result.summary;
      runtime.emitEvent({
        finalized: true,
        kind: "update-pending-assistant-compaction",
        text: runtime.compactionTextStore,
      });
    }

    runtime.emitEvent({
      kind: "replace-pending-assistant",
      text: !compacted
        ? MANUAL_COMPACTION_SKIPPED_STATUS
        : result.droppedMessages === 0
          ? `Compaction complete: context messages ${result.beforeLength} -> ${result.afterLength}.`
          : `Compaction complete: context messages ${result.beforeLength} -> ${result.afterLength}, merged ${result.droppedMessages} history messages.`,
    });
    runtime.emitEvent({ kind: "assistant-response-completed" });
    runtime.compactionTextStore = "";
    runtime.completedManualForegroundCompactionResultStore = {
      kind: "completed",
      result,
    };
    return;
  }

  const reason =
    pending.trigger.kind === "overflow"
      ? pending.trigger.error
      : "Foreground compaction threshold reached";
  if (pending.failure !== undefined) {
    failForegroundCompactionTurn(
      runtime,
      pending,
      `Context compaction failed: ${pending.failure} | ${reason}`,
    );
    return;
  }

  const result = pending.result;
  const compactedHistory = pending.compactedHistory;
  if (!result || !compactedHistory) {
    failForegroundCompactionTurn(
      runtime,
      pending,
      `Context compaction failed: no valid result was produced | ${reason}`,
    );
    return;
  }

  runtime.historyStore = compactedHistory;
  const compacted = didCompact(result);
  if (compacted) {
    runtime.options.nestedAgentsTracker?.resetForCompaction();
  }
  pending.turn.compactions.push(result);

  if (!compacted && !pending.toolTruncationApplied) {
    failForegroundCompactionTurn(
      runtime,
      pending,
      `Context limit detected, but history cannot be compacted further. ${reason}`,
    );
    return;
  }

  if (!pending.alreadyPresented && result.summary?.trim()) {
    runtime.compactionTextStore = result.summary;
    runtime.emitEvent({
      finalized: true,
      kind: "update-pending-assistant-compaction",
      text: runtime.compactionTextStore,
    });
  }

  const nextState = compacted
    ? rebuildAfterCompaction(
        runtime,
        pending.retryState,
        pending.pendingUserInput,
        pending.turn,
        pending.retryHistory,
      )
    : pending.retryState;

  if (pending.resumeAsStreaming) {
    await runtime.startStreamingRound(
      nextState,
      pending.pendingUserInput,
      pending.turn,
      pending.streamingEmitBeginResponse,
    );
    return;
  }

  runtime.startToolAgentRoundAsync(nextState, pending.pendingUserInput, pending.turn);
}

export async function waitForCompletedManualForegroundCompactionResult<Config, State, ToolRequest>(
  runtime: ForegroundCompactionRuntime<Config, State, ToolRequest>,
): Promise<RuntimeManualForegroundCompactionResult> {
  while (true) {
    const existing = runtime.takeCompletedManualForegroundCompactionResult();
    if (existing) {
      return existing;
    }

    if (!runtime.isBusy()) {
      throw new Error("runtime went idle before producing a manual compaction result.");
    }

    const observedVersion = runtime.stateChangeVersion();
    await runtime.poll();

    const result = runtime.takeCompletedManualForegroundCompactionResult();
    if (result) {
      return result;
    }

    if (!runtime.isBusy()) {
      throw new Error("runtime went idle before producing a manual compaction result.");
    }

    await runtime.waitForStateChange(observedVersion);
  }
}
