import { findLastMatchingIndex } from "../tool-agent.js";
import type { LlmMessage } from "../ports.js";
import { findCompactSummaryTextInHistory } from "../provider-transport.js";
import { resolveHookSessionContext } from "../hooks/integration.js";
import { prepareToolOutputTruncationForHistory } from "../tool-output-truncation.js";
import { buildToolContinuationStateFromHistory, cloneHistory } from "./helpers.js";
import type { RuntimeCompactionRecord, RuntimeTurnContext } from "./types.js";
import type { AgentRuntimeOptions } from "./types.js";
interface SummaryRuntime<C, S, T> {
  options: AgentRuntimeOptions<C, S, T>;
  historyStore: LlmMessage[];
  syncSessionTranscriptFromHistory(history?: readonly LlmMessage[]): Promise<string | undefined>;
}

export interface PreparedSummary {
  history: LlmMessage[];
  record: RuntimeCompactionRecord;
}

export function settledLength<T>(source: LlmMessage[], turn?: RuntimeTurnContext<T>) {
  return (
    turn?.pendingMcpPromptStart ??
    findLastMatchingIndex(
      source,
      (message) => message.role === "assistant" || message.role === "tool",
    ) + 1
  );
}

export async function startSummary<C, S, T>(
  runtime: SummaryRuntime<C, S, T>,
  prefix: LlmMessage[],
  controller: AbortController,
  overflow: boolean,
  progress: (text: string) => void,
  transcript = runtime.syncSessionTranscriptFromHistory(runtime.historyStore),
): Promise<PreparedSummary> {
  const { signal } = controller;
  const { options } = runtime;

  const history = await prepareHistoryForCompaction(runtime, prefix, overflow);
  const transcriptDirPath = await transcript;
  signal.throwIfAborted();
  let text = "";
  const result = await options.llmTransport.compactHistory(
    options.config,
    history,
    (chunk) => {
      if (chunk && !signal.aborted) {
        text += chunk;
        progress(text);
      }
    },
    { overflow, signal, ...(transcriptDirPath !== undefined ? { transcriptDirPath } : {}) },
  );
  signal.throwIfAborted();
  const summary = result.droppedMessages > 0 ? findCompactSummaryTextInHistory(history) : undefined;
  return { history, record: buildCompactionRecord(result, summary, transcriptDirPath) };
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
  runtime: SummaryRuntime<Config, State, ToolRequest>,
): boolean {
  return (
    runtime.options.truncateHistoryForCompaction !== undefined ||
    runtime.options.persistToolOutputArchive !== undefined
  );
}

export async function prepareHistoryForCompaction<Config, State, ToolRequest>(
  runtime: SummaryRuntime<Config, State, ToolRequest>,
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

export function rebuildAfterCompaction<C, S, T>(
  runtime: SummaryRuntime<C, S, T>,
  state: S,
  input: string,
  turn: RuntimeTurnContext<T>,
  source = runtime.historyStore,
): S {
  const retry = turn.emptyAssistantRetry;
  const history = retry ? [...source, retry] : source;
  if (runtime.options.rebuildRetryStateAfterCompaction)
    return runtime.options.rebuildRetryStateAfterCompaction(history, input, state);
  return buildToolContinuationStateFromHistory(runtime.options, history, input);
}
