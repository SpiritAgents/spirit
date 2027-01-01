import { compactProviderToolValue } from "@spiritagent/provider";
import { emitContextUsageUpdated } from "./context-usage.js";
import {
  createLlmMessageContentFromText,
  type LlmMessage,
  type LlmStreamEvent,
  type ToolAgentRoundCompletion,
  type ToolCallRequest,
} from "../ports.js";

import { STREAM_EVENT_BUDGET_PER_POLL, STREAM_STALL_TIMEOUT_MS } from "./constants.js";
import {
  applyDeferredUserGuidance,
  cloneHistory,
  renderError,
  resolveFinalAssistantHistoryMessage,
} from "./helpers.js";
import { runInLlmRetryObservationContext } from "../llm-retry.js";
import type {
  AgentRuntimeOptions,
  AssistantAuxKind,
  DeferredUserGuidance,
  PendingEarlyToolExecution,
  PendingBackgroundToolExecution,
  PendingForegroundCompaction,
  PendingStreamingRound,
  PendingToolAgentRound,
  ProcessToolCallsAsyncOptions,
  QueuePendingToolCallContinuationOptions,
  RuntimeEvent,
  RuntimeTurnResult,
  RuntimeTurnContext,
  StartForegroundCompactionOptions,
} from "./types.js";
import type { ToolExecutionResult } from "./tool-execution.js";
import { prepareEmptyAssistantRetry, type EarlyToolExecutionContext } from "./turn-machine.js";
import { prepareStateForContextRetryAsync } from "./foreground-compaction.js";
import {
  findCompactContextTextInHistory,
  readStreamingToolPreviewDone,
} from "../provider-transport.js";

const STREAM_PREVIEW_COALESCE_MS = 32;
const RAW_EVENT_COMPACT_THRESHOLD = 1024;

interface ToolPreviewCoalesceEntry {
  toolCallId: string;
  toolName: string;
  argumentsJson: string;
  lastEmittedAt: number | undefined;
  lastEmittedToolName: string | undefined;
  lastEmittedArgumentsJson: string | undefined;
  dirty: boolean;
}

interface StreamingRoundInternalState {
  rawEventsRef: LlmStreamEvent[];
  rawEventHead: number;
  thinkingDirty: boolean;
  lastThinkingEmitAt: number | undefined;
  toolPreviews: Map<string, ToolPreviewCoalesceEntry>;
  dirtyToolPreviewIds: Set<string>;
  previewFlushTimer: ReturnType<typeof setTimeout> | undefined;
}

const roundInternalStates = new WeakMap<object, StreamingRoundInternalState>();

function getRoundState<State, ToolRequest>(
  pending: PendingStreamingRound<State, ToolRequest>,
): StreamingRoundInternalState {
  let state = roundInternalStates.get(pending);
  if (!state) {
    state = {
      rawEventsRef: pending.rawEvents,
      rawEventHead: 0,
      thinkingDirty: false,
      lastThinkingEmitAt: undefined,
      toolPreviews: new Map(),
      dirtyToolPreviewIds: new Set(),
      previewFlushTimer: undefined,
    };
    roundInternalStates.set(pending, state);
  } else if (state.rawEventsRef !== pending.rawEvents) {
    state.rawEventsRef = pending.rawEvents;
    state.rawEventHead = 0;
  }
  return state;
}

function clearPreviewFlushTimer(state: StreamingRoundInternalState | undefined): void {
  if (state?.previewFlushTimer !== undefined) {
    clearTimeout(state.previewFlushTimer);
    state.previewFlushTimer = undefined;
  }
}

function syncPreviewFlushTimer<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
  pending: PendingStreamingRound<State, ToolRequest>,
  state: StreamingRoundInternalState,
  nowMs: number,
): void {
  if (!state.thinkingDirty && state.dirtyToolPreviewIds.size === 0) {
    clearPreviewFlushTimer(state);
    return;
  }
  if (state.previewFlushTimer !== undefined) {
    return;
  }

  let delayMs = STREAM_PREVIEW_COALESCE_MS;
  if (state.thinkingDirty) {
    const remaining =
      state.lastThinkingEmitAt !== undefined
        ? STREAM_PREVIEW_COALESCE_MS - (nowMs - state.lastThinkingEmitAt)
        : 1;
    delayMs = Math.min(delayMs, Math.max(1, remaining));
  }
  for (const toolCallId of state.dirtyToolPreviewIds) {
    const entry = state.toolPreviews.get(toolCallId);
    if (!entry?.dirty) {
      continue;
    }
    const remaining =
      entry.lastEmittedAt !== undefined
        ? STREAM_PREVIEW_COALESCE_MS - (nowMs - entry.lastEmittedAt)
        : 1;
    delayMs = Math.min(delayMs, Math.max(1, remaining));
  }

  const timer = setTimeout(() => {
    state.previewFlushTimer = undefined;
    if (runtime.pendingStreamingRound !== pending) {
      return;
    }
    const fireNow = Date.now();
    if (state.thinkingDirty) {
      flushPendingThinkingUpdateWithState(runtime, state, fireNow);
    }
    if (state.dirtyToolPreviewIds.size > 0) {
      flushPendingToolPreviewsWithState(runtime, pending, state, fireNow);
    }
  }, delayMs);
  if (
    typeof timer === "object" &&
    timer !== null &&
    "unref" in timer &&
    typeof timer.unref === "function"
  ) {
    timer.unref();
  }
  state.previewFlushTimer = timer;
}

export function hasPendingRawEvents<State, ToolRequest>(
  pending: PendingStreamingRound<State, ToolRequest>,
  state = getRoundState(pending),
): boolean {
  return state.rawEventHead < pending.rawEvents.length;
}

function peekNextRawEvent<State, ToolRequest>(
  pending: PendingStreamingRound<State, ToolRequest>,
  state = getRoundState(pending),
): LlmStreamEvent | undefined {
  return state.rawEventHead < pending.rawEvents.length
    ? pending.rawEvents[state.rawEventHead]
    : undefined;
}

function dequeueRawEvent<State, ToolRequest>(
  pending: PendingStreamingRound<State, ToolRequest>,
  state = getRoundState(pending),
): LlmStreamEvent | undefined {
  const rawEvents = pending.rawEvents;
  if (state.rawEventHead >= rawEvents.length) {
    if (rawEvents.length > 0) {
      rawEvents.length = 0;
    }
    state.rawEventHead = 0;
    return undefined;
  }

  const event = rawEvents[state.rawEventHead]!;
  // Release reference so drained stream payloads can be garbage-collected immediately.
  (rawEvents as (LlmStreamEvent | undefined)[])[state.rawEventHead] = undefined;
  state.rawEventHead += 1;

  if (state.rawEventHead >= rawEvents.length) {
    rawEvents.length = 0;
    state.rawEventHead = 0;
  } else if (
    state.rawEventHead >= RAW_EVENT_COMPACT_THRESHOLD &&
    state.rawEventHead * 2 >= rawEvents.length
  ) {
    const remaining = rawEvents.length - state.rawEventHead;
    for (let index = 0; index < remaining; index += 1) {
      rawEvents[index] = rawEvents[state.rawEventHead + index]!;
    }
    rawEvents.length = remaining;
    state.rawEventHead = 0;
  }

  return event;
}

function flushPendingThinkingUpdateWithState<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
  state: StreamingRoundInternalState | undefined,
  nowMs?: number,
): void {
  if (!state?.thinkingDirty) {
    return;
  }
  state.thinkingDirty = false;
  state.lastThinkingEmitAt = nowMs ?? Date.now();
  if (state.dirtyToolPreviewIds.size === 0) {
    clearPreviewFlushTimer(state);
  }
  runtime.emitEvent({
    kind: "update-pending-assistant-thinking",
    text: runtime.thinkingTextStore,
  });
}

function flushPendingThinkingUpdate<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
  pending: PendingStreamingRound<State, ToolRequest> | undefined,
  nowMs?: number,
): void {
  if (!pending) {
    return;
  }
  flushPendingThinkingUpdateWithState(runtime, roundInternalStates.get(pending), nowMs);
}

function flushSingleToolPreview<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
  state: StreamingRoundInternalState,
  toolCallId: string,
  nowMs: number,
): void {
  const entry = state.toolPreviews.get(toolCallId);
  if (!entry || !entry.dirty) {
    state.dirtyToolPreviewIds.delete(toolCallId);
    return;
  }
  entry.dirty = false;
  entry.lastEmittedAt = nowMs;
  entry.lastEmittedToolName = entry.toolName;
  entry.lastEmittedArgumentsJson = entry.argumentsJson;
  state.dirtyToolPreviewIds.delete(toolCallId);
  if (!state.thinkingDirty && state.dirtyToolPreviewIds.size === 0) {
    clearPreviewFlushTimer(state);
  }
  runtime.emitEvent({
    kind: "streaming-tool-preview",
    toolCallId: entry.toolCallId,
    toolName: entry.toolName,
    argumentsJson: entry.argumentsJson,
  });
}

function flushPendingToolPreviewsWithState<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
  pending: PendingStreamingRound<State, ToolRequest>,
  state: StreamingRoundInternalState | undefined,
  nowMs?: number,
): void {
  if (!state || state.dirtyToolPreviewIds.size === 0) {
    return;
  }
  const now = nowMs ?? Date.now();
  for (const toolCallId of state.dirtyToolPreviewIds) {
    if (runtime.pendingStreamingRound !== pending) {
      break;
    }
    flushSingleToolPreview(runtime, state, toolCallId, now);
  }
}

function flushPendingToolPreviews<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
  pending: PendingStreamingRound<State, ToolRequest> | undefined,
  nowMs?: number,
): void {
  if (!pending) {
    return;
  }
  flushPendingToolPreviewsWithState(runtime, pending, roundInternalStates.get(pending), nowMs);
}

function flushEligibleToolPreviews<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
  pending: PendingStreamingRound<State, ToolRequest>,
  state: StreamingRoundInternalState,
  nowMs: number,
  force: boolean,
): void {
  if (state.dirtyToolPreviewIds.size === 0) {
    return;
  }
  for (const toolCallId of state.dirtyToolPreviewIds) {
    if (runtime.pendingStreamingRound !== pending) {
      break;
    }
    const entry = state.toolPreviews.get(toolCallId);
    if (!entry || !entry.dirty) {
      state.dirtyToolPreviewIds.delete(toolCallId);
      continue;
    }
    if (
      force ||
      entry.lastEmittedAt === undefined ||
      nowMs - entry.lastEmittedAt >= STREAM_PREVIEW_COALESCE_MS
    ) {
      flushSingleToolPreview(runtime, state, toolCallId, nowMs);
    }
  }
}

function discardPendingStreamingPreviews<State, ToolRequest>(
  pending: PendingStreamingRound<State, ToolRequest> | undefined,
): void {
  if (!pending) {
    return;
  }
  const state = roundInternalStates.get(pending);
  if (!state) {
    return;
  }
  clearPreviewFlushTimer(state);
  state.thinkingDirty = false;
  state.lastThinkingEmitAt = undefined;
  for (const entry of state.toolPreviews.values()) {
    entry.dirty = false;
  }
  state.dirtyToolPreviewIds.clear();
}

function flushAllPendingStreamingPreviews<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
  pending: PendingStreamingRound<State, ToolRequest> | undefined,
  nowMs?: number,
): void {
  flushPendingThinkingUpdate(runtime, pending, nowMs);
  flushPendingToolPreviews(runtime, pending, nowMs);
}

function isJsonWhitespaceCode(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

/**
 * Fast non-throwing structural check for whether `raw` could be a complete JSON value.
 * Rejects truncated streaming prefixes in O(1) (for mismatched delimiters) or a single
 * allocation-free scan without throwing `SyntaxError` inside `JSON.parse`.
 */
function isLikelyCompleteJsonValue(raw: string): boolean {
  let start = 0;
  let end = raw.length - 1;
  while (start <= end && isJsonWhitespaceCode(raw.charCodeAt(start))) {
    start += 1;
  }
  while (end >= start && isJsonWhitespaceCode(raw.charCodeAt(end))) {
    end -= 1;
  }
  if (start > end) {
    return false;
  }

  const first = raw.charCodeAt(start);
  const last = raw.charCodeAt(end);

  if (first === 0x7b || first === 0x5b) {
    // Object `{...}` or array `[...]`
    const expectedClose = first === 0x7b ? 0x7d : 0x5d;
    if (last !== expectedClose) {
      return false;
    }
    if (start + 1 === end) {
      return true;
    }
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index <= end; index += 1) {
      const ch = raw.charCodeAt(index);
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === 0x5c) {
          escaped = true;
        } else if (ch === 0x22) {
          inString = false;
        }
        continue;
      }
      if (ch === 0x22) {
        inString = true;
      } else if (ch === 0x7b || ch === 0x5b) {
        depth += 1;
      } else if (ch === 0x7d || ch === 0x5d) {
        depth -= 1;
        if (depth < 0) {
          return false;
        }
        if (depth === 0 && index < end) {
          return false;
        }
      }
    }
    return !inString && depth === 0;
  }

  if (first === 0x22) {
    // JSON string `"..."`
    if (end <= start || last !== 0x22) {
      return false;
    }
    let escaped = false;
    for (let index = start + 1; index < end; index += 1) {
      const ch = raw.charCodeAt(index);
      if (escaped) {
        escaped = false;
      } else if (ch === 0x5c) {
        escaped = true;
      } else if (ch === 0x22) {
        return false;
      }
    }
    return !escaped;
  }

  if (first === 0x74) {
    return end - start === 3 && raw.slice(start, end + 1) === "true";
  }
  if (first === 0x66) {
    return end - start === 4 && raw.slice(start, end + 1) === "false";
  }
  if (first === 0x6e) {
    return end - start === 3 && raw.slice(start, end + 1) === "null";
  }
  if (first === 0x2d || (first >= 0x30 && first <= 0x39)) {
    return last >= 0x30 && last <= 0x39;
  }
  return false;
}

function streamingRoundWillContinueWithToolCalls<State>(
  completion: ToolAgentRoundCompletion<State> | undefined,
): boolean {
  return completion?.kind === "success" && completion.result.step.kind === "tool-calls";
}

export interface StreamingRuntime<Config, State, ToolRequest> {
  options: AgentRuntimeOptions<Config, State, ToolRequest>;
  historyStore: LlmMessage[];
  pendingUserTurnStore: string | undefined;
  pendingStreamingRound: PendingStreamingRound<State, ToolRequest> | undefined;
  pendingToolAgentRound: PendingToolAgentRound<State, ToolRequest> | undefined;
  pendingBackgroundToolExecution: PendingBackgroundToolExecution<State, ToolRequest> | undefined;
  pendingForegroundCompaction: PendingForegroundCompaction<State, ToolRequest> | undefined;
  pendingBackgroundToolStatusStore: string | undefined;
  pendingAssistantTextStore: string;
  thinkingTextStore: string;
  /** Set when a tool preview appears in the current streaming round (cleared with streaming UI state). */
  toolPreviewSeenInStreamRoundStore: boolean;
  /** Set when a provider built-in tool reaches a terminal preview in the current streaming round. */
  providerBuiltinToolTerminalSeenInStreamRoundStore: boolean;
  /** Same-stream gap after terminal built-in tool preview, before the next text/thinking delta. */
  awaitingPostBuiltInToolStreamDeltaStore: boolean;
  compactionTextStore: string;
  pendingLastEventAtStore: number | undefined;
  emitEvent(event: RuntimeEvent<ToolRequest>): void;
  appendTrace(trace: unknown[], turn: RuntimeTurnContext<ToolRequest>): void;
  storeCompletedTurnResult(result: RuntimeTurnResult<State, ToolRequest>): void;
  drainRuntimeDeferredGuidances(): DeferredUserGuidance[];
  flushPendingHookContexts(): boolean;
  prepareCompaction(
    state: State,
    input: string,
    turn: RuntimeTurnContext<ToolRequest>,
  ): { state: State; foreground: boolean };
  startForegroundCompactionAsync(input: StartForegroundCompactionOptions<State, ToolRequest>): void;
  processToolCallsAsync(input: ProcessToolCallsAsyncOptions<State, ToolRequest>): Promise<void>;
  queuePendingToolCallContinuation(
    input: QueuePendingToolCallContinuationOptions<State, ToolRequest>,
  ): void;
  startEarlyToolExecution(
    call: ToolCallRequest,
    earlyToolExecutions: Map<string, PendingEarlyToolExecution<ToolRequest>>,
    context?: EarlyToolExecutionContext<State, ToolRequest>,
  ): PendingEarlyToolExecution<ToolRequest> | undefined;
  performToolExecution(
    request: ToolRequest,
    toolName: string,
    toolCallId?: string,
  ): Promise<ToolExecutionResult>;
  notifyStateChange?: () => void;
}

export function handleStreamStallTimeout<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
  nowMs = Date.now(),
  stallTimeoutMs = STREAM_STALL_TIMEOUT_MS,
): void {
  const pending = runtime.pendingStreamingRound;
  if (!pending || pending.streamEnded || !pending.receivedStreamEvent) {
    pending?.observer?.check(
      pending.streamEnded ? "ended" : "awaiting-first-event",
      stallTimeoutMs,
    );
    return;
  }

  if (hasPendingRawEvents(pending)) {
    pending.observer?.check("pending-raw-events", stallTimeoutMs);
    return;
  }

  const lastEventAt = runtime.pendingLastEventAtStore;
  if (lastEventAt === undefined || nowMs - lastEventAt < stallTimeoutMs) {
    pending.observer?.check(
      lastEventAt === undefined ? "no-clock" : "within-limit",
      stallTimeoutMs,
      lastEventAt === undefined ? undefined : nowMs - lastEventAt,
    );
    return;
  }

  pending.observer?.check("expired", stallTimeoutMs, nowMs - lastEventAt);
  flushAllPendingStreamingPreviews(runtime, pending, nowMs);

  const timeoutMessage = "Streaming response timed out; the connection was interrupted.";
  if (!runtime.pendingAssistantTextStore.trim()) {
    runtime.emitEvent({
      kind: "replace-pending-assistant",
      text: timeoutMessage,
    });
  } else {
    const suffix = "\n\n[stream timeout] No data for a long time; stopped waiting automatically.";
    runtime.pendingAssistantTextStore += suffix;
    runtime.emitEvent({
      kind: "assistant-chunk",
      text: suffix,
    });
  }

  runtime.pendingUserTurnStore = undefined;
  clearPendingStreamingState(runtime);
  runtime.storeCompletedTurnResult({
    kind: "failed",
    error: timeoutMessage,
    requestTrace: [...pending.turn.requestTrace],
    toolExecutions: [...pending.turn.toolExecutions],
    compactions: [...pending.turn.compactions],
  });
  runtime.emitEvent({ kind: "assistant-response-completed" });
}

export async function startStreamingRound<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
  state: State,
  pendingUserInput: string,
  turn: RuntimeTurnContext<ToolRequest>,
  emitBeginResponse: boolean | "continuation",
): Promise<void> {
  ({ state, pendingUserInput } = applyDeferredUserGuidance(runtime, state, pendingUserInput, turn));
  clearPendingStreamingState(runtime);
  runtime.pendingLastEventAtStore = Date.now();

  const prepared = runtime.prepareCompaction(state, pendingUserInput, turn);
  state = prepared.state;
  const beginResponse = () => {
    if (!emitBeginResponse) return;
    runtime.emitEvent({
      kind: "begin-assistant-response",
      ...(prepared.foreground ? { auxKind: "compacting" } : {}),
      ...(emitBeginResponse === "continuation" ? { origin: "continuation" } : {}),
    });
  };
  if (prepared.foreground) {
    beginResponse();
    runtime.startForegroundCompactionAsync({
      retryState: state,
      pendingUserInput,
      turn,
      trigger: { kind: "threshold" },
      toolTruncationApplied: false,
      resumeAsStreaming: true,
      streamingEmitBeginResponse: false,
    });
    return;
  }
  const pending: PendingStreamingRound<State, ToolRequest> = {
    pendingUserInput,
    streamState: state,
    turn,
    rawEvents: [],
    completedProviderTools: new Map(),
    earlyToolExecutions: new Map(),
    completion: undefined,
    completionHandled: false,
    receivedStreamEvent: false,
    streamEnded: false,
    streamConsumerFinished: false,
    cancel: undefined,
  };
  if (runtime.options.observeStream) pending.observer = runtime.options.observeStream(turn);
  runtime.pendingStreamingRound = pending;

  beginResponse();

  const transport = runtime.options.llmTransport;

  runInLlmRetryObservationContext(
    {
      observer: (event) => {
        if (event.kind === "retry") {
          runtime.emitEvent({
            kind: "turn-error-retry",
            attempt: event.attempt,
            maxAttempts: event.maxAttempts,
            error: event.error,
          });
          return;
        }
        runtime.emitEvent({ kind: "turn-error-retry-cleared" });
      },
    },
    () => {
      if (transport.startToolAgentRoundStreaming) {
        void transport
          .startToolAgentRoundStreaming(
            runtime.options.config,
            state,
            runtime.options.toolExecutor.toolDefinitionsJson(),
          )
          .then((started) => {
            if (runtime.pendingStreamingRound !== pending) {
              started.cancel?.();
              return;
            }

            pending.cancel = started.cancel;
            const consume = () => {
              void consumeStreamEvents(runtime, pending, started.eventStream);
            };
            if (pending.observer) pending.observer.run(consume);
            else consume();
            void started.completion
              .then((completion) => {
                pending.completion = completion;
                runtime.notifyStateChange?.();
              })
              .catch((error: unknown) => {
                pending.completion = {
                  kind: "failure",
                  error: renderError(error),
                  requestTrace: [],
                };
                runtime.notifyStateChange?.();
              });
          })
          .catch((error: unknown) => {
            if (runtime.pendingStreamingRound !== pending) {
              return;
            }

            pending.completion = {
              kind: "failure",
              error: renderError(error),
              requestTrace: [],
            };
            pending.streamConsumerFinished = true;
            runtime.notifyStateChange?.();
          });
        return;
      }

      void runtime.options.llmTransport
        .startToolAgentRound(
          runtime.options.config,
          state,
          runtime.options.toolExecutor.toolDefinitionsJson(),
        )
        .then((completion) => {
          pending.completion = completion;
          pending.streamConsumerFinished = true;
          if (
            completion.kind === "success" &&
            completion.result.step.kind === "final-response-ready"
          ) {
            const assistantText = runtime.options
              .extractAssistantText(completion.result.state)
              ?.trim();
            if (assistantText) {
              pending.rawEvents.push({ kind: "assistant-chunk", text: assistantText });
            }
            pending.rawEvents.push({ kind: "done" });
          }
          runtime.notifyStateChange?.();
        })
        .catch((error: unknown) => {
          pending.completion = {
            kind: "failure",
            error: renderError(error),
            requestTrace: [],
          };
          pending.streamConsumerFinished = true;
          runtime.notifyStateChange?.();
        });
    },
  );
}

export async function pollPendingStreamingRound<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
): Promise<void> {
  const pending = runtime.pendingStreamingRound;
  if (!pending) {
    return;
  }

  const state = getRoundState(pending);
  let processed = 0;
  while (processed < STREAM_EVENT_BUDGET_PER_POLL) {
    const event = dequeueRawEvent(pending, state);
    if (!event) {
      break;
    }

    processed += 1;
    const shouldBreak = await handlePendingStreamEventWithState(runtime, pending, state, event);
    if (shouldBreak || runtime.pendingStreamingRound !== pending) {
      break;
    }
  }

  if (runtime.pendingStreamingRound === pending) {
    const hasDirtyPreviews = state.thinkingDirty || state.dirtyToolPreviewIds.size > 0;
    if (hasDirtyPreviews) {
      const now =
        processed > 0 && runtime.pendingLastEventAtStore !== undefined
          ? runtime.pendingLastEventAtStore
          : Date.now();
      const drainedAndFinished =
        !hasPendingRawEvents(pending, state) && pending.streamConsumerFinished;
      if (
        state.thinkingDirty &&
        (drainedAndFinished ||
          state.lastThinkingEmitAt === undefined ||
          now - state.lastThinkingEmitAt >= STREAM_PREVIEW_COALESCE_MS)
      ) {
        flushPendingThinkingUpdateWithState(runtime, state, now);
      }
      if (state.dirtyToolPreviewIds.size > 0) {
        flushEligibleToolPreviews(runtime, pending, state, now, drainedAndFinished);
      }
      if (runtime.pendingStreamingRound === pending) {
        syncPreviewFlushTimer(runtime, pending, state, now);
      }
    }
  }

  if (
    runtime.pendingStreamingRound !== pending ||
    pending.completionHandled ||
    !pending.completion
  ) {
    return;
  }

  // completion resolves in parallel with consumeStreamEvents; wait until the
  // stream iterator is fully ingested and every queued event is handled.
  if (hasPendingRawEvents(pending, state) || !pending.streamConsumerFinished) {
    return;
  }

  flushPendingThinkingUpdateWithState(runtime, state);
  flushPendingToolPreviewsWithState(runtime, pending, state);
  pending.completionHandled = true;
  await handlePendingStreamingCompletion(runtime, pending, pending.completion);
}

export function currentAuxKind<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
): AssistantAuxKind | undefined {
  if (runtime.pendingForegroundCompaction) {
    return "compacting";
  }

  if (
    runtime.pendingStreamingRound !== undefined ||
    runtime.pendingToolAgentRound !== undefined ||
    runtime.pendingBackgroundToolExecution !== undefined
  ) {
    // Body is streaming; only surface aux while a reasoning/compaction buffer exists.
    if (
      runtime.pendingAssistantTextStore.trim() &&
      !runtime.thinkingTextStore.trim() &&
      !runtime.compactionTextStore.trim() &&
      !runtime.pendingBackgroundToolStatusStore?.trim()
    ) {
      if (
        runtime.providerBuiltinToolTerminalSeenInStreamRoundStore ||
        runtime.awaitingPostBuiltInToolStreamDeltaStore
      ) {
        return "thinking";
      }
      return undefined;
    }
    if (
      runtime.pendingBackgroundToolExecution !== undefined &&
      runtime.pendingStreamingRound === undefined &&
      runtime.pendingToolAgentRound === undefined &&
      !runtime.thinkingTextStore.trim() &&
      !runtime.compactionTextStore.trim() &&
      !runtime.pendingBackgroundToolStatusStore?.trim()
    ) {
      return undefined;
    }
    return "thinking";
  }

  return undefined;
}

export function currentAuxText<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
): string | undefined {
  if (runtime.pendingBackgroundToolStatusStore?.trim()) {
    return runtime.pendingBackgroundToolStatusStore;
  }

  if (runtime.pendingForegroundCompaction && runtime.compactionTextStore.trim()) {
    return runtime.compactionTextStore;
  }

  if (
    (runtime.pendingStreamingRound !== undefined ||
      runtime.pendingToolAgentRound !== undefined ||
      runtime.pendingBackgroundToolExecution !== undefined) &&
    runtime.thinkingTextStore.trim()
  ) {
    return runtime.thinkingTextStore;
  }

  return undefined;
}

function finalizeInFlightStreamThinking<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
): void {
  const pending = runtime.pendingStreamingRound;
  flushPendingThinkingUpdate(runtime, pending);
  if (pending) {
    const state = roundInternalStates.get(pending);
    if (state) {
      state.thinkingDirty = false;
      state.lastThinkingEmitAt = undefined;
    }
  }
  if (!runtime.thinkingTextStore.trim()) {
    return;
  }
  const placement = runtime.toolPreviewSeenInStreamRoundStore ? "before-next-tool" : "after-stream";
  runtime.emitEvent({
    kind: "assistant-thinking-segment-finalized",
    text: runtime.thinkingTextStore,
    placement,
  });
  runtime.thinkingTextStore = "";
}

function discardPendingAssistantBubbleOnTurnFailure<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
): void {
  runtime.pendingAssistantTextStore = "";
  runtime.emitEvent({ kind: "replace-pending-assistant", text: "" });
  runtime.emitEvent({ kind: "remove-pending-assistant" });
}

export function clearStreamingUiState<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
): void {
  finalizeInFlightStreamThinking(runtime);
  runtime.pendingLastEventAtStore = undefined;
  runtime.pendingAssistantTextStore = "";
  runtime.thinkingTextStore = "";
  runtime.compactionTextStore = "";
  runtime.toolPreviewSeenInStreamRoundStore = false;
  runtime.providerBuiltinToolTerminalSeenInStreamRoundStore = false;
  runtime.awaitingPostBuiltInToolStreamDeltaStore = false;
}

export function clearPendingStreamingState<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
): void {
  const pending = runtime.pendingStreamingRound;
  // Normal completion/error/stall paths flush before clearing; abort and history resets discard
  // buffered previews so no post-terminal preview events leak after completion or removal.
  discardPendingStreamingPreviews(pending);
  pending?.observer?.close(
    pending.completion?.kind === "failure"
      ? "failed"
      : pending.completionHandled
        ? "completed"
        : "cancelled",
  );
  pending?.cancel?.();
  runtime.pendingStreamingRound = undefined;
  clearStreamingUiState(runtime);
}

export async function consumeStreamEvents<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
  pending: PendingStreamingRound<State, ToolRequest>,
  eventStream: AsyncIterable<LlmStreamEvent>,
): Promise<void> {
  try {
    for await (const event of eventStream) {
      pending.observer?.enqueue(event);
      pending.rawEvents.push(event);
      runtime.notifyStateChange?.();
    }
  } catch (error) {
    const failure = { kind: "error" as const, error: renderError(error) };
    pending.observer?.enqueue(failure);
    pending.rawEvents.push(failure);
    runtime.notifyStateChange?.();
  } finally {
    pending.streamConsumerFinished = true;
    runtime.notifyStateChange?.();
  }
}

export async function handlePendingStreamEvent<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
  pending: PendingStreamingRound<State, ToolRequest>,
  event: LlmStreamEvent,
): Promise<boolean> {
  return handlePendingStreamEventWithState(runtime, pending, getRoundState(pending), event);
}

async function handlePendingStreamEventWithState<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
  pending: PendingStreamingRound<State, ToolRequest>,
  state: StreamingRoundInternalState,
  event: LlmStreamEvent,
): Promise<boolean> {
  pending.observer?.consume(event, peekNextRawEvent(pending, state));
  pending.receivedStreamEvent = true;
  const now = Date.now();
  runtime.pendingLastEventAtStore = now;

  if (event.kind === "thinking-chunk") {
    if (state.dirtyToolPreviewIds.size > 0) {
      flushPendingToolPreviewsWithState(runtime, pending, state, now);
    }
    runtime.awaitingPostBuiltInToolStreamDeltaStore = false;
    runtime.thinkingTextStore += event.text;
    state.thinkingDirty = true;
    const nextQueued = peekNextRawEvent(pending, state);
    const nextIsThinking = nextQueued?.kind === "thinking-chunk";
    if (
      (!nextIsThinking &&
        (state.lastThinkingEmitAt === undefined ||
          now - state.lastThinkingEmitAt >= STREAM_PREVIEW_COALESCE_MS)) ||
      (state.lastThinkingEmitAt !== undefined &&
        now - state.lastThinkingEmitAt >= STREAM_PREVIEW_COALESCE_MS)
    ) {
      flushPendingThinkingUpdateWithState(runtime, state, now);
    } else {
      syncPreviewFlushTimer(runtime, pending, state, now);
    }
    return false;
  }

  if (event.kind === "streaming-tool-preview") {
    runtime.toolPreviewSeenInStreamRoundStore = true;
    if (state.thinkingDirty) {
      flushPendingThinkingUpdateWithState(runtime, state, now);
    }
    if (runtime.thinkingTextStore.trim()) {
      finalizeInFlightStreamThinking(runtime);
    }
    if (state.dirtyToolPreviewIds.size > 0) {
      for (const dirtyId of state.dirtyToolPreviewIds) {
        if (dirtyId !== event.toolCallId) {
          flushSingleToolPreview(runtime, state, dirtyId, now);
        }
      }
    }

    let entry = state.toolPreviews.get(event.toolCallId);
    if (!entry) {
      entry = {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        argumentsJson: event.argumentsJson,
        lastEmittedAt: undefined,
        lastEmittedToolName: undefined,
        lastEmittedArgumentsJson: undefined,
        dirty: true,
      };
      state.toolPreviews.set(event.toolCallId, entry);
    } else {
      entry.toolName = event.toolName;
      entry.argumentsJson = event.argumentsJson;
      entry.dirty =
        entry.lastEmittedToolName !== event.toolName ||
        entry.lastEmittedArgumentsJson !== event.argumentsJson;
    }
    if (entry.dirty) {
      state.dirtyToolPreviewIds.add(event.toolCallId);
    } else {
      state.dirtyToolPreviewIds.delete(event.toolCallId);
    }

    const previewDone = readStreamingToolPreviewDone(event);
    // Skip partial-JSON parsing whenever the provider explicitly marks the preview incomplete,
    // and guard legacy transports without `done` using a non-throwing structural completeness check.
    const shouldTryEarlyExecution =
      previewDone !== false && isLikelyCompleteJsonValue(event.argumentsJson);

    const nextQueued = peekNextRawEvent(pending, state);
    const nextIsSameToolDelta =
      nextQueued?.kind === "streaming-tool-preview" &&
      nextQueued.toolCallId === event.toolCallId &&
      readStreamingToolPreviewDone(nextQueued) !== true;

    const shouldEmitNow =
      previewDone === true ||
      shouldTryEarlyExecution ||
      (!nextIsSameToolDelta &&
        (entry.lastEmittedAt === undefined ||
          now - entry.lastEmittedAt >= STREAM_PREVIEW_COALESCE_MS)) ||
      (entry.lastEmittedAt !== undefined &&
        now - entry.lastEmittedAt >= STREAM_PREVIEW_COALESCE_MS);

    if (shouldEmitNow && entry.dirty) {
      flushSingleToolPreview(runtime, state, event.toolCallId, now);
    } else if (entry.dirty) {
      syncPreviewFlushTimer(runtime, pending, state, now);
    }

    if (shouldTryEarlyExecution) {
      const existingEarly = pending.earlyToolExecutions.get(event.toolCallId);
      if (
        !existingEarly ||
        existingEarly.toolName !== event.toolName ||
        existingEarly.argumentsJson !== event.argumentsJson
      ) {
        runtime.startEarlyToolExecution(
          {
            id: event.toolCallId,
            name: event.toolName,
            argumentsJson: event.argumentsJson,
          },
          pending.earlyToolExecutions,
          {
            pendingUserInput: pending.pendingUserInput,
            state: pending.streamState,
            turn: pending.turn,
            resumeAsStreaming: true,
            streamingEmitBeginResponse: true,
          },
        );
      }
    }
    return false;
  }

  if (state.thinkingDirty) {
    flushPendingThinkingUpdateWithState(runtime, state, now);
  }
  if (state.dirtyToolPreviewIds.size > 0) {
    flushPendingToolPreviewsWithState(runtime, pending, state, now);
  }

  if (event.kind === "provider-tool") {
    const isTerminal = event.phase === "done" || event.phase === "error";
    if (event.phase === "done" || event.phase === "error") {
      runtime.providerBuiltinToolTerminalSeenInStreamRoundStore = true;
      if (event.id.length > 0 && event.name.length > 0) {
        const compactedInput = compactProviderToolValue(event.input);
        const compactedOutput = compactProviderToolValue(event.output);
        pending.completedProviderTools.set(event.id, {
          type: "provider-tool",
          id: event.id,
          name: event.name,
          status: event.phase,
          ...(compactedInput !== undefined ? { input: compactedInput } : {}),
          ...(compactedOutput !== undefined ? { output: compactedOutput } : {}),
        });
      }
    }
    runtime.awaitingPostBuiltInToolStreamDeltaStore = isTerminal;
    if (runtime.thinkingTextStore.trim()) {
      finalizeInFlightStreamThinking(runtime);
    }
    runtime.emitEvent({
      kind: "provider-tool",
      id: event.id,
      name: event.name,
      ...(event.headlines !== undefined ? { headlines: event.headlines } : {}),
      ...(event.detail !== undefined ? { detail: event.detail } : {}),
      ...(event.argumentsJson !== undefined ? { argumentsJson: event.argumentsJson } : {}),
      phase: event.phase,
      ...(event.input !== undefined ? { input: event.input } : {}),
      ...(event.output !== undefined ? { output: event.output } : {}),
      ...(event.expandable !== undefined ? { expandable: event.expandable } : {}),
    });
    return false;
  }

  if (event.kind === "usage") {
    runtime.emitEvent({
      kind: "context-usage-updated",
      usage: event.usage,
    });
    return false;
  }

  if (event.kind === "assistant-chunk") {
    runtime.awaitingPostBuiltInToolStreamDeltaStore = false;
    if (runtime.thinkingTextStore.trim()) {
      finalizeInFlightStreamThinking(runtime);
    }
    runtime.pendingAssistantTextStore += event.text;
    runtime.emitEvent({
      kind: "assistant-chunk",
      text: event.text,
    });
    return false;
  }

  if (event.kind === "history-compacted") {
    runtime.historyStore = cloneHistory(event.newHistory);
    const summaryPreview = findCompactContextTextInHistory(runtime.historyStore);
    runtime.emitEvent({
      kind: "history-compacted",
      droppedMessages: event.droppedMessages,
      ...(summaryPreview !== undefined ? { summaryPreview } : {}),
    });
    return false;
  }

  if (event.kind === "done") {
    pending.streamEnded = true;
    if (!runtime.pendingAssistantTextStore.trim()) {
      runtime.emitEvent({ kind: "remove-pending-assistant" });
    } else if (!streamingRoundWillContinueWithToolCalls(pending.completion)) {
      const finalState =
        pending.completion?.kind === "success" ? pending.completion.result.state : undefined;
      runtime.historyStore.push(
        finalState !== undefined
          ? resolveFinalAssistantHistoryMessage(
              runtime.options,
              finalState,
              runtime.pendingAssistantTextStore,
            )
          : {
              role: "assistant",
              content: [
                ...pending.completedProviderTools.values(),
                ...createLlmMessageContentFromText(runtime.pendingAssistantTextStore),
              ],
            },
      );
      runtime.pendingUserTurnStore = undefined;
      runtime.emitEvent({ kind: "assistant-response-completed" });
    }

    clearStreamingUiState(runtime);

    if (pending.completionHandled && pending.completion?.kind === "success") {
      const round = pending.completion.result;
      if (round.step.kind === "tool-calls") {
        const earlyToolExecutions = pending.earlyToolExecutions;
        clearPendingStreamingState(runtime);
        runtime.queuePendingToolCallContinuation({
          state: round.state,
          pendingUserInput: pending.pendingUserInput,
          calls: round.step.calls,
          turn: pending.turn,
          resumeAsStreaming: true,
          streamingEmitBeginResponse: true,
          earlyToolExecutions,
        });
        return true;
      }

      const assistantText = runtime.options.extractAssistantText(round.state)?.trim();
      if (assistantText) {
        runtime.storeCompletedTurnResult({
          kind: "completed",
          ...(round.step.finishReason ? { finishReason: round.step.finishReason } : {}),
          assistantText,
          state: round.state,
          requestTrace: [...pending.turn.requestTrace],
          toolExecutions: [...pending.turn.toolExecutions],
          compactions: [...pending.turn.compactions],
        });
      }
      clearPendingStreamingState(runtime);
    }

    return true;
  }

  if (
    event.errorKind === "context-overflow" &&
    pending.turn.foregroundOverflowRetries < (runtime.options.maxForegroundOverflowRetries ?? 1)
  ) {
    pending.turn.foregroundOverflowRetries += 1;
    const preparedRetry = await prepareStateForContextRetryAsync(
      runtime.options,
      pending.streamState,
    );

    if (runtime.pendingAssistantTextStore.trim()) {
      runtime.emitEvent({ kind: "replace-pending-assistant", text: "" });
    }
    clearPendingStreamingState(runtime);
    runtime.startForegroundCompactionAsync({
      retryState: preparedRetry.state,
      pendingUserInput: pending.pendingUserInput,
      turn: pending.turn,
      trigger: { kind: "overflow", error: event.error },
      toolTruncationApplied: preparedRetry.changed,
      resumeAsStreaming: true,
      streamingEmitBeginResponse: false,
    });
    return true;
  }

  discardPendingAssistantBubbleOnTurnFailure(runtime);

  runtime.pendingUserTurnStore = undefined;
  runtime.storeCompletedTurnResult({
    kind: "failed",
    error: event.error,
    requestTrace: [...pending.turn.requestTrace],
    toolExecutions: [...pending.turn.toolExecutions],
    compactions: [...pending.turn.compactions],
  });
  clearPendingStreamingState(runtime);
  runtime.emitEvent({ kind: "assistant-response-completed" });
  return true;
}

export async function handlePendingStreamingCompletion<Config, State, ToolRequest>(
  runtime: StreamingRuntime<Config, State, ToolRequest>,
  pending: PendingStreamingRound<State, ToolRequest>,
  completion: ToolAgentRoundCompletion<State>,
): Promise<void> {
  flushAllPendingStreamingPreviews(runtime, pending);
  if (completion.kind === "failure") {
    runtime.appendTrace(completion.requestTrace, pending.turn);

    if (
      completion.errorKind === "context-overflow" &&
      pending.turn.foregroundOverflowRetries < (runtime.options.maxForegroundOverflowRetries ?? 1)
    ) {
      pending.turn.foregroundOverflowRetries += 1;
      const preparedRetry = await prepareStateForContextRetryAsync(
        runtime.options,
        pending.streamState,
      );

      if (runtime.pendingAssistantTextStore.trim()) {
        runtime.emitEvent({ kind: "replace-pending-assistant", text: "" });
      }
      clearPendingStreamingState(runtime);
      runtime.startForegroundCompactionAsync({
        retryState: preparedRetry.state,
        pendingUserInput: pending.pendingUserInput,
        turn: pending.turn,
        trigger: { kind: "overflow", error: completion.error },
        toolTruncationApplied: preparedRetry.changed,
        resumeAsStreaming: true,
        streamingEmitBeginResponse: false,
      });
      return;
    }

    discardPendingAssistantBubbleOnTurnFailure(runtime);
    runtime.pendingUserTurnStore = undefined;
    clearPendingStreamingState(runtime);
    runtime.storeCompletedTurnResult({
      kind: "failed",
      error: completion.error,
      requestTrace: [...pending.turn.requestTrace],
      toolExecutions: [...pending.turn.toolExecutions],
      compactions: [...pending.turn.compactions],
    });
    runtime.emitEvent({ kind: "assistant-response-completed" });
    return;
  }

  const round = completion.result;
  runtime.appendTrace(round.requestTrace, pending.turn);
  emitContextUsageUpdated(runtime.emitEvent.bind(runtime), round.usage);

  if (round.step.kind === "tool-calls") {
    if (!pending.streamEnded && !runtime.pendingAssistantTextStore.trim()) {
      runtime.emitEvent({ kind: "remove-pending-assistant" });
    }
    const earlyToolExecutions = pending.earlyToolExecutions;
    clearPendingStreamingState(runtime);
    runtime.queuePendingToolCallContinuation({
      state: round.state,
      pendingUserInput: pending.pendingUserInput,
      calls: round.step.calls,
      turn: pending.turn,
      resumeAsStreaming: true,
      streamingEmitBeginResponse: true,
      earlyToolExecutions,
    });
    return;
  }

  const assistantText = runtime.options.extractAssistantText(round.state)?.trim();
  if (!assistantText) {
    if (!prepareEmptyAssistantRetry(runtime.options, pending.turn, round.state)) {
      discardPendingAssistantBubbleOnTurnFailure(runtime);
      runtime.pendingUserTurnStore = undefined;
      clearPendingStreamingState(runtime);
      runtime.storeCompletedTurnResult({
        kind: "failed",
        error: "The model returned final-response-ready, but there is no usable assistant text.",
        state: round.state,
        requestTrace: [...pending.turn.requestTrace],
        toolExecutions: [...pending.turn.toolExecutions],
        compactions: [...pending.turn.compactions],
      });
      runtime.emitEvent({ kind: "assistant-response-completed" });
      return;
    }

    await startStreamingRound(
      runtime,
      round.state,
      pending.pendingUserInput,
      pending.turn,
      pending.streamEnded,
    );
    return;
  }

  const completedResult: RuntimeTurnResult<State, ToolRequest> = {
    kind: "completed",
    ...(round.step.finishReason ? { finishReason: round.step.finishReason } : {}),
    assistantText,
    state: round.state,
    requestTrace: [...pending.turn.requestTrace],
    toolExecutions: [...pending.turn.toolExecutions],
    compactions: [...pending.turn.compactions],
  };

  if (!pending.streamEnded && !runtime.pendingAssistantTextStore.trim()) {
    runtime.pendingAssistantTextStore = assistantText;
    runtime.emitEvent({ kind: "assistant-chunk", text: assistantText });
    runtime.historyStore.push(
      resolveFinalAssistantHistoryMessage(runtime.options, round.state, assistantText),
    );
    runtime.pendingUserTurnStore = undefined;
    clearPendingStreamingState(runtime);
    runtime.storeCompletedTurnResult(completedResult);
    runtime.emitEvent({ kind: "assistant-response-completed" });
    return;
  }

  if (pending.streamEnded) {
    clearPendingStreamingState(runtime);
    runtime.storeCompletedTurnResult(completedResult);
  }
}
