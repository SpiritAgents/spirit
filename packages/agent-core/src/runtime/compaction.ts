import { MANUAL_COMPACTION_SKIPPED_STATUS } from "../compaction-ui-status.js";
import type { CompactHistoryManualContext, LlmMessage } from "../ports.js";
import { findCompactSummaryTextInHistory } from "../provider-transport.js";
import { resolveHookSessionContext } from "../hooks/integration.js";
import {
  prepareToolOutputTruncationForHistory,
  prepareToolOutputTruncationForToolAgentState,
} from "../tool-output-truncation.js";

import { cloneHistory, renderError } from "./helpers.js";
import type {
  AgentRuntimeOptions,
  PendingHistoryCompaction,
  PendingManualHistoryCompaction,
  PendingAutoHistoryCompaction,
  RuntimeCompactionRecord,
  RuntimeEvent,
  RuntimeManualHistoryCompactionResult,
  RuntimeTurnContext,
  RuntimeTurnResult,
  StartHistoryCompactionOptions,
} from "./types.js";

export interface CompactionRuntime<Config, State, ToolRequest> {
  options: AgentRuntimeOptions<Config, State, ToolRequest>;
  historyStore: LlmMessage[];
  compactionTextStore: string;
  pendingHistoryCompaction: PendingHistoryCompaction<State, ToolRequest> | undefined;
  completedManualHistoryCompactionResultStore: RuntimeManualHistoryCompactionResult | undefined;
  emitEvent(event: RuntimeEvent<ToolRequest>): void;
  completeTurn(result: RuntimeTurnResult<State, ToolRequest>): void;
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
  takeCompletedManualHistoryCompactionResult(): RuntimeManualHistoryCompactionResult | undefined;
  isBusy(): boolean;
  poll(): Promise<void>;
  notifyStateChange(): void;
  stateChangeVersion(): number;
  waitForStateChange(observedVersion: number): Promise<void>;
  syncSessionTranscriptFromHistory(history?: readonly LlmMessage[]): Promise<string | undefined>;
}

function failAutoCompactionTurn<Config, State, ToolRequest>(
  runtime: CompactionRuntime<Config, State, ToolRequest>,
  pending: PendingAutoHistoryCompaction<State, ToolRequest>,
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
  runtime: CompactionRuntime<Config, State, ToolRequest>,
): boolean {
  return (
    runtime.options.truncateHistoryForCompaction !== undefined ||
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

async function prepareHistoryForCompaction<Config, State, ToolRequest>(
  runtime: CompactionRuntime<Config, State, ToolRequest>,
  archiveSourceHistory: LlmMessage[],
): Promise<LlmMessage[]> {
  if (!shouldPrepareToolOutputTruncation(runtime)) {
    return cloneHistory(archiveSourceHistory);
  }

  const sessionId = resolveHookSessionContext(runtime.options).sessionId;
  const prepareOptions = {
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

export async function compactHistoryImmediate<Config, State, ToolRequest>(
  runtime: CompactionRuntime<Config, State, ToolRequest>,
): Promise<RuntimeCompactionRecord> {
  const archiveSourceHistory = cloneHistory(runtime.historyStore);
  const transcriptDirPath = await runtime.syncSessionTranscriptFromHistory(archiveSourceHistory);
  const historyForCompaction = await prepareHistoryForCompaction(runtime, archiveSourceHistory);
  runtime.historyStore = cloneHistory(historyForCompaction);

  const compactionContext: CompactHistoryManualContext | undefined =
    transcriptDirPath !== undefined ? { transcriptDirPath } : undefined;

  const result = await runtime.options.llmTransport.compactHistoryManual(
    runtime.options.config,
    runtime.historyStore,
    undefined,
    compactionContext,
  );
  if (result.droppedMessages > 0) {
    runtime.options.nestedAgentsTracker?.resetForCompaction();
  }
  const summary = findCompactSummaryTextInHistory(runtime.historyStore);
  return buildCompactionRecord(result, summary, transcriptDirPath);
}

export function startHistoryCompactionAsync<Config, State, ToolRequest>(
  runtime: CompactionRuntime<Config, State, ToolRequest>,
  input: StartHistoryCompactionOptions<State, ToolRequest>,
): void {
  runtime.compactionTextStore = "";
  const pending: PendingAutoHistoryCompaction<State, ToolRequest> = {
    kind: "auto-retry",
    pendingUserInput: input.pendingUserInput,
    retryState: input.retryState,
    turn: input.turn,
    originalError: input.originalError,
    toolTruncationApplied: input.toolTruncationApplied,
    resumeAsStreaming: input.resumeAsStreaming ?? false,
    streamingEmitBeginResponse: input.streamingEmitBeginResponse ?? true,
    compactedHistory: undefined,
    result: undefined,
    failure: undefined,
  };
  runtime.pendingHistoryCompaction = pending;

  void (async () => {
    try {
      const archiveSourceHistory = cloneHistory(runtime.historyStore);
      const historyForCompaction = await prepareHistoryForCompaction(runtime, archiveSourceHistory);
      runtime.historyStore = cloneHistory(historyForCompaction);
      launchHistoryCompaction(runtime, pending, historyForCompaction, archiveSourceHistory);
    } catch (error: unknown) {
      if (runtime.pendingHistoryCompaction !== pending) {
        return;
      }
      pending.failure = renderError(error);
      runtime.notifyStateChange();
    }
  })();
}

export function startManualHistoryCompactionAsync<Config, State, ToolRequest>(
  runtime: CompactionRuntime<Config, State, ToolRequest>,
): void {
  runtime.compactionTextStore = "";
  const pending: PendingManualHistoryCompaction = {
    kind: "manual",
    compactedHistory: undefined,
    result: undefined,
    failure: undefined,
  };
  runtime.pendingHistoryCompaction = pending;

  void (async () => {
    try {
      const archiveSourceHistory = cloneHistory(runtime.historyStore);
      const historyForCompaction = await prepareHistoryForCompaction(runtime, archiveSourceHistory);
      runtime.historyStore = cloneHistory(historyForCompaction);
      launchHistoryCompaction(runtime, pending, historyForCompaction, archiveSourceHistory);
    } catch (error: unknown) {
      if (runtime.pendingHistoryCompaction !== pending) {
        return;
      }
      pending.failure = renderError(error);
      runtime.notifyStateChange();
    }
  })();
}

export function launchHistoryCompaction<Config, State, ToolRequest>(
  runtime: CompactionRuntime<Config, State, ToolRequest>,
  pending: PendingHistoryCompaction<State, ToolRequest>,
  history: LlmMessage[],
  archiveSourceHistory: LlmMessage[],
): void {
  runtime.pendingHistoryCompaction = pending;
  const abortController = new AbortController();
  pending.abortController = abortController;

  void (async () => {
    try {
      const transcriptDirPath =
        await runtime.syncSessionTranscriptFromHistory(archiveSourceHistory);
      const compactionContext: CompactHistoryManualContext = {
        ...(transcriptDirPath !== undefined ? { transcriptDirPath } : {}),
        signal: abortController.signal,
      };

      const result = await runtime.options.llmTransport.compactHistoryManual(
        runtime.options.config,
        history,
        (chunk) => {
          if (runtime.pendingHistoryCompaction !== pending || !chunk) {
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

      if (runtime.pendingHistoryCompaction !== pending) {
        return;
      }

      const summary = findCompactSummaryTextInHistory(history);
      pending.compactedHistory = cloneHistory(history);
      pending.result = buildCompactionRecord(result, summary, transcriptDirPath);
      runtime.notifyStateChange();
    } catch (error: unknown) {
      if (runtime.pendingHistoryCompaction === pending) {
        pending.failure = renderError(error);
        runtime.notifyStateChange();
      }
    }
  })();
}

export async function pollPendingHistoryCompaction<Config, State, ToolRequest>(
  runtime: CompactionRuntime<Config, State, ToolRequest>,
): Promise<void> {
  const pending = runtime.pendingHistoryCompaction;
  if (!pending || (pending.result === undefined && pending.failure === undefined)) {
    return;
  }

  runtime.pendingHistoryCompaction = undefined;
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
      runtime.completedManualHistoryCompactionResultStore = {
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
      runtime.completedManualHistoryCompactionResultStore = {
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
    runtime.completedManualHistoryCompactionResultStore = {
      kind: "completed",
      result,
    };
    return;
  }

  if (pending.failure !== undefined) {
    failAutoCompactionTurn(
      runtime,
      pending,
      `Context compaction failed: ${pending.failure} | Original error: ${pending.originalError}`,
    );
    return;
  }

  const result = pending.result;
  const compactedHistory = pending.compactedHistory;
  if (!result || !compactedHistory) {
    failAutoCompactionTurn(
      runtime,
      pending,
      `Context compaction failed: no valid result was produced | Original error: ${pending.originalError}`,
    );
    return;
  }

  runtime.historyStore = compactedHistory;
  if (result.droppedMessages > 0) {
    runtime.options.nestedAgentsTracker?.resetForCompaction();
  }
  pending.turn.compactions.push(result);

  if (result.droppedMessages === 0 && !pending.toolTruncationApplied) {
    failAutoCompactionTurn(
      runtime,
      pending,
      `Context limit detected, but history cannot be compacted further. Original error: ${pending.originalError}`,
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

  const nextState =
    result.droppedMessages === 0
      ? pending.retryState
      : runtime.options.rebuildRetryStateAfterCompaction
        ? runtime.options.rebuildRetryStateAfterCompaction(
            runtime.historyStore,
            pending.pendingUserInput,
            pending.retryState,
          )
        : runtime.options.createToolAgentState(runtime.historyStore, pending.pendingUserInput);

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

export async function waitForCompletedManualHistoryCompactionResult<Config, State, ToolRequest>(
  runtime: CompactionRuntime<Config, State, ToolRequest>,
): Promise<RuntimeManualHistoryCompactionResult> {
  while (true) {
    const existing = runtime.takeCompletedManualHistoryCompactionResult();
    if (existing) {
      return existing;
    }

    if (!runtime.isBusy()) {
      throw new Error("runtime went idle before producing a manual compaction result.");
    }

    const observedVersion = runtime.stateChangeVersion();
    await runtime.poll();

    const result = runtime.takeCompletedManualHistoryCompactionResult();
    if (result) {
      return result;
    }

    if (!runtime.isBusy()) {
      throw new Error("runtime went idle before producing a manual compaction result.");
    }

    await runtime.waitForStateChange(observedVersion);
  }
}
