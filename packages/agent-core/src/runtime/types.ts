import type { SessionTranscriptMessage } from "../transcript.js";
import type {
  CompactionResult,
  AskQuestionsRequest,
  JsonObject,
  JsonValue,
  LlmMessage,
  LlmMessageContent,
  LlmProviderToolContentPart,
  LlmTokenUsage,
  LlmStreamEvent,
  LlmTransport,
  PermissionMemoryTarget,
  SubagentSessionArchiveEntry,
  SubagentSessionStatus,
  ToolAgentRoundCompletion,
  ToolApprovalPrompt,
  ToolCallRequest,
  ToolExecutionOutput,
  ToolExecutionHostUi,
  ToolExecutor,
} from "../ports.js";
import type { HookRunner, HookSessionContext } from "../hooks/types.js";

export interface RuntimeToolArtifact {
  kind: "image" | "video";
  path: string;
  mimeType?: string;
}

export interface RuntimeToolExecution<ToolRequest> {
  toolCallId: string;
  toolName: string;
  request: ToolRequest;
  output: string;
  failed: boolean;
  artifacts?: RuntimeToolArtifact[];
  hostUi?: import("../ports.js").ToolExecutionHostUi;
}

import type { PreToolUseGateResult } from "../hooks/tool-hooks.js";

/** Where the host should anchor a finalized thinking segment in the timeline. */
export type AssistantThinkingSegmentPlacement = "before-next-tool" | "after-stream";

export type PendingEarlyToolExecutionOutcome<ToolRequest> =
  | {
      kind: "completed";
      request: ToolRequest;
      execution: RuntimeToolExecution<ToolRequest>;
      output: ToolExecutionOutput;
      enqueueDeferredGuidance: boolean;
      postHookToolInput?: JsonObject;
      fatalError?: string;
    }
  | {
      /** Early allow scheduled background execution; formal must not schedule again. */
      kind: "background-scheduled";
      request: ToolRequest;
      postHookToolInput?: JsonObject;
      preGate?: PreToolUseGateResult<ToolRequest>;
    }
  | {
      /** User denied/guided during early-stream approval; formal commits the failure. */
      kind: "rejected";
      request: ToolRequest;
      resultText: string;
      preGate?: PreToolUseGateResult<ToolRequest>;
    }
  | {
      kind: "deferred";
      reason:
        | "schema-error"
        | "authorization-error"
        | "background-required"
        | "approval-required"
        | "questions-required"
        | "internal-deferred";
      preGate?: PreToolUseGateResult<ToolRequest>;
    };

export interface PendingEarlyToolExecution<ToolRequest> {
  toolCallId: string;
  toolName: string;
  argumentsJson: string;
  canonicalArgumentsJson: string;
  outcome: Promise<PendingEarlyToolExecutionOutcome<ToolRequest>>;
}

/** Single-slot early approval: head shows as pendingApproval; rest wait here. */
export interface EarlyStreamApprovalQueueItem<State, ToolRequest> {
  pendingUserInput: string;
  state: State;
  request: ToolRequest;
  prompt: ToolApprovalPrompt;
  rememberTarget?: PermissionMemoryTarget;
  toolCallId: string;
  toolName: string;
  argumentsJson: string;
  canonicalArgumentsJson: string;
  turn: RuntimeTurnContext<ToolRequest>;
  earlyToolExecutions: Map<string, PendingEarlyToolExecution<ToolRequest>>;
  resumeAsStreaming: boolean;
  streamingEmitBeginResponse: boolean;
  resolveDecision: (decision: RuntimeApprovalDecision) => void;
}

export type PendingApprovalSource = "early-stream" | "formal" | "code-mode";

export interface RuntimeCompactionRecord extends CompactionResult {
  transcriptDirPath?: string;
}

export interface ThreadMessage {
  text: string;
  senderThreadId: string;
  additionalContexts: readonly string[];
}

export interface DeferredUserGuidance {
  additionalContexts?: readonly string[];
  userMessage: string;
  contentForLlm: string;
  userTextStart?: number;
  historyContent?: LlmMessageContent;
}

export interface RuntimeStatePreparationResult<State> {
  state: State;
  changed: boolean;
}

export interface RuntimeHistoryPreparationResult {
  history: LlmMessage[];
  changed: boolean;
}

export type RuntimeEvent<ToolRequest> =
  | {
      kind: "background-task-changed";
      task: import("../background-tasks.js").BackgroundTaskRecord;
    }
  | {
      kind: "background-task-output";
      task: import("../background-tasks.js").BackgroundTaskRecord;
      chunk: string;
    }
  | ({
      kind: "background-task-notification";
    } & import("../background-tasks.js").BackgroundTaskNotification)
  | {
      kind: "background-task-error";
      taskId?: string;
      error: string;
    }
  | {
      kind: "begin-assistant-response";
      /** First history entry owned by this response, including continuations without a new user turn. */
      harnessHistoryStart?: number;
      auxKind?: AssistantAuxKind;
      /** Only the first segment of these operations changes the prior response on replay. */
      origin?: "continuation" | "manual-compaction";
    }
  | {
      kind: "update-pending-assistant-thinking";
      text: string;
    }
  | {
      /** Emitted before clearing `thinkingTextStore`; the host may persist it as a standalone UI message. */
      kind: "assistant-thinking-segment-finalized";
      text: string;
      /**
       * `before-next-tool`: finalize before the next tool card (between tools in the same segment).
       * `after-stream`: trailing thinking before the stream ends, placed after all tools.
       */
      placement?: AssistantThinkingSegmentPlacement;
    }
  | {
      kind: "background-compaction-completed";
      text: string;
    }
  | {
      kind: "update-pending-assistant-compaction";
      text: string;
      finalized?: true;
      /** Manual compaction ends its own turn without a text response. */
      manualCompletedAt?: string;
    }
  | {
      kind: "assistant-chunk";
      text: string;
    }
  | {
      kind: "replace-pending-assistant";
      text: string;
    }
  | {
      kind: "assistant-response-completed";
    }
  | {
      kind: "remove-pending-assistant";
    }
  | {
      kind: "history-compacted";
      droppedMessages: number;
      summaryPreview?: string;
    }
  | {
      kind: "session-transcript-sync-failed";
      error: string;
    }
  | {
      kind: "approval-requested";
      approval: RuntimePendingApproval<ToolRequest>;
    }
  | {
      kind: "questions-requested";
      questions: RuntimePendingQuestions<ToolRequest>;
    }
  | {
      kind: "tool-call-started";
      hostUi?: ToolExecutionHostUi;
      toolCallId: string;
      toolName: string;
      request: ToolRequest;
      /** Outer `execute` tool call that issued this call from inside its Code Mode script. */
      parentToolCallId?: string;
    }
  | {
      kind: "approval-resolved";
      toolCallId: string;
      toolName: string;
      request: ToolRequest;
      decisionKind: RuntimeApprovalDecision["kind"];
      /** True when this approval originated from a Code Mode tool call inside `execute` rather than a direct tool call. */
      codeModeInner?: boolean;
    }
  | {
      kind: "background-tool-status";
      phase: "started" | "finished";
      toolName: string;
      request: ToolRequest;
      statusText?: string;
      failed?: boolean;
    }
  | {
      kind: "streaming-tool-preview";
      toolCallId: string;
      toolName: string;
      argumentsJson: string;
    }
  | {
      kind: "provider-tool";
      id: string;
      name: string;
      headlines?: import("@spiritagent/provider").LocalizedToolCardHeadlines;
      detail?: string;
      argumentsJson?: string;
      phase: "start" | "done" | "error";
      input?: JsonValue;
      output?: JsonValue;
      expandable?: boolean;
    }
  | {
      kind: "tool-execution-ui-updated";
      toolCallId: string;
      toolName: string;
      argumentsJson: string;
      hostUi: ToolExecutionHostUi;
    }
  | {
      kind: "tool-execution-finished";
      execution: RuntimeToolExecution<ToolRequest>;
    }
  | {
      kind: "tool-execution-output-chunk";
      toolCallId: string;
      toolName: string;
      request: ToolRequest;
      chunk: string;
    }
  | {
      kind: "plan-updated";
      entries: { title: string; status: "pending" | "in_progress" | "completed" }[];
    }
  | {
      kind: "context-usage-updated";
      usage: LlmTokenUsage;
    }
  | {
      kind: "turn-error-retry";
      attempt: number;
      maxAttempts: number;
      error: string;
    }
  | {
      kind: "turn-error-retry-cleared";
    };

export interface RuntimePendingApproval<ToolRequest> {
  hostUi?: ToolExecutionHostUi;
  requestId?: string;
  prompt: ToolApprovalPrompt;
  request: ToolRequest;
  rememberTarget?: PermissionMemoryTarget;
  toolCallId?: string;
  toolName: string;
  subagentSessionId?: string;
  subagentTitle?: string;
  /** True when this approval originated from a Code Mode tool call inside `execute` rather than a direct tool call. */
  codeModeInner?: boolean;
}

export interface RuntimeSubagentSessionSummary {
  sessionId: string;
  parentToolCallId: string;
  title: string;
  status: SubagentSessionStatus;
  startedAtUnixMs: number;
  updatedAtUnixMs: number;
  completedAtUnixMs?: number;
  latestMessage?: string;
  finalOutput?: string;
  error?: string;
  worktreePath?: string;
  worktreeBranch?: string;
}

export interface RuntimeSubagentSessionArchiveEntry extends SubagentSessionArchiveEntry {
  summary: RuntimeSubagentSessionSummary;
  llmHistory: LlmMessage[];
}

export interface RuntimePendingQuestions<ToolRequest> {
  requestId?: string;
  request: ToolRequest;
  toolCallId: string;
  toolName: string;
  questions: AskQuestionsRequest;
  /** True when these questions originated from a Code Mode tool call inside `execute` rather than a direct tool call. */
  codeModeInner?: boolean;
}

export interface PendingMcpResource {
  server: string;
  displayName: string;
  uri: string;
  mimeType?: string;
  readAtUnixMs: number;
  content: string;
}

export interface PendingWorkspaceTextFile {
  kind: "text";
  path: string;
  totalBytes: number;
  truncated: boolean;
  attachedAtUnixMs: number;
  content: string;
}

export interface PendingWorkspaceImageFile {
  kind: "image";
  path: string;
  attachedAtUnixMs: number;
}

export interface PendingWorkspaceVideoFile {
  kind: "video";
  path: string;
  attachedAtUnixMs: number;
}

export interface PendingWorkspaceAudioFile {
  kind: "audio";
  path: string;
  attachedAtUnixMs: number;
}

export interface PendingWorkspaceDocumentFile {
  kind: "document";
  path: string;
  attachedAtUnixMs: number;
}

export type PendingWorkspaceFile =
  | PendingWorkspaceTextFile
  | PendingWorkspaceImageFile
  | PendingWorkspaceVideoFile
  | PendingWorkspaceAudioFile
  | PendingWorkspaceDocumentFile;

export type AssistantAuxKind = "thinking" | "compacting";

export interface PendingAssistantAux {
  kind: AssistantAuxKind;
  /** Subagent/runtime status. Empty for generic thinking/compacting; hosts draw chrome. */
  statusText: string;
  detailText?: string;
}

export type RuntimeApprovalDecision =
  | { kind: "allow"; remember?: "session" | "config" }
  | { kind: "deny"; resultText?: string }
  | { kind: "guidance"; userMessage: string; resultText?: string };

export type RuntimeTurnResult<State, ToolRequest> =
  | {
      kind: "completed";
      finishReason?: import("@spiritagent/provider").ProviderFinishReason;
      assistantText: string;
      suggestion?: string | null;
      state: State;
      requestTrace: JsonValue[];
      toolExecutions: RuntimeToolExecution<ToolRequest>[];
      compactions: RuntimeCompactionRecord[];
    }
  | {
      kind: "requires-approval";
      approval: RuntimePendingApproval<ToolRequest>;
      requestTrace: JsonValue[];
      toolExecutions: RuntimeToolExecution<ToolRequest>[];
      compactions: RuntimeCompactionRecord[];
    }
  | {
      kind: "requires-questions";
      questions: RuntimePendingQuestions<ToolRequest>;
      requestTrace: JsonValue[];
      toolExecutions: RuntimeToolExecution<ToolRequest>[];
      compactions: RuntimeCompactionRecord[];
    }
  | {
      kind: "failed";
      error: string;
      providerError?: import("@spiritagent/provider").ProviderErrorDetail;
      state?: State;
      requestTrace: JsonValue[];
      toolExecutions: RuntimeToolExecution<ToolRequest>[];
      compactions: RuntimeCompactionRecord[];
    };

export interface RuntimeCompletedManualToolCommandResult<ToolRequest> {
  kind: "completed";
  request: ToolRequest;
  toolName: string;
  output: string;
  failed: boolean;
  backgroundExecution: boolean;
}

export type RuntimeManualToolCommandResult<State, ToolRequest> =
  | RuntimeCompletedManualToolCommandResult<ToolRequest>
  | {
      kind: "requires-approval";
      approval: RuntimePendingApproval<ToolRequest>;
    }
  | {
      kind: "denied";
      request: ToolRequest;
      toolName: string;
      message: string;
    }
  | {
      kind: "submitted-user-turn";
      userMessage: string;
      result: RuntimeTurnResult<State, ToolRequest>;
    }
  | {
      kind: "failed";
      error: string;
      request?: ToolRequest;
    };

export type RuntimeManualToolCommandStartResult<_State, ToolRequest> =
  | RuntimeCompletedManualToolCommandResult<ToolRequest>
  | {
      kind: "started-background";
      request: ToolRequest;
      toolName: string;
      statusText?: string;
    }
  | {
      kind: "started-user-turn";
      userMessage: string;
    }
  | {
      kind: "requires-approval";
      approval: RuntimePendingApproval<ToolRequest>;
    }
  | {
      kind: "denied";
      request: ToolRequest;
      toolName: string;
      message: string;
    }
  | {
      kind: "failed";
      error: string;
      request?: ToolRequest;
    };

export type RuntimeManualForegroundCompactionResult =
  | {
      kind: "completed";
      result: RuntimeCompactionRecord;
    }
  | {
      kind: "failed";
      error: string;
    };

export interface DirectToolTurn<ToolRequest> {
  name: string;
  argumentsJson: string;
  request: ToolRequest;
  execute(signal: AbortSignal): Promise<ToolExecutionOutput>;
}

export interface StreamObserver {
  run(action: () => void): void;
  enqueue(event: LlmStreamEvent): void;
  consume(event: LlmStreamEvent, next: LlmStreamEvent | undefined): void;
  check(
    reason:
      | "ended"
      | "awaiting-first-event"
      | "pending-raw-events"
      | "no-clock"
      | "within-limit"
      | "expired",
    limit: number,
    idle?: number,
  ): void;
  close(outcome: "failed" | "completed" | "cancelled"): void;
}

export interface AgentRuntimeOptions<Config, State, ToolRequest> {
  observeStream?: (turn: object) => StreamObserver;
  harnessTurn?: import("./harness-turn.js").HarnessDriver<ToolRequest>;
  /** Run a single model operation as the whole turn, outside the language-model loop. */
  directToolTurn?: (submission: {
    content: LlmMessageContent;
    input: string;
    images: readonly string[];
    files: readonly PendingWorkspaceFile[];
  }) => DirectToolTurn<ToolRequest>;
  backgroundTasks?: {
    manager: import("./session-tasks.js").SessionTaskManager;
    scope: import("./session-tasks.js").TaskScope;
    persistHistory(): Promise<void>;
  };
  config: Config;
  llmTransport: LlmTransport<Config, State>;
  toolExecutor: ToolExecutor<ToolRequest>;
  createToolAgentState: (history: LlmMessage[], userInput: string) => State;
  createContinuationState?: (history: LlmMessage[]) => State;
  appendToolResultMessage: (state: State, toolCallId: string, content: string) => State;
  assistantToolCallMessageFromState?: (
    state: State,
    calls: ToolCallRequest[],
  ) => LlmMessage | undefined;
  finalAssistantHistoryMessageFromState?: (state: State, assistantText: string) => LlmMessage;
  appendUserMessage?: (state: State, content: string) => State;
  appendUserLlmMessage?: (state: State, message: LlmMessage) => State;
  extractAssistantText: (state: State) => string | undefined;
  truncateStateForContextRetry?: (state: State) => RuntimeStatePreparationResult<State>;
  truncateHistoryForCompaction?: (history: LlmMessage[]) => RuntimeHistoryPreparationResult;
  rebuildRetryStateAfterCompaction?: (
    history: LlmMessage[],
    pendingUserInput: string,
    retryState: State,
  ) => State;
  maxForegroundOverflowRetries?: number;
  contextLength?: number;
  /** Evaluated when starting a summary so the host can use the resolved request profile. */
  backgroundCompaction?: boolean | (() => boolean);
  onEvent?: (event: RuntimeEvent<ToolRequest>) => void;
  hookRunner?: HookRunner;
  hookSessionContext?: HookSessionContext;
  /**
   * Receives the transcript messages of the current history and appends the ones the durable
   * transcript does not hold yet. Resolves to the transcript directory.
   */
  syncSessionTranscript?: (input: {
    messages: SessionTranscriptMessage[];
    sessionId?: string;
  }) => Promise<string | undefined>;
  persistToolOutputArchive?: (input: {
    sessionId?: string;
    toolCallId?: string;
    content: string;
    messageIndex?: number;
  }) => Promise<string | undefined>;
  /**
   * Stores an inline base64 image returned by a tool and resolves to its path. Resolves to
   * undefined when the bytes are not an image that models accept.
   */
  persistToolOutputImage?: (base64: string) => Promise<string | undefined>;
  persistUserMedia?: (
    path: string,
    kind: "image" | "video" | "audio" | "document",
  ) => Promise<string>;
  resolveWorkspaceFilesFromInput?: (
    userInput: string,
  ) => Promise<PendingWorkspaceFile[]> | PendingWorkspaceFile[];
  nestedAgentsTracker?: import("../nested-agents.js").NestedAgentsTrackerPort;
}

export interface RuntimeTurnContext<ToolRequest> {
  requestTrace: JsonValue[];
  toolExecutions: RuntimeToolExecution<ToolRequest>[];
  compactions: RuntimeCompactionRecord[];
  foregroundOverflowRetries: number;
  /** MCP examples can include assistant messages that have not reached the model yet. */
  pendingMcpPromptStart?: number;
  /** Held outside history until a usable reply incorporates any provider tool results. */
  emptyAssistantRetry?: LlmMessage;
  deferredUserGuidances: DeferredUserGuidance[];
}

interface PendingApprovalStateBase<ToolRequest> {
  requestId: string;
  pendingUserInput: string;
  request: ToolRequest;
  prompt: ToolApprovalPrompt;
  rememberTarget?: PermissionMemoryTarget;
  toolCallId: string;
  toolName: string;
  argumentsJson: string;
  remainingCalls: ToolCallRequest[];
  turn: RuntimeTurnContext<ToolRequest>;
  resumeAsStreaming: boolean;
  streamingEmitBeginResponse: boolean;
  earlyToolExecutions?: Map<string, PendingEarlyToolExecution<ToolRequest>>;
}

export interface FormalPendingApprovalState<
  State,
  ToolRequest,
> extends PendingApprovalStateBase<ToolRequest> {
  state: State;
  /** Defaults to `"formal"` when omitted. */
  source?: "formal" | "early-stream";
  /** Set when source is early-stream; continuePendingApproval resolves the early waiter. */
  resolveEarlyDecision?: (decision: RuntimeApprovalDecision) => void;
}

export interface CodeModePendingApprovalState<
  ToolRequest,
> extends PendingApprovalStateBase<ToolRequest> {
  source: "code-mode";
  /** Resolves the suspended sandbox call when the user responds. */
  resolveCodeModeDecision: (decision: RuntimeApprovalDecision) => void;
}

export type PendingApprovalState<State, ToolRequest> =
  | FormalPendingApprovalState<State, ToolRequest>
  | CodeModePendingApprovalState<ToolRequest>;

export interface PendingQuestionsState<ToolRequest> {
  requestId: string;
  request: ToolRequest;
  questions: AskQuestionsRequest;
  toolCallId: string;
  toolName: string;
  resolveCodeModeQuestions: (result: import("../ports.js").AskQuestionsResult) => void;
}

export interface PendingToolCallContinuation<State, ToolRequest> {
  pendingUserInput: string;
  state: State;
  calls: ToolCallRequest[];
  turn: RuntimeTurnContext<ToolRequest>;
  resumeAsStreaming: boolean;
  streamingEmitBeginResponse: boolean;
  earlyToolExecutions?: Map<string, PendingEarlyToolExecution<ToolRequest>>;
}

export interface PendingManualApprovalState<ToolRequest> {
  requestId: string;
  request: ToolRequest;
  prompt: ToolApprovalPrompt;
  rememberTarget?: PermissionMemoryTarget;
  toolName: string;
}

export interface PendingStreamingRound<State, ToolRequest> {
  pendingUserInput: string;
  /** Round state at stream start; early approval / execute uses resolveTurnToolState when available. */
  streamState: State;
  turn: RuntimeTurnContext<ToolRequest>;
  observer?: StreamObserver;
  rawEvents: LlmStreamEvent[];
  completedProviderTools: Map<string, LlmProviderToolContentPart>;
  earlyToolExecutions: Map<string, PendingEarlyToolExecution<ToolRequest>>;
  completion: ToolAgentRoundCompletion<State> | undefined;
  completionHandled: boolean;
  receivedStreamEvent: boolean;
  streamEnded: boolean;
  streamConsumerFinished: boolean;
  cancel: (() => void) | undefined;
}

export interface PendingToolAgentRound<State, ToolRequest> {
  pendingUserInput: string;
  state: State;
  turn: RuntimeTurnContext<ToolRequest>;
  completion: ToolAgentRoundCompletion<State> | undefined;
  completionHandled: boolean;
}

export interface PendingToolCallBackgroundToolExecution<State, ToolRequest> {
  kind: "tool-call";
  pendingUserInput: string;
  state: State;
  request: ToolRequest;
  toolCallId: string;
  toolName: string;
  argumentsJson: string;
  startedAtUnixMs: number;
  postHookToolInput?: JsonObject;
  remainingCalls: ToolCallRequest[];
  turn: RuntimeTurnContext<ToolRequest>;
  resumeAsStreaming: boolean;
  streamingEmitBeginResponse: boolean;
  earlyToolExecutions?: Map<string, PendingEarlyToolExecution<ToolRequest>>;
  statusText: string | undefined;
  output: ToolExecutionOutput | undefined;
  failed: boolean | undefined;
}

export interface StartedBackgroundToolExecution {
  startedAtUnixMs: number;
  result: Promise<{ output: ToolExecutionOutput; failed: boolean }>;
}

/** Results commit after prior tools; opted-in executions can already be running. */
export interface DeferredBackgroundToolExecutionSpec<_State, ToolRequest> {
  pendingUserInput: string;
  request: ToolRequest;
  toolCallId: string;
  toolName: string;
  argumentsJson: string;
  turn: RuntimeTurnContext<ToolRequest>;
  resumeAsStreaming: boolean;
  streamingEmitBeginResponse: boolean;
  earlyToolExecutions?: Map<string, PendingEarlyToolExecution<ToolRequest>>;
  postHookToolInput?: JsonObject;
  startedExecution?: StartedBackgroundToolExecution;
}

export interface PendingManualBackgroundToolExecution<ToolRequest> {
  kind: "manual";
  request: ToolRequest;
  toolName: string;
  statusText: string | undefined;
  output: ToolExecutionOutput | undefined;
  failed: boolean | undefined;
}

export type PendingBackgroundToolExecution<State, ToolRequest> =
  | PendingToolCallBackgroundToolExecution<State, ToolRequest>
  | PendingManualBackgroundToolExecution<ToolRequest>;

export type ForegroundCompactionTrigger =
  | { kind: "threshold" }
  | { kind: "overflow"; error: string };

export interface PendingAutoForegroundCompaction<State, ToolRequest> {
  kind: "auto-retry";
  pendingUserInput: string;
  retryState: State;
  retryHistory?: LlmMessage[];
  turn: RuntimeTurnContext<ToolRequest>;
  trigger: ForegroundCompactionTrigger;
  alreadyPresented?: boolean;
  toolTruncationApplied: boolean;
  resumeAsStreaming: boolean;
  streamingEmitBeginResponse: boolean;
  compactedHistory: LlmMessage[] | undefined;
  result: RuntimeCompactionRecord | undefined;
  failure: string | undefined;
  abortController?: AbortController;
}

export interface PendingManualForegroundCompaction {
  kind: "manual";
  compactedHistory: LlmMessage[] | undefined;
  result: RuntimeCompactionRecord | undefined;
  failure: string | undefined;
  abortController?: AbortController;
}

export type PendingForegroundCompaction<State, ToolRequest> =
  | PendingAutoForegroundCompaction<State, ToolRequest>
  | PendingManualForegroundCompaction;

export interface StartBackgroundToolExecutionOptions<State, ToolRequest> {
  pendingUserInput: string;
  state: State;
  request: ToolRequest;
  toolCallId: string;
  toolName: string;
  argumentsJson: string;
  remainingCalls: ToolCallRequest[];
  turn: RuntimeTurnContext<ToolRequest>;
  resumeAsStreaming?: boolean;
  streamingEmitBeginResponse?: boolean;
  earlyToolExecutions?: Map<string, PendingEarlyToolExecution<ToolRequest>>;
  postHookToolInput?: JsonObject;
  startedExecution?: StartedBackgroundToolExecution;
}

export interface ScheduleBackgroundToolExecutionOptions<State, ToolRequest> {
  pendingUserInput: string;
  state: State;
  request: ToolRequest;
  toolCallId: string;
  toolName: string;
  argumentsJson: string;
  turn: RuntimeTurnContext<ToolRequest>;
  resumeAsStreaming?: boolean;
  streamingEmitBeginResponse?: boolean;
  earlyToolExecutions?: Map<string, PendingEarlyToolExecution<ToolRequest>>;
  postHookToolInput?: JsonObject;
}

export interface QueuePendingToolCallContinuationOptions<State, ToolRequest> {
  state: State;
  pendingUserInput: string;
  calls: ToolCallRequest[];
  turn: RuntimeTurnContext<ToolRequest>;
  resumeAsStreaming?: boolean;
  streamingEmitBeginResponse?: boolean;
  earlyToolExecutions?: Map<string, PendingEarlyToolExecution<ToolRequest>>;
}

export interface ProcessToolCallsAsyncOptions<State, ToolRequest> {
  state: State;
  pendingUserInput: string;
  calls: ToolCallRequest[];
  turn: RuntimeTurnContext<ToolRequest>;
  resumeAsStreaming?: boolean;
  streamingEmitBeginResponse?: boolean;
  earlyToolExecutions?: Map<string, PendingEarlyToolExecution<ToolRequest>>;
}

export interface StartForegroundCompactionOptions<State, ToolRequest> {
  retryState: State;
  pendingUserInput: string;
  turn: RuntimeTurnContext<ToolRequest>;
  trigger: ForegroundCompactionTrigger;
  toolTruncationApplied: boolean;
  resumeAsStreaming?: boolean;
  streamingEmitBeginResponse?: boolean;
}
