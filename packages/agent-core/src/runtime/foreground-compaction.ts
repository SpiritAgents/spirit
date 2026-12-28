import { findLastMatchingIndex } from "../tool-agent.js";
import { MANUAL_COMPACTION_SKIPPED_STATUS } from "../compaction-ui-status.js";
import type { ForegroundCompactionContext, LlmMessage } from "../ports.js";
import { findCompactSummaryTextInHistory } from "../provider-transport.js";
import { resolveHookSessionContext } from "../hooks/integration.js";
import {
  prepareToolOutputTruncationForHistory,
  prepareToolOutputTruncationForToolAgentState,
} from "../tool-output-truncation.js";

import { buildToolContinuationStateFromHistory, cloneHistory, renderError } from "./helpers.js";
import type {
  AgentRuntimeOptions,
  PendingForegroundCompaction,
  PendingManualForegroundCompaction,
  PendingAutoForegroundCompaction,
  RuntimeCompactionRecord,
  RuntimeEvent,
  RuntimeManualForegroundCompactionResult,
  RuntimeTurnContext,
  RuntimeTurnResult,
  StartForegroundCompactionOptions,
} from "./types.js";

export interface ForegroundCompactionRuntime<Config, State, ToolRequest> {
  options: AgentRuntimeOptions<Config, State, ToolRequest>;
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

function buildCompactionRecord(
  result: {
    droppedMessages: number;
    beforeLength: number;
    afterLength: number;
  },
  summary: string | undefined,
  transcriptDirPath: string | undefined,
): RuntimeCompactionRecord {
  return {
    droppedMessages: result.droppedMessages,
    beforeLength: result.beforeLength,
    afterLength: result.afterLength,
    ...(summary !== undefined ? { summary } : {}),
    ...(transcriptDirPath !== undefined ? { transcriptDirPath } : {}),
  };
}

function shouldPrepareToolOutputTruncation<Config, State, ToolRequest>(
  runtime: ForegroundCompactionRuntime<Config, State, ToolRequest>,
): boolean {
  return (
    runtime.options.truncateHistoryForForegroundCompaction !== undefined ||
    runtime.options.persistToolOutputArchive !== undefined
  );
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

async function prepareHistoryForForegroundCompaction<Config, State, ToolRequest>(
  runtime: ForegroundCompactionRuntime<Config, State, ToolRequest>,
  archiveSourceHistory: LlmMessage[],
  overflow: boolean,
): Promise<LlmMessage[]> {
  if (!overflow && !shouldPrepareToolOutputTruncation(runtime)) {
    return cloneHistory(archiveSourceHistory);
  }

  // A batch can overflow even if each result fits the normal injection limit.
  // Share 4 KiB across recovery excerpts, with room for each archive reference.
  const toolCount = overflow ? archiveSourceHistory.filter((m) => m.role === "tool").length : 0;
  const sessionId = resolveHookSessionContext(runtime.options).sessionId;
  const prepareOptions = {
    ...(toolCount ? { maxBytes: Math.max(1024, Math.floor(4096 / toolCount)) } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(runtime.options.persistToolOutputArchive !== undefined
      ? { persistArchive: runtime.options.persistToolOutputArchive }
      : {}),
  };
  const prepared = await prepareToolOutputTruncationForHistory(
    archiveSourceHistory,
    prepareOptions,
  );
  return cloneHistory(prepared.history);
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
  const abortController = new AbortController();
  pending.abortController = abortController;

  void (async () => {
    try {
      // Unsent prompts, attachments and injected context must survive as native
      // messages. Complete tool batches belong to the summarized prefix.
      const source = runtime.historyStore;
      const cut =
        pending.kind === "manual"
          ? source.length
          : (pending.turn.pendingMcpPromptStart ??
            findLastMatchingIndex(
              source,
              (message) => message.role === "assistant" || message.role === "tool",
            ) + 1);
      const archiveSourceHistory = source.slice(0, cut);
      const overflow = pending.kind === "auto-retry" && pending.trigger.kind === "overflow";
      const history = await prepareHistoryForForegroundCompaction(
        runtime,
        archiveSourceHistory,
        overflow,
      );
      abortController.signal.throwIfAborted();
      const transcriptDirPath = await runtime.syncSessionTranscriptFromHistory(source);
      abortController.signal.throwIfAborted();
      const compactionContext: ForegroundCompactionContext = {
        overflow,
        ...(transcriptDirPath !== undefined ? { transcriptDirPath } : {}),
        signal: abortController.signal,
      };

      const result = await runtime.options.llmTransport.compactForeground(
        runtime.options.config,
        history,
        (chunk) => {
          if (runtime.pendingForegroundCompaction !== pending || !chunk) {
            return;
          }

          runtime.compactionTextStore += chunk;
          runtime.emitEvent({
            kind: "update-pending-assistant-compaction",
            text: runtime.compactionTextStore,
          });
        },
        compactionContext,
      );

      if (runtime.pendingForegroundCompaction !== pending) {
        return;
      }

      const summary =
        result.droppedMessages > 0 ? findCompactSummaryTextInHistory(history) : undefined;
      if (pending.kind === "auto-retry" && pending.turn.pendingMcpPromptStart !== undefined) {
        pending.turn.pendingMcpPromptStart = history.length;
      }
      pending.compactedHistory = [...history, ...source.slice(cut)];
      pending.result = buildCompactionRecord(result, summary, transcriptDirPath);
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
    if (result.droppedMessages > 0) {
      runtime.options.nestedAgentsTracker?.resetForCompaction();
    }
    if (result.summary?.trim() && runtime.compactionTextStore !== result.summary) {
      runtime.compactionTextStore = result.summary;
      runtime.emitEvent({
        kind: "update-pending-assistant-compaction",
        text: runtime.compactionTextStore,
      });
    }

    runtime.emitEvent({
      kind: "replace-pending-assistant",
      text:
        result.droppedMessages === 0
          ? MANUAL_COMPACTION_SKIPPED_STATUS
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
  if (result.droppedMessages > 0) {
    runtime.options.nestedAgentsTracker?.resetForCompaction();
  }
  pending.turn.compactions.push(result);

  if (result.droppedMessages === 0 && !pending.toolTruncationApplied) {
    failForegroundCompactionTurn(
      runtime,
      pending,
      `Context limit detected, but history cannot be compacted further. ${reason}`,
    );
    return;
  }

  if (result.summary?.trim() && runtime.compactionTextStore !== result.summary) {
    runtime.compactionTextStore = result.summary;
    runtime.emitEvent({
      kind: "update-pending-assistant-compaction",
      text: runtime.compactionTextStore,
    });
  }

  let nextState = pending.retryState;
  if (result.droppedMessages > 0) {
    const retry = pending.turn.emptyAssistantRetry;
    const history = retry ? [...runtime.historyStore, retry] : runtime.historyStore;
    if (runtime.options.rebuildRetryStateAfterForegroundCompaction) {
      nextState = runtime.options.rebuildRetryStateAfterForegroundCompaction(
        history,
        pending.pendingUserInput,
        pending.retryState,
      );
    } else if (retry) {
      nextState = buildToolContinuationStateFromHistory(
        runtime.options,
        history,
        pending.pendingUserInput,
      );
    } else {
      nextState = runtime.options.createToolAgentState(history, pending.pendingUserInput);
    }
  }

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
