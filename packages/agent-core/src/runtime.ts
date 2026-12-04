import { formatBackgroundTaskNotification } from "./background-tasks.js";
import { EXECUTE_TOOL_NAME } from "./code-mode-config.js";
import {
  buildExecuteHostToolDefinition,
  isExecuteToolRequest,
  type ExecuteToolRequest,
} from "./code-mode.js";
import { runCodeModeExecuteTool, type CodeModeRuntimeHost } from "./runtime/code-mode-execution.js";
import { createSessionTaskExecutor } from "./runtime/session-task-executor.js";
import {
  waitForTaskDelay,
  type SessionTaskContext,
  type SessionTaskResult,
} from "./runtime/session-tasks.js";
import { formatUserMessageContentForLlm } from "./runtime/user-turn-timestamp.js";
import { formatNestedAgentsReminder, type NestedAgentsNotification } from "./nested-agents.js";
import type {
  AskQuestionsResult,
  SubagentRequest,
  AssistantAuxArchiveEntry,
  ChatArchive,
  ImageGenerationRequest,
  VideoGenerationRequest,
  JsonValue,
  LlmMessage,
  LlmStreamEvent,
  ToolExecutionHostUi,
  ToolExecutionOutput,
  ToolRequestExecutionMetadata,
  ToolAgentRoundCompletion,
  ToolCallRequest,
  StoredLlmMessageArchiveEntry,
} from "./ports.js";
import {
  DEFAULT_IMAGE_GENERATION_SIZE,
  DEFAULT_VIDEO_GENERATION_DURATION,
  cloneLlmProviderState,
  cloneLlmMessageContent,
  createLlmMessageContentFromText,
  createToolExecutionTextOutput,
  llmMessageTextContent,
  normalizeStoredLlmMessage,
} from "./ports.js";
import { STREAM_STALL_TIMEOUT_MS } from "./runtime/constants.js";
import {
  buildToolContinuationStateFromHistory,
  cloneHistory,
  createTurnContext,
  enqueueDeferredToolOutputGuidance,
  enqueueDeferredUserGuidance,
  formatApprovalRejectionText,
  hasUnansweredAssistantToolCalls,
  pendingMcpResourceFromReadResult,
  promptMessagesFromValue,
  renderError,
  repairMissingToolResultsInHistory,
  shortLabelForPendingMcpResource,
} from "./runtime/helpers.js";
import type { ToolAgentActiveSkill } from "./tool-agent.js";
import { prependSubagentWorktreeMeta } from "./runtime/subagent-worktree-meta.js";
import { buildParentSubagentToolResultText } from "./runtime/subagent-parent-tool-result.js";
import { scopeAgentRuntimeOptionsForSubagentWorkspace } from "./runtime/subagent-workspace-scope.js";
import { prepareSubmittedUserTurn as prepareSubmittedUserTurnInternal } from "./runtime/context.js";
import {
  appendHookAdditionalContexts,
  resolveHookRunner,
  resolveHookSessionContext,
  SubmitPromptHookDeniedError,
} from "./hooks/index.js";
import {
  continuePendingManualToolApproval as continuePendingManualToolApprovalInternal,
  startManualToolCommand as startManualToolCommandInternal,
  startManualToolRequest as startManualToolRequestInternal,
  waitForCompletedManualToolCommandResult as waitForCompletedManualToolCommandResultInternal,
  waitForStartedManualToolCommandResult as waitForStartedManualToolCommandResultInternal,
} from "./runtime/manual-tools.js";
import {
  executeAuthorizedToolCall as executeAuthorizedToolCallInternal,
  handlePendingToolAgentRoundCompletion as handlePendingToolAgentRoundCompletionInternal,
  pollPendingToolAgentRound as pollPendingToolAgentRoundInternal,
  commitSyntheticToolExecutionFailure,
  clearEarlyApprovalWaiters,
  processToolCalls as processToolCallsInternal,
  processToolCallsAsync as processToolCallsAsyncInternal,
  pumpEarlyApprovalQueue,
  resumePendingApproval as resumePendingApprovalInternal,
  runTurnLoop as runTurnLoopInternal,
  startToolAgentRoundAsync as startToolAgentRoundAsyncInternal,
  waitForCompletedTurnResult as waitForCompletedTurnResultInternal,
} from "./runtime/turn-machine.js";
import {
  pollPendingBackgroundToolExecution as pollPendingBackgroundToolExecutionInternal,
  scheduleBackgroundToolExecutionAsync as scheduleBackgroundToolExecutionAsyncInternal,
  startBackgroundToolExecutionAsync as startBackgroundToolExecutionAsyncInternal,
  startManualBackgroundToolExecution as startManualBackgroundToolExecutionInternal,
} from "./runtime/background-tools.js";
import {
  compactHistoryImmediate as compactHistoryImmediateInternal,
  pollPendingHistoryCompaction as pollPendingHistoryCompactionInternal,
  startHistoryCompactionAsync as startHistoryCompactionAsyncInternal,
  startManualHistoryCompactionAsync as startManualHistoryCompactionAsyncInternal,
  waitForCompletedManualHistoryCompactionResult as waitForCompletedManualHistoryCompactionResultInternal,
} from "./runtime/compaction.js";
import { buildSessionTranscriptMessages } from "./transcript.js";
import {
  clearPendingStreamingState as clearPendingStreamingStateInternal,
  clearStreamingUiState as clearStreamingUiStateInternal,
  consumeStreamEvents as consumeStreamEventsInternal,
  currentAuxKind as currentAuxKindInternal,
  currentAuxText as currentAuxTextInternal,
  handlePendingStreamEvent as handlePendingStreamEventInternal,
  handlePendingStreamingCompletion as handlePendingStreamingCompletionInternal,
  handleStreamStallTimeout as handleStreamStallTimeoutInternal,
  pollPendingStreamingRound as pollPendingStreamingRoundInternal,
  startStreamingRound as startStreamingRoundInternal,
} from "./runtime/streaming.js";
import { performToolExecution as performToolExecutionInternal } from "./runtime/tool-execution.js";
import { buildRuntimeToolExecution } from "./runtime/turn-machine.js";
import {
  prepareAndSyncRuntimeToolResultToHistory,
  type RuntimeToolResultDiscoveryContext,
} from "./runtime/tool-output-append.js";
import type {
  AgentRuntimeOptions,
  AssistantAuxKind,
  DeferredUserGuidance,
  EarlyStreamApprovalQueueItem,
  PendingAssistantAux,
  PendingEarlyToolExecution,
  PendingApprovalState,
  PendingBackgroundToolExecution,
  PendingHistoryCompaction,
  PendingQuestionsState,
  PendingMcpResource,
  PendingWorkspaceFile,
  PendingManualApprovalState,
  PendingStreamingRound,
  PendingToolCallContinuation,
  DeferredBackgroundToolExecutionSpec,
  PendingToolAgentRound,
  RuntimeApprovalDecision,
  RuntimeCompletedManualToolCommandResult,
  RuntimeCompactionRecord,
  RuntimeEvent,
  RuntimeManualHistoryCompactionResult,
  RuntimeManualToolCommandResult,
  RuntimeManualToolCommandStartResult,
  RuntimePendingApproval,
  RuntimeSubagentSessionArchiveEntry,
  RuntimeSubagentSessionSummary,
  RuntimePendingQuestions,
  RuntimeToolExecution,
  RuntimeTurnContext,
  RuntimeTurnResult,
} from "./runtime/types.js";
import type { ContextRuntime } from "./runtime/context.js";
import type { ManualToolsRuntime } from "./runtime/manual-tools.js";
import type { TurnMachineRuntime } from "./runtime/turn-machine.js";
import type { BackgroundToolsRuntime } from "./runtime/background-tools.js";
import type { CompactionRuntime } from "./runtime/compaction.js";
import type { StreamingRuntime } from "./runtime/streaming.js";
import type { ToolExecutionRuntime } from "./runtime/tool-execution.js";

export { pendingWorkspaceFilesFromInput, referencedPathsFromInput } from "./runtime/helpers.js";
export { buildParentSubagentToolResultText } from "./runtime/subagent-parent-tool-result.js";
export type {
  AgentRuntimeOptions,
  AssistantAuxKind,
  PendingAssistantAux,
  PendingMcpResource,
  PendingWorkspaceFile,
  RuntimeApprovalDecision,
  RuntimeCompletedManualToolCommandResult,
  RuntimeCompactionRecord,
  RuntimeEvent,
  RuntimeHistoryPreparationResult,
  RuntimeManualHistoryCompactionResult,
  RuntimeManualToolCommandResult,
  RuntimeManualToolCommandStartResult,
  RuntimePendingApproval,
  RuntimeSubagentSessionArchiveEntry,
  RuntimeSubagentSessionSummary,
  RuntimePendingQuestions,
  RuntimeStatePreparationResult,
  RuntimeToolExecution,
  RuntimeTurnResult,
  SubagentSessionDelegate,
  SubagentSessionExecutionRequest,
  SubagentWorkspaceBootstrap,
  SubagentWorkspaceBootstrapInput,
  SubagentWorkspaceBootstrapResult,
} from "./runtime/types.js";

export class AgentRuntime<Config, State, ToolRequest> {
  private options: AgentRuntimeOptions<Config, State, ToolRequest>;
  private historyStore: LlmMessage[];
  private requestTraceStore: JsonValue[];
  private eventQueueStore: RuntimeEvent<ToolRequest>[];
  private pendingBackgroundToolStatusStore: string | undefined;
  private pendingImagePathsStore: string[];
  private pendingMcpResourcesStore: PendingMcpResource[];
  private pendingMcpAppContextsStore: Map<string, import("./tool-agent.js").ToolAgentMcpAppContext>;
  private pendingAssistantTextStore: string;
  private thinkingTextStore: string;
  private toolPreviewSeenInStreamRoundStore = false;
  private providerBuiltinToolTerminalSeenInStreamRoundStore = false;
  private awaitingPostBuiltInToolStreamDeltaStore = false;
  private compactionTextStore: string;
  private pendingUserTurnStore: string | undefined;
  private pendingApproval: PendingApprovalState<State, ToolRequest> | undefined;
  private earlyApprovalQueue: EarlyStreamApprovalQueueItem<State, ToolRequest>[] = [];
  private codeModeApprovalQueue: PendingApprovalState<State, ToolRequest>[] = [];
  private pendingApprovalSlotWaiters: Array<(canProceed: boolean) => void> = [];
  private earlyApprovalOrderChain: Promise<void> | undefined;
  private pendingQuestions: PendingQuestionsState<ToolRequest> | undefined;
  private codeModeQuestionsQueue: PendingQuestionsState<ToolRequest>[] = [];
  private foregroundCodeModeAbortController = new AbortController();
  private readonly codeModeFinishTaskExecutions = new Map<
    string,
    RuntimeToolExecution<ToolRequest>
  >();
  private readonly codeModeNestedAgentsByToolCallId = new Map<string, NestedAgentsNotification[]>();
  private readonly deliveredCodeModeToolCallIds = new Set<string>();
  private readonly runtimeDeferredUserGuidances: DeferredUserGuidance[] = [];
  private pendingManualApproval: PendingManualApprovalState<ToolRequest> | undefined;
  private pendingStreamingRound: PendingStreamingRound<State, ToolRequest> | undefined;
  private pendingToolAgentRound: PendingToolAgentRound<State, ToolRequest> | undefined;
  private pendingToolCallContinuation: PendingToolCallContinuation<State, ToolRequest> | undefined;
  private pendingBackgroundToolExecution:
    | PendingBackgroundToolExecution<State, ToolRequest>
    | undefined;
  private deferredBackgroundToolExecutions: DeferredBackgroundToolExecutionSpec<
    State,
    ToolRequest
  >[] = [];
  private readonly turnToolStateByTurn = new WeakMap<RuntimeTurnContext<ToolRequest>, State>();
  private pendingHistoryCompaction: PendingHistoryCompaction<State, ToolRequest> | undefined;
  private childSessionsStore: RuntimeSubagentSessionArchiveEntry[];
  /** pendingToolCallContinuation is already cleared during a synchronous await of performToolExecution, so these are counted separately */
  private inFlightSynchronousToolExecutionsStore = 0;
  private completedTurnResultStore: RuntimeTurnResult<State, ToolRequest> | undefined;
  private completedManualToolCommandResultStore:
    | RuntimeCompletedManualToolCommandResult<ToolRequest>
    | undefined;
  private completedManualHistoryCompactionResultStore:
    | RuntimeManualHistoryCompactionResult
    | undefined;
  private pendingStartedAtStore: number | undefined;
  private pendingLastEventAtStore: number | undefined;
  private streamChunkCounterStore: number;
  private loopEnabledStore: boolean;
  private readonly runtimeDepthStore: number;
  private childSessionCounterStore: number;
  private baseToolExecutor: AgentRuntimeOptions<Config, State, ToolRequest>["toolExecutor"];
  private baseLlmTransport: AgentRuntimeOptions<Config, State, ToolRequest>["llmTransport"];
  private readonly managedSubagents = new Map<
    string,
    {
      parentToolCallId: string;
      childRecord: RuntimeSubagentSessionArchiveEntry;
      childRuntime: AgentRuntime<Config, State, ToolRequest>;
    }
  >();
  private lastSubmittedUserInputStore = "";
  private readonly pendingTaskHookContexts: LlmMessage[] = [];
  private taskNotificationsStore: import("./background-tasks.js").BackgroundTaskNotification[] = [];
  // Notification writes must settle before the host releases its session lease.
  private readonly taskNotificationPreparations = new Set<Promise<State>>();
  private foregroundGeneration = 0;
  private shuttingDown = false;

  constructor(
    options: AgentRuntimeOptions<Config, State, ToolRequest>,
    initialHistory: LlmMessage[] = [],
    runtimeDepth = 0,
  ) {
    this.baseToolExecutor = options.toolExecutor;
    this.baseLlmTransport = options.llmTransport;
    this.options = this.configureOptions(options);
    this.historyStore = cloneHistory(initialHistory);
    this.requestTraceStore = [];
    this.eventQueueStore = [];
    this.pendingImagePathsStore = [];
    this.pendingMcpResourcesStore = [];
    this.pendingMcpAppContextsStore = new Map();
    this.pendingAssistantTextStore = "";
    this.thinkingTextStore = "";
    this.toolPreviewSeenInStreamRoundStore = false;
    this.providerBuiltinToolTerminalSeenInStreamRoundStore = false;
    this.awaitingPostBuiltInToolStreamDeltaStore = false;
    this.compactionTextStore = "";
    this.childSessionsStore = [];
    this.streamChunkCounterStore = 0;
    this.loopEnabledStore = false;
    this.runtimeDepthStore = runtimeDepth;
    this.childSessionCounterStore = 0;
    this.restoreLastUserInput();
  }

  /** Rebind the idle foreground while active tasks retain their original executors and models. */
  replaceHostOptions(options: AgentRuntimeOptions<Config, State, ToolRequest>): void {
    if (this.isBusy() || this.hasPendingApproval() || this.hasPendingQuestions()) {
      throw new Error("Host options can only change after the foreground turn has stopped.");
    }
    const backgroundTasks = this.options.backgroundTasks;
    const previousNestedAgentsState = this.options.nestedAgentsTracker?.snapshotState();
    this.baseToolExecutor = options.toolExecutor;
    this.baseLlmTransport = options.llmTransport;
    this.options = this.configureOptions({
      ...options,
      ...(backgroundTasks ? { backgroundTasks } : {}),
    });
    if (previousNestedAgentsState && this.options.nestedAgentsTracker) {
      this.options.nestedAgentsTracker.restoreState(previousNestedAgentsState);
    }
  }

  private configureOptions(
    options: AgentRuntimeOptions<Config, State, ToolRequest>,
  ): AgentRuntimeOptions<Config, State, ToolRequest> {
    return options.backgroundTasks
      ? {
          ...options,
          toolExecutor: createSessionTaskExecutor(options.toolExecutor, {
            ...options.backgroundTasks,
            executeCodeMode: (request, toolCallId, context) =>
              this.executeManagedCodeMode(request, toolCallId, context),
          }),
          llmTransport: new Proxy(options.llmTransport, {
            get: (target, key) => {
              if (key === "startToolAgentRound") {
                return async (config: Config, state: State, tools: JsonValue) =>
                  target.startToolAgentRound(
                    config,
                    await this.prepareTaskNotificationState(state),
                    tools,
                  );
              }
              if (key === "startToolAgentRoundStreaming" && target.startToolAgentRoundStreaming) {
                return async (config: Config, state: State, tools: JsonValue) =>
                  target.startToolAgentRoundStreaming!(
                    config,
                    await this.prepareTaskNotificationState(state),
                    tools,
                  );
              }
              const value: unknown = Reflect.get(target, key);
              return typeof value === "function" ? value.bind(target) : value;
            },
          }),
        }
      : options;
  }

  private restoreLastUserInput(): void {
    const message = [...this.historyStore]
      .reverse()
      .find(
        (entry) =>
          entry.role === "user" &&
          !llmMessageTextContent(entry.content).includes("\ntask_event_id: "),
      );
    this.lastSubmittedUserInputStore = message ? llmMessageTextContent(message.content) : "";
  }

  private prepareTaskNotificationState(state: State, restored = false): Promise<State> {
    if (this.shuttingDown) return Promise.reject(new Error("Runtime is shutting down."));
    const generation = this.foregroundGeneration;
    const operation = this.prepareTaskNotificationStateInner(state, restored);
    this.taskNotificationPreparations.add(operation);
    return operation
      .then((prepared) => {
        if (generation !== this.foregroundGeneration) {
          throw new Error("The foreground turn stopped before model dispatch.");
        }
        return prepared;
      })
      .finally(() => this.taskNotificationPreparations.delete(operation));
  }

  private async prepareTaskNotificationStateInner(state: State, restored: boolean): Promise<State> {
    const tasks = this.options.backgroundTasks;
    if (
      !tasks ||
      hasUnansweredAssistantToolCalls(this.historyStore) ||
      this.pendingApproval ||
      this.pendingQuestions
    )
      return state;
    const notifications = tasks.manager.pendingNotifications(tasks.scope);
    const contexts = this.pendingTaskHookContexts.splice(0);
    if (notifications.length === 0 && contexts.length === 0) return state;
    const added: import("./background-tasks.js").BackgroundTaskNotification[] = [];
    for (const task of notifications) {
      const marker = `\ntask_event_id: ${task.terminalEventId}\n`;
      const existing = this.historyStore.find(
        (message) =>
          message.role === "user" && llmMessageTextContent(message.content).includes(marker),
      );
      const content = existing
        ? llmMessageTextContent(existing.content)
        : formatUserMessageContentForLlm(formatBackgroundTaskNotification(task));
      if (!existing)
        this.historyStore.push({ role: "user", content: createLlmMessageContentFromText(content) });
      const notification: import("./background-tasks.js").BackgroundTaskNotification = {
        task: structuredClone(task),
        content,
        restored,
      };
      try {
        notification.output = await tasks.manager.readOutputPreview(task.id, tasks.scope);
      } catch (error) {
        notification.outputError = renderError(error);
        this.emitEvent({
          kind: "background-task-error",
          taskId: task.id,
          error: notification.outputError,
        });
      }
      added.push(notification);
      if (
        !this.taskNotificationsStore.some(
          (entry) => entry.task.terminalEventId === task.terminalEventId,
        )
      ) {
        this.taskNotificationsStore.push(notification);
      }
    }
    this.historyStore.push(...contexts);
    await tasks.persistHistory();
    for (const item of added) {
      await tasks.manager.markNotified(item.task.id, tasks.scope);
      this.emitEvent({ kind: "background-task-notification", ...item, restored });
    }
    return buildToolContinuationStateFromHistory(
      this.options,
      this.historyStore,
      this.pendingUserTurnStore ?? this.lastSubmittedUserInputStore,
    );
  }

  async restoreBackgroundTaskNotifications(): Promise<void> {
    const tasks = this.options.backgroundTasks;
    if (!tasks) return;
    if (this.isBusy()) throw new Error("Task recovery requires an idle session.");
    await tasks.manager.restore();
    this.restoreLastUserInput();
    const state = buildToolContinuationStateFromHistory(
      this.options,
      this.historyStore,
      this.lastSubmittedUserInputStore,
    );
    await this.prepareTaskNotificationState(state, true);
  }

  backgroundTaskRecords(): import("./background-tasks.js").BackgroundTaskRecord[] {
    return this.options.backgroundTasks?.manager.records() ?? [];
  }

  backgroundTaskNotifications(): import("./background-tasks.js").BackgroundTaskNotification[] {
    return structuredClone(this.taskNotificationsStore);
  }

  async settlePendingTaskNotifications(): Promise<void> {
    const settled = await Promise.allSettled(this.taskNotificationPreparations);
    const failures = settled.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (failures.length) {
      throw new AggregateError(failures, "Background task notification persistence failed.");
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.abort();
    const stopping =
      this.options.backgroundTasks && !this.options.backgroundTasks.scope.parentTaskId
        ? this.options.backgroundTasks.manager.shutdown()
        : Promise.resolve();
    this.settleAllCodeModeWaiters();
    const settled = await Promise.allSettled([stopping, this.settlePendingTaskNotifications()]);
    const failures = settled.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (failures.length) throw new AggregateError(failures, "Runtime shutdown failed.");
  }

  private emitCodeModeApprovalRequested(entry: PendingApprovalState<State, ToolRequest>): void {
    this.emitEvent({
      kind: "approval-requested",
      approval: {
        requestId: entry.requestId,
        prompt: entry.prompt,
        request: entry.request,
        ...(entry.rememberTarget !== undefined ? { rememberTarget: entry.rememberTarget } : {}),
        ...(entry.autoReviewBlockReason !== undefined
          ? { autoReviewBlockReason: entry.autoReviewBlockReason }
          : {}),
        toolCallId: entry.toolCallId,
        toolName: entry.toolName,
        codeModeInner: true,
      },
    });
  }

  private emitCodeModeQuestionsRequested(entry: PendingQuestionsState<ToolRequest>): void {
    this.emitEvent({
      kind: "questions-requested",
      questions: {
        requestId: entry.requestId,
        request: entry.request,
        toolCallId: entry.toolCallId,
        toolName: entry.toolName,
        questions: entry.questions,
        codeModeInner: true,
      },
    });
  }

  private enqueueCodeModeApproval(entry: PendingApprovalState<State, ToolRequest>): void {
    if (!this.pendingApproval) {
      this.pendingApproval = entry;
      this.emitCodeModeApprovalRequested(entry);
      return;
    }
    this.codeModeApprovalQueue.push(entry);
  }

  private promoteNextCodeModeApproval(): void {
    if (this.pendingApproval) {
      return;
    }
    const next = this.codeModeApprovalQueue.shift();
    if (!next) {
      return;
    }
    this.pendingApproval = next;
    this.emitCodeModeApprovalRequested(next);
  }

  private enqueueCodeModeQuestions(entry: PendingQuestionsState<ToolRequest>): void {
    if (!this.pendingQuestions) {
      this.pendingQuestions = entry;
      this.emitCodeModeQuestionsRequested(entry);
      return;
    }
    this.codeModeQuestionsQueue.push(entry);
  }

  private promoteNextCodeModeQuestions(): void {
    if (this.pendingQuestions) {
      return;
    }
    const next = this.codeModeQuestionsQueue.shift();
    if (!next) {
      return;
    }
    this.pendingQuestions = next;
    this.emitCodeModeQuestionsRequested(next);
  }

  private settleAllCodeModeWaiters(): void {
    if (this.pendingApproval?.source === "code-mode") {
      const active = this.pendingApproval;
      this.pendingApproval = undefined;
      active.resolveCodeModeDecision?.({ kind: "deny", resultText: "Tool call aborted." });
    }
    for (const queued of this.codeModeApprovalQueue.splice(0)) {
      queued.resolveCodeModeDecision?.({ kind: "deny", resultText: "Tool call aborted." });
    }
    if (this.pendingQuestions) {
      const active = this.pendingQuestions;
      this.pendingQuestions = undefined;
      active.resolveCodeModeQuestions({ status: "skipped" });
    }
    for (const queued of this.codeModeQuestionsQueue.splice(0)) {
      queued.resolveCodeModeQuestions({ status: "skipped" });
    }
  }

  private async appendToolResultMessageWithOutputTruncation(
    state: State,
    toolCallId: string,
    content: string,
    discoveryContext?: RuntimeToolResultDiscoveryContext<ToolRequest>,
  ): Promise<State> {
    const preparedContent = await prepareAndSyncRuntimeToolResultToHistory(
      {
        options: this.options,
        historyStore: this.historyStore,
        takeCodeModeNestedAgentsNotifications: (id) =>
          this.takeCodeModeNestedAgentsNotifications(id),
      },
      toolCallId,
      content,
      discoveryContext,
    );
    return this.options.appendToolResultMessage(state, toolCallId, preparedContent);
  }

  private recordNestedAgentsNotifications(
    outerToolCallId: string,
    notifications: readonly NestedAgentsNotification[],
  ): void {
    if (notifications.length === 0) {
      return;
    }
    if (this.deliveredCodeModeToolCallIds.has(outerToolCallId)) {
      const reminder = formatNestedAgentsReminder(notifications);
      if (reminder) {
        this.recordContextMessage("system", reminder);
      }
      return;
    }
    const existing = this.codeModeNestedAgentsByToolCallId.get(outerToolCallId) ?? [];
    for (const item of notifications) {
      const index = existing.findIndex((candidate) => candidate.path === item.path);
      if (index >= 0) {
        existing[index] = item;
      } else {
        existing.push(item);
      }
    }
    this.codeModeNestedAgentsByToolCallId.set(outerToolCallId, existing);
  }

  private takeCodeModeNestedAgentsNotifications(
    toolCallId: string,
  ): readonly NestedAgentsNotification[] {
    this.deliveredCodeModeToolCallIds.add(toolCallId);
    const collected = this.codeModeNestedAgentsByToolCallId.get(toolCallId) ?? [];
    this.codeModeNestedAgentsByToolCallId.delete(toolCallId);
    return collected;
  }

  private drainRuntimeDeferredGuidances(): DeferredUserGuidance[] {
    return this.runtimeDeferredUserGuidances.splice(0);
  }

  private flushPendingHookContexts(): boolean {
    if (
      this.pendingTaskHookContexts.length === 0 ||
      hasUnansweredAssistantToolCalls(this.historyStore)
    ) {
      return false;
    }
    this.historyStore.push(...this.pendingTaskHookContexts.splice(0));
    return true;
  }

  private consumeCodeModeFinishTaskResult(
    outerToolCallId: string,
    execution: { failed: boolean; hostUi?: ToolExecutionHostUi },
    state: State,
    turn: RuntimeTurnContext<ToolRequest>,
  ): RuntimeTurnResult<State, ToolRequest> | undefined {
    const finishExecution = this.codeModeFinishTaskExecutions.get(outerToolCallId);
    this.codeModeFinishTaskExecutions.delete(outerToolCallId);
    if (
      !finishExecution ||
      !this.loopEnabledStore ||
      execution.failed ||
      execution.hostUi?.backgroundTask?.background
    ) {
      return undefined;
    }
    if (!turn.toolExecutions.some((entry) => entry.toolCallId === finishExecution.toolCallId)) {
      turn.toolExecutions.push(finishExecution);
    }
    this.pendingUserTurnStore = undefined;
    return {
      kind: "completed",
      assistantText: finishExecution.output,
      state,
      requestTrace: [...turn.requestTrace],
      toolExecutions: [...turn.toolExecutions],
      compactions: [...turn.compactions],
    };
  }

  private hasOutstandingToolTurnWorkForResume(): boolean {
    const outstanding = this.readOutstandingToolTurnFlags();
    return (
      outstanding.hasPendingContinuation ||
      this.pendingBackgroundToolExecution !== undefined ||
      outstanding.deferredBgCount > 0
    );
  }

  private async resumeToolTurnAfterResolvedDenial(
    turn: RuntimeTurnContext<ToolRequest>,
    pendingUserInput: string,
    resumeAsStreaming: boolean,
    streamingEmitBeginResponse: boolean,
  ): Promise<void> {
    if (this.hasOutstandingToolTurnWorkForResume()) {
      return;
    }

    if (hasUnansweredAssistantToolCalls(this.historyStore)) {
      return;
    }

    const continuationState = buildToolContinuationStateFromHistory(
      this.options,
      this.historyStore,
      pendingUserInput,
    );
    this.advanceTurnToolState(turn, continuationState);

    if (resumeAsStreaming) {
      await this.startStreamingRound(
        continuationState,
        pendingUserInput,
        turn,
        streamingEmitBeginResponse,
      );
      return;
    }

    this.startToolAgentRoundAsync(continuationState, pendingUserInput, turn);
  }

  history(): readonly LlmMessage[] {
    return this.historyStore;
  }

  requestTrace(): readonly JsonValue[] {
    return this.requestTraceStore;
  }

  childSessions(): readonly RuntimeSubagentSessionSummary[] {
    return this.childSessionsStore.map((entry) => ({ ...entry.summary }));
  }

  loopEnabled(): boolean {
    return this.loopEnabledStore;
  }

  setLoopEnabled(enabled: boolean): void {
    this.loopEnabledStore = enabled;
    this.options.toolExecutor.setLoopToolExposure?.(enabled);
  }

  childSessionArchives(): readonly RuntimeSubagentSessionArchiveEntry[] {
    return this.childSessionsStore.map((entry) => ({
      summary: { ...entry.summary },
      ...(entry.backgroundTaskNotifications
        ? { backgroundTaskNotifications: structuredClone(entry.backgroundTaskNotifications) }
        : {}),
      llmHistory: entry.llmHistory.map((message) => serializeRuntimeLlmMessageForArchive(message)),
    }));
  }

  childSessionArchive(sessionId: string): RuntimeSubagentSessionArchiveEntry | undefined {
    const entry = this.childSessionsStore.find(
      (candidate) => candidate.summary.sessionId === sessionId,
    );
    if (!entry) {
      return undefined;
    }

    return {
      summary: { ...entry.summary },
      ...(entry.backgroundTaskNotifications
        ? { backgroundTaskNotifications: structuredClone(entry.backgroundTaskNotifications) }
        : {}),
      llmHistory: entry.llmHistory.map((message) => serializeRuntimeLlmMessageForArchive(message)),
    };
  }

  drainActiveChildSessionEvents(): Array<{
    sessionId: string;
    parentToolCallId: string;
    events: RuntimeEvent<ToolRequest>[];
  }> {
    const drains: Array<{
      sessionId: string;
      parentToolCallId: string;
      events: RuntimeEvent<ToolRequest>[];
    }> = [];

    for (const pending of this.managedSubagents.values()) {
      drains.push({
        sessionId: pending.childRecord.summary.sessionId,
        parentToolCallId: pending.childRecord.summary.parentToolCallId,
        events: pending.childRuntime.drainEvents(),
      });
    }

    return drains;
  }

  childSessionPendingAuxState(sessionId: string): PendingAssistantAux | undefined {
    const pending = this.findPendingSubagentBySessionId(sessionId);
    if (!pending) {
      return undefined;
    }

    return pending.childRuntime.pendingAuxState();
  }

  drainEvents(): RuntimeEvent<ToolRequest>[] {
    const events = [...this.eventQueueStore];
    this.eventQueueStore = [];
    return events;
  }

  takeCompletedTurnResult(): RuntimeTurnResult<State, ToolRequest> | undefined {
    const result = this.completedTurnResultStore;
    this.completedTurnResultStore = undefined;
    return result;
  }

  takeCompletedManualToolCommandResult():
    | RuntimeCompletedManualToolCommandResult<ToolRequest>
    | undefined {
    const result = this.completedManualToolCommandResultStore;
    this.completedManualToolCommandResultStore = undefined;
    return result;
  }

  takeCompletedManualHistoryCompactionResult(): RuntimeManualHistoryCompactionResult | undefined {
    const result = this.completedManualHistoryCompactionResultStore;
    this.completedManualHistoryCompactionResultStore = undefined;
    return result;
  }

  pendingUserTurn(): string | undefined {
    return this.pendingUserTurnStore;
  }

  pendingAssistantText(): string {
    return this.pendingAssistantTextStore;
  }

  thinkingText(): string {
    return this.thinkingTextStore;
  }

  compactionText(): string {
    return this.compactionTextStore;
  }

  pendingStartedAt(): number | undefined {
    return this.pendingStartedAtStore;
  }

  pendingLastEventAt(): number | undefined {
    return this.pendingLastEventAtStore;
  }

  streamChunkCounter(): number {
    return this.streamChunkCounterStore;
  }

  backgroundToolStatus(): string | undefined {
    return this.pendingBackgroundToolStatusStore;
  }

  pendingImagePaths(): readonly string[] {
    return this.pendingImagePathsStore;
  }

  pendingMcpResources(): readonly PendingMcpResource[] {
    return this.pendingMcpResourcesStore;
  }

  pendingAuxState(): PendingAssistantAux | undefined {
    const kind = this.currentAuxKind();
    if (!kind) {
      return undefined;
    }

    const detailText = this.currentAuxText();
    return {
      kind,
      statusText: "",
      ...(detailText !== undefined ? { detailText } : {}),
    };
  }

  tickThinkingSpinner(): void {
    // Spinner chrome is owned by hosts.
  }

  hasPendingApproval(): boolean {
    return (
      this.pendingApproval !== undefined ||
      this.pendingManualApproval !== undefined ||
      this.findPendingSubagentWithApproval() !== undefined
    );
  }

  hasPendingQuestions(): boolean {
    return (
      this.pendingQuestions !== undefined || this.findPendingSubagentWithQuestions() !== undefined
    );
  }

  currentPendingApproval(requestId?: string): RuntimePendingApproval<ToolRequest> | undefined {
    if (
      this.pendingApproval &&
      (requestId === undefined || this.pendingApproval.requestId === requestId)
    ) {
      return {
        requestId: this.pendingApproval.requestId,
        prompt: this.pendingApproval.prompt,
        request: this.pendingApproval.request,
        ...(this.pendingApproval.rememberTarget !== undefined
          ? { rememberTarget: this.pendingApproval.rememberTarget }
          : {}),
        ...(this.pendingApproval.autoReviewBlockReason !== undefined
          ? { autoReviewBlockReason: this.pendingApproval.autoReviewBlockReason }
          : {}),
        toolCallId: this.pendingApproval.toolCallId,
        toolName: this.pendingApproval.toolName,
        ...(this.pendingApproval.source === "code-mode" ? { codeModeInner: true } : {}),
      };
    }

    if (
      this.pendingManualApproval &&
      (requestId === undefined || this.pendingManualApproval.requestId === requestId)
    ) {
      return {
        requestId: this.pendingManualApproval.requestId,
        prompt: this.pendingManualApproval.prompt,
        request: this.pendingManualApproval.request,
        ...(this.pendingManualApproval.rememberTarget !== undefined
          ? { rememberTarget: this.pendingManualApproval.rememberTarget }
          : {}),
        ...(this.pendingManualApproval.autoReviewBlockReason !== undefined
          ? { autoReviewBlockReason: this.pendingManualApproval.autoReviewBlockReason }
          : {}),
        toolName: this.pendingManualApproval.toolName,
      };
    }

    const pendingSubagent = this.findPendingSubagentWithApproval(requestId);
    if (pendingSubagent) {
      const approval = pendingSubagent.childRuntime.currentPendingApproval(requestId);
      if (approval) {
        return {
          ...approval,
          subagentSessionId: pendingSubagent.childRecord.summary.sessionId,
          subagentTitle: pendingSubagent.childRecord.summary.title,
        };
      }
    }

    return undefined;
  }

  currentPendingQuestions(requestId?: string): RuntimePendingQuestions<ToolRequest> | undefined {
    if (
      this.pendingQuestions &&
      (requestId === undefined || this.pendingQuestions.requestId === requestId)
    ) {
      return {
        requestId: this.pendingQuestions.requestId,
        request: this.pendingQuestions.request,
        toolCallId: this.pendingQuestions.toolCallId,
        toolName: this.pendingQuestions.toolName,
        questions: this.pendingQuestions.questions,
        codeModeInner: true,
      };
    }

    const pendingSubagent = this.findPendingSubagentWithQuestions(requestId);
    if (pendingSubagent) {
      return pendingSubagent.childRuntime.currentPendingQuestions(requestId);
    }

    return undefined;
  }

  private findPendingSubagentBySessionId(sessionId: string):
    | {
        childRuntime: AgentRuntime<Config, State, ToolRequest>;
        childRecord: RuntimeSubagentSessionArchiveEntry;
      }
    | undefined {
    for (const pending of this.managedSubagents.values()) {
      if (pending.childRecord.summary.sessionId === sessionId) {
        return pending;
      }
    }
    return undefined;
  }

  private findPendingSubagentWithApproval(requestId?: string):
    | {
        childRuntime: AgentRuntime<Config, State, ToolRequest>;
        childRecord: RuntimeSubagentSessionArchiveEntry;
      }
    | undefined {
    for (const pending of this.managedSubagents.values()) {
      if (pending.childRuntime.currentPendingApproval(requestId)) {
        return pending;
      }
    }
    return undefined;
  }

  private findPendingSubagentWithQuestions(requestId?: string):
    | {
        childRuntime: AgentRuntime<Config, State, ToolRequest>;
        childRecord: RuntimeSubagentSessionArchiveEntry;
      }
    | undefined {
    for (const pending of this.managedSubagents.values()) {
      if (pending.childRuntime.currentPendingQuestions(requestId)) {
        return pending;
      }
    }
    return undefined;
  }

  readOutstandingToolTurnFlags(): {
    hasPendingApproval: boolean;
    hasPendingContinuation: boolean;
    hasPendingQuestions: boolean;
    deferredBgCount: number;
  } {
    const hasFormalPendingApproval =
      this.pendingManualApproval !== undefined ||
      (this.pendingApproval !== undefined && this.pendingApproval.source !== "code-mode") ||
      this.earlyApprovalQueue.length > 0;
    return {
      hasPendingApproval: hasFormalPendingApproval,
      hasPendingContinuation: this.pendingToolCallContinuation !== undefined,
      hasPendingQuestions: false,
      deferredBgCount: this.deferredBackgroundToolExecutions.length,
    };
  }

  advanceTurnToolState(turn: RuntimeTurnContext<ToolRequest>, state: State): void {
    this.turnToolStateByTurn.set(turn, state);
    if (this.pendingApproval?.turn === turn) {
      this.pendingApproval = { ...this.pendingApproval, state };
    }
    if (this.pendingToolCallContinuation?.turn === turn) {
      this.pendingToolCallContinuation = { ...this.pendingToolCallContinuation, state };
    }
  }

  resolveTurnToolState(turn: RuntimeTurnContext<ToolRequest>, fallback: State): State {
    return this.turnToolStateByTurn.get(turn) ?? fallback;
  }

  isBusy(): boolean {
    return (
      this.inFlightSynchronousToolExecutionsStore > 0 ||
      this.pendingStreamingRound !== undefined ||
      this.pendingToolAgentRound !== undefined ||
      this.pendingToolCallContinuation !== undefined ||
      this.pendingBackgroundToolExecution !== undefined ||
      this.deferredBackgroundToolExecutions.length > 0 ||
      this.pendingHistoryCompaction !== undefined ||
      this.pendingQuestions !== undefined ||
      this.pendingApproval !== undefined ||
      this.pendingManualApproval !== undefined
    );
  }

  abort(): void {
    this.foregroundGeneration += 1;
    this.codeModeFinishTaskExecutions.clear();
    this.codeModeNestedAgentsByToolCallId.clear();
    this.deliveredCodeModeToolCallIds.clear();
    this.runtimeDeferredUserGuidances.splice(0);
    this.foregroundCodeModeAbortController.abort(new Error("Foreground turn stopped."));
    this.foregroundCodeModeAbortController = new AbortController();
    if (!this.isBusy()) {
      return;
    }

    this.options.toolExecutor.abortRunningShell?.();
    if (this.options.backgroundTasks) {
      for (const message of this.historyStore) {
        if (message.role !== "assistant") continue;
        for (const call of message.toolCalls ?? []) {
          if (
            !this.historyStore.some(
              (result) => result.role === "tool" && result.toolCallId === call.id,
            )
          ) {
            this.historyStore.push({
              role: "tool",
              toolCallId: call.id,
              content: createLlmMessageContentFromText(
                "[tool cancelled] The foreground response stopped; execution cancellation was requested.",
              ),
            });
          }
        }
      }
    }

    const hasPendingAssistantText = this.pendingAssistantTextStore.trim().length > 0;

    if (hasPendingAssistantText) {
      this.historyStore.push({
        role: "assistant",
        content: createLlmMessageContentFromText(this.pendingAssistantTextStore),
      });
      this.emitEvent({ kind: "assistant-response-completed" });
    } else {
      this.emitEvent({ kind: "remove-pending-assistant" });
    }

    this.pendingUserTurnStore = undefined;
    clearEarlyApprovalWaiters(this as unknown as TurnMachineRuntime<Config, State, ToolRequest>);
    if (this.pendingApproval?.source !== "code-mode") {
      this.pendingApproval = undefined;
      this.promoteNextCodeModeApproval();
    }
    this.pendingManualApproval = undefined;
    this.pendingBackgroundToolStatusStore = undefined;
    this.clearPendingStreamingState();
    this.clearPendingNonStreamingState();
  }

  hasPendingManualApproval(): boolean {
    return this.pendingManualApproval !== undefined;
  }

  replaceHistory(history: LlmMessage[], options: { retainBackgroundHistory?: boolean } = {}): void {
    if (options.retainBackgroundHistory === false) this.taskNotificationsStore = [];
    const repaired = repairMissingToolResultsInHistory(cloneHistory(history));
    this.historyStore =
      options.retainBackgroundHistory === false
        ? repaired
        : this.mergeRetainedTaskMessages(repaired);
    clearEarlyApprovalWaiters(this as unknown as TurnMachineRuntime<Config, State, ToolRequest>);
    this.clearPendingStreamingState();
    this.clearPendingNonStreamingState();
    this.pendingBackgroundToolStatusStore = undefined;
    this.pendingImagePathsStore = [];
    this.pendingMcpResourcesStore = [];
    this.pendingMcpAppContextsStore.clear();
    this.pendingUserTurnStore = undefined;
    this.codeModeFinishTaskExecutions.clear();
    this.codeModeNestedAgentsByToolCallId.clear();
    this.deliveredCodeModeToolCallIds.clear();
    this.runtimeDeferredUserGuidances.splice(0);
    if (options.retainBackgroundHistory === false) {
      this.settleAllCodeModeWaiters();
    }
    if (this.pendingApproval?.source !== "code-mode") {
      this.pendingApproval = undefined;
      this.promoteNextCodeModeApproval();
    }
    this.pendingManualApproval = undefined;
    this.childSessionsStore =
      options.retainBackgroundHistory === false ? [] : this.retainedTaskChildSessions();
    this.options.nestedAgentsTracker?.resetForCompaction();
    this.restoreLastUserInput();
  }

  replaceFromArchive(archive: ChatArchive): void {
    this.taskNotificationsStore = [
      ...new Map(
        [...(archive.backgroundTaskNotifications ?? []), ...this.taskNotificationsStore].map(
          (entry) => [entry.task.terminalEventId, structuredClone(entry)],
        ),
      ).values(),
    ];
    const retainedChildren = this.retainedTaskChildSessions();
    this.historyStore = this.mergeRetainedTaskMessages(
      repairMissingToolResultsInHistory(
        archive.llmHistory.map((message) => normalizeStoredLlmMessage(message)),
      ),
    );
    this.loopEnabledStore = archive.loopEnabled === true;
    this.options.toolExecutor.setLoopToolExposure?.(this.loopEnabledStore);
    this.requestTraceStore = [];
    clearEarlyApprovalWaiters(this as unknown as TurnMachineRuntime<Config, State, ToolRequest>);
    this.clearPendingStreamingState();
    this.clearPendingNonStreamingState();
    this.pendingBackgroundToolStatusStore = undefined;
    this.pendingImagePathsStore = [];
    this.pendingMcpResourcesStore = [];
    this.pendingMcpAppContextsStore.clear();
    this.pendingUserTurnStore = undefined;
    this.codeModeFinishTaskExecutions.clear();
    this.codeModeNestedAgentsByToolCallId.clear();
    this.deliveredCodeModeToolCallIds.clear();
    this.runtimeDeferredUserGuidances.splice(0);
    if (this.pendingApproval?.source !== "code-mode") {
      this.pendingApproval = undefined;
      this.promoteNextCodeModeApproval();
    }
    this.pendingManualApproval = undefined;
    this.childSessionsStore = (archive.subagentSessions ?? []).map((entry) => ({
      summary: { ...entry.summary },
      ...(entry.backgroundTaskNotifications
        ? { backgroundTaskNotifications: structuredClone(entry.backgroundTaskNotifications) }
        : {}),
      llmHistory: entry.llmHistory.map((message) => normalizeStoredLlmMessage(message)),
    }));
    for (const record of retainedChildren) {
      const index = this.childSessionsStore.findIndex(
        (entry) => entry.summary.sessionId === record.summary.sessionId,
      );
      if (index < 0) this.childSessionsStore.push(record);
      else this.childSessionsStore[index] = record;
    }
    this.options.nestedAgentsTracker?.restoreState(archive.nestedAgentsSeen ?? {});
    this.restoreLastUserInput();
  }

  private retainedTaskChildSessions(): RuntimeSubagentSessionArchiveEntry[] {
    return this.childSessionsStore.filter((entry) =>
      this.managedSubagents.has(entry.summary.sessionId),
    );
  }

  private mergeRetainedTaskMessages(history: LlmMessage[]): LlmMessage[] {
    const markers = this.backgroundTaskRecords()
      .filter((record) => record.terminalEventId)
      .map((record) => `\ntask_event_id: ${record.terminalEventId}\n`);
    for (const message of this.historyStore) {
      const content = llmMessageTextContent(message.content);
      if (message.role !== "user" || !markers.some((marker) => content.includes(marker))) continue;
      if (
        !history.some(
          (entry) => entry.role === "user" && llmMessageTextContent(entry.content) === content,
        )
      ) {
        history.push({ role: "user", content: cloneLlmMessageContent(message.content) });
      }
    }
    return history;
  }

  async syncSessionTranscriptFromHistory(
    history: readonly LlmMessage[] = this.historyStore,
  ): Promise<string | undefined> {
    const sync = this.options.syncSessionTranscript;
    if (!sync) {
      return undefined;
    }

    try {
      const sessionId = resolveHookSessionContext(this.options).sessionId;
      return await sync({
        messages: buildSessionTranscriptMessages(history),
        ...(sessionId !== undefined ? { sessionId } : {}),
      });
    } catch (error: unknown) {
      this.emitEvent({
        kind: "session-transcript-sync-failed",
        error: renderError(error),
      });
      return undefined;
    }
  }

  private async syncSubagentTranscriptBestEffort(
    subagentSessionId: string,
    history: readonly LlmMessage[],
  ): Promise<void> {
    const sync = this.options.syncSubagentTranscript;
    if (!sync) {
      return;
    }

    try {
      const sessionId = resolveHookSessionContext(this.options).sessionId;
      await sync({
        messages: buildSessionTranscriptMessages(history),
        subagentSessionId,
        ...(sessionId !== undefined ? { sessionId } : {}),
      });
    } catch (error: unknown) {
      this.emitEvent({
        kind: "session-transcript-sync-failed",
        error: renderError(error),
      });
    }
  }

  private resolveSubagentTranscriptPath(subagentSessionId: string): string | undefined {
    const resolve = this.options.resolveSubagentTranscriptPath;
    if (!resolve) {
      return undefined;
    }
    const sessionId = resolveHookSessionContext(this.options).sessionId;
    const resolved = resolve({
      subagentSessionId,
      ...(sessionId !== undefined ? { sessionId } : {}),
    })?.trim();
    return resolved || undefined;
  }

  toArchive(
    messages: Array<{ role: "user" | "assistant"; content: string }>,
    assistantAux: AssistantAuxArchiveEntry[],
  ): ChatArchive {
    return {
      messages,
      assistantAux,
      ...(this.taskNotificationsStore.length
        ? { backgroundTaskNotifications: this.backgroundTaskNotifications() }
        : {}),
      llmHistory: this.historyStore.map((message) => ({
        role: message.role,
        content: cloneLlmMessageContent(message.content),
        ...(message.toolCallId !== undefined ? { toolCallId: message.toolCallId } : {}),
        ...(message.toolCalls !== undefined
          ? {
              toolCalls: message.toolCalls.map((toolCall) => ({
                id: toolCall.id,
                name: toolCall.name,
                argumentsJson: toolCall.argumentsJson,
              })),
            }
          : {}),
        ...(message.providerState !== undefined
          ? { providerState: cloneLlmProviderState(message.providerState) }
          : {}),
      })),
      subagentSessions: this.childSessionsStore.map((entry) => ({
        summary: { ...entry.summary },
        ...(entry.backgroundTaskNotifications
          ? { backgroundTaskNotifications: structuredClone(entry.backgroundTaskNotifications) }
          : {}),
        llmHistory: entry.llmHistory.map((message) => ({
          role: message.role,
          content: cloneLlmMessageContent(message.content),
          ...(message.toolCallId !== undefined ? { toolCallId: message.toolCallId } : {}),
          ...(message.toolCalls !== undefined
            ? {
                toolCalls: message.toolCalls.map((toolCall) => ({
                  id: toolCall.id,
                  name: toolCall.name,
                  argumentsJson: toolCall.argumentsJson,
                })),
              }
            : {}),
          ...(message.providerState !== undefined
            ? { providerState: cloneLlmProviderState(message.providerState) }
            : {}),
        })),
      })),
      loopEnabled: this.loopEnabledStore,
      ...(() => {
        const seen = this.options.nestedAgentsTracker?.snapshotState();
        return seen && Object.keys(seen).length > 0 ? { nestedAgentsSeen: seen } : {};
      })(),
    };
  }

  addPendingImage(path: string): void {
    this.pendingImagePathsStore.push(path);
  }

  clearPendingImages(): number {
    const cleared = this.pendingImagePathsStore.length;
    this.pendingImagePathsStore = [];
    return cleared;
  }

  async attachMcpResource(server: string, uri: string): Promise<string> {
    const value = await this.options.toolExecutor.readMcpResource(server, uri);
    const resource = pendingMcpResourceFromReadResult(server, server, uri, value);
    this.pendingMcpResourcesStore.push(resource);
    return shortLabelForPendingMcpResource(resource);
  }

  clearPendingMcpResources(): number {
    const cleared = this.pendingMcpResourcesStore.length;
    this.pendingMcpResourcesStore = [];
    return cleared;
  }

  /**
   * Store or overwrite model context sent by an interactive MCP App (`ui/update-model-context`).
   * Applied once to the next user turn as a `<mcp_app_context>` block; repeated updates from the
   * same `appId` overwrite the prior pending value rather than stacking.
   */
  setMcpAppModelContext(entry: import("./tool-agent.js").ToolAgentMcpAppContext): void {
    const appId = entry.appId.trim();
    if (!appId) {
      return;
    }
    const hasText = Boolean(entry.text?.trim());
    const hasStructured =
      entry.structuredContent !== undefined && Object.keys(entry.structuredContent).length > 0;
    if (!hasText && !hasStructured) {
      this.pendingMcpAppContextsStore.delete(appId);
      return;
    }
    this.pendingMcpAppContextsStore.set(appId, {
      ...entry,
      appId,
    });
  }

  clearMcpAppModelContext(appId: string): void {
    this.pendingMcpAppContextsStore.delete(appId);
  }

  recordContextMessage(role: "system" | "user" | "assistant", content: string): void {
    if (hasUnansweredAssistantToolCalls(this.historyStore)) {
      this.pendingTaskHookContexts.push({
        role,
        content: createLlmMessageContentFromText(content),
      });
      return;
    }
    this.historyStore.push({
      role,
      content: createLlmMessageContentFromText(content),
    });
  }

  async applyMcpPrompt(
    server: string,
    prompt: string,
    argsJson?: string,
    userMessage?: string,
  ): Promise<{
    notice: string;
    result: RuntimeTurnResult<State, ToolRequest>;
  }> {
    const started = await this.prepareMcpPromptTurn(server, prompt, argsJson, userMessage);
    this.startToolAgentRoundAsync(
      started.state,
      started.userTurn,
      createTurnContext<ToolRequest>(),
    );
    const result = await this.waitForCompletedTurnResult();
    return {
      notice: started.notice,
      result,
    };
  }

  async startApplyMcpPrompt(
    server: string,
    prompt: string,
    argsJson?: string,
    userMessage?: string,
  ): Promise<string> {
    const started = await this.prepareMcpPromptTurn(server, prompt, argsJson, userMessage);
    await this.startStreamingRound(
      started.state,
      started.userTurn,
      createTurnContext<ToolRequest>(),
      true,
    );
    return started.notice;
  }

  async compactHistory(): Promise<RuntimeCompactionRecord> {
    await this.startManualHistoryCompaction();
    const result = await this.waitForCompletedManualHistoryCompactionResult();
    if (result.kind === "failed") {
      throw new Error(result.error);
    }

    return result.result;
  }

  async startManualHistoryCompaction(): Promise<void> {
    if (this.isBusy()) {
      throw new Error("A compaction task is already running in the background; please wait.");
    }

    this.completedManualHistoryCompactionResultStore = undefined;
    this.emitEvent({ kind: "begin-assistant-response" });
    this.startManualHistoryCompactionAsync();
  }

  private async compactHistoryImmediate(): Promise<RuntimeCompactionRecord> {
    return compactHistoryImmediateInternal(
      this as unknown as CompactionRuntime<Config, State, ToolRequest>,
    );
  }

  async submitUserTurn(
    userInput: string,
    explicitImages: string[] = [],
    explicitWorkspaceFiles: PendingWorkspaceFile[] = [],
  ): Promise<RuntimeTurnResult<State, ToolRequest>> {
    await this.startUserTurn(userInput, explicitImages, explicitWorkspaceFiles);
    return this.waitForCompletedTurnResult();
  }

  async startUserTurn(
    userInput: string,
    explicitImages: string[] = [],
    explicitWorkspaceFiles: PendingWorkspaceFile[] = [],
    activeSkillsForTurn: ToolAgentActiveSkill[] = [],
  ): Promise<void> {
    if (this.isBusy()) {
      throw new Error("A response or approval is already being processed; please wait.");
    }
    this.lastSubmittedUserInputStore = userInput;

    this.completedTurnResultStore = undefined;
    try {
      const state = await this.prepareSubmittedUserTurn(
        userInput,
        explicitImages,
        explicitWorkspaceFiles,
        activeSkillsForTurn,
      );
      this.startToolAgentRoundAsync(state, userInput, createTurnContext<ToolRequest>());
    } catch (error) {
      if (error instanceof SubmitPromptHookDeniedError) {
        this.completeSubmitPromptDenied(error);
        return;
      }
      throw error;
    }
  }

  async startUserTurnStreaming(
    userInput: string,
    explicitImages: string[] = [],
    explicitWorkspaceFiles: PendingWorkspaceFile[] = [],
    activeSkillsForTurn: ToolAgentActiveSkill[] = [],
  ): Promise<void> {
    if (this.isBusy()) {
      throw new Error("A response or approval is already being processed; please wait.");
    }
    this.lastSubmittedUserInputStore = userInput;

    this.completedTurnResultStore = undefined;
    try {
      const state = await this.prepareSubmittedUserTurn(
        userInput,
        explicitImages,
        explicitWorkspaceFiles,
        activeSkillsForTurn,
      );
      await this.startStreamingRound(state, userInput, createTurnContext<ToolRequest>(), true);
    } catch (error) {
      if (error instanceof SubmitPromptHookDeniedError) {
        this.completeSubmitPromptDenied(error);
        return;
      }
      throw error;
    }
  }

  async continueAssistantCompletionStreaming(): Promise<void> {
    if (this.isBusy()) {
      throw new Error("A response or approval is already being processed; please wait.");
    }

    // Abort can leave assistant tool calls unanswered (in-flight background executions are
    // discarded without a result). Repair before building the request, matching the other
    // entry points that read history (prepareSubmittedUserTurn / replaceHistory).
    this.historyStore = repairMissingToolResultsInHistory(this.historyStore);
    const history = cloneHistory(this.historyStore);
    const lastHistoryMessage = [...history].reverse().find((message) => {
      if (message.role === "tool") {
        return true;
      }
      if (message.role === "assistant" || message.role === "user") {
        return llmMessageTextContent(message.content).trim().length > 0;
      }
      return false;
    });
    if (
      !lastHistoryMessage ||
      (lastHistoryMessage.role !== "assistant" &&
        lastHistoryMessage.role !== "user" &&
        lastHistoryMessage.role !== "tool")
    ) {
      throw new Error("There is no reply available to continue.");
    }

    this.completedTurnResultStore = undefined;
    const pendingUserInput = [...history]
      .reverse()
      .find(
        (message) => message.role === "user" && llmMessageTextContent(message.content).trim(),
      )?.content;
    const pendingUserText = pendingUserInput ? llmMessageTextContent(pendingUserInput) : "";
    const state = this.options.createContinuationState
      ? this.options.createContinuationState(history)
      : this.options.createToolAgentState(history, "");
    await this.startStreamingRound(state, pendingUserText, createTurnContext<ToolRequest>(), true);
  }

  hasPendingBackgroundTaskNotifications(): boolean {
    const tasks = this.options.backgroundTasks;
    return Boolean(tasks && tasks.manager.pendingNotifications(tasks.scope).length > 0);
  }

  async resumeBackgroundTaskNotifications(): Promise<boolean> {
    if (
      this.isBusy() ||
      this.hasPendingApproval() ||
      this.hasPendingQuestions() ||
      hasUnansweredAssistantToolCalls(this.historyStore) ||
      !this.hasPendingBackgroundTaskNotifications()
    )
      return false;
    const input = this.lastSubmittedUserInputStore;
    this.pendingUserTurnStore = input;
    const state = buildToolContinuationStateFromHistory(this.options, this.historyStore, input);
    await this.startStreamingRound(state, input, createTurnContext<ToolRequest>(), true);
    return true;
  }

  async poll(options: { allowBackgroundWakeup?: boolean } = {}): Promise<void> {
    await this.pollPendingStreamingRound();
    await this.pollPendingToolCallContinuation();
    await this.pollPendingToolAgentRound();
    await this.pollPendingHistoryCompaction();
    await this.pollPendingBackgroundToolExecution();
    if (this.options.backgroundTasks) {
      await this.options.backgroundTasks.manager.checkpoint();
      if (
        options.allowBackgroundWakeup !== false &&
        !this.isBusy() &&
        !this.completedTurnResultStore &&
        !hasUnansweredAssistantToolCalls(this.historyStore) &&
        this.options.backgroundTasks.manager.pendingNotifications(
          this.options.backgroundTasks.scope,
        ).length > 0
      ) {
        await this.resumeBackgroundTaskNotifications();
      }
    }
  }

  handleStreamStallTimeout(nowMs = Date.now(), stallTimeoutMs = STREAM_STALL_TIMEOUT_MS): void {
    handleStreamStallTimeoutInternal(
      this as unknown as StreamingRuntime<Config, State, ToolRequest>,
      nowMs,
      stallTimeoutMs,
    );
  }

  async resumePendingApproval(
    decision: RuntimeApprovalDecision,
  ): Promise<RuntimeTurnResult<State, ToolRequest>> {
    return resumePendingApprovalInternal(
      this as unknown as TurnMachineRuntime<Config, State, ToolRequest>,
      decision,
    );
  }

  async continuePendingApproval(
    decision: RuntimeApprovalDecision,
    requestId?: string,
  ): Promise<void> {
    if (
      this.pendingManualApproval &&
      (requestId === undefined || this.pendingManualApproval.requestId === requestId)
    ) {
      const result = await this.continuePendingManualToolApproval(decision, requestId);
      if (result.kind === "completed") this.completedManualToolCommandResultStore = result;
      return;
    }
    const pending = this.pendingApproval;
    if (!pending || (requestId !== undefined && pending.requestId !== requestId)) {
      await this.continuePendingSubagentApproval(decision, requestId);
      return;
    }

    this.pendingApproval = undefined;
    this.emitEvent({
      kind: "approval-resolved",
      toolCallId: pending.toolCallId,
      toolName: pending.toolName,
      request: pending.request,
      decisionKind: decision.kind,
      ...(pending.source === "code-mode" ? { codeModeInner: true } : {}),
    });

    if (pending.source === "code-mode") {
      if (decision.kind === "allow" && decision.remember && pending.rememberTarget !== undefined) {
        await this.options.toolExecutor.rememberApproval(pending.rememberTarget, decision.remember);
      }
      pending.resolveCodeModeDecision?.(decision);
      pumpEarlyApprovalQueue(this as unknown as TurnMachineRuntime<Config, State, ToolRequest>);
      this.promoteNextCodeModeApproval();
      return;
    }

    this.completedTurnResultStore = undefined;

    if (pending.source === "early-stream") {
      pending.resolveEarlyDecision?.(decision);
    }
    // Whether this decision came from early-stream or a formal approval, once the slot is
    // released the queued early approval must be promoted: if the formal branch does not pump,
    // the queued waiter's promise would never be settled.
    pumpEarlyApprovalQueue(this as unknown as TurnMachineRuntime<Config, State, ToolRequest>);
    this.promoteNextCodeModeApproval();
    if (pending.source === "early-stream") {
      return;
    }

    if (decision.kind === "allow") {
      if (decision.remember && pending.rememberTarget !== undefined) {
        await this.options.toolExecutor.rememberApproval(pending.rememberTarget, decision.remember);
      }

      if (this.options.toolExecutor.shouldExecuteInBackground?.(pending.request) ?? false) {
        const executionState = this.resolveTurnToolState(pending.turn, pending.state);
        this.scheduleBackgroundToolExecutionAsync(
          pending.pendingUserInput,
          executionState,
          pending.request,
          pending.toolCallId,
          pending.toolName,
          pending.argumentsJson,
          pending.turn,
          pending.resumeAsStreaming,
          pending.streamingEmitBeginResponse,
          pending.earlyToolExecutions,
        );
        if (pending.remainingCalls.length > 0) {
          this.queuePendingToolCallContinuation(
            executionState,
            pending.pendingUserInput,
            pending.remainingCalls,
            pending.turn,
            pending.resumeAsStreaming,
            pending.streamingEmitBeginResponse,
            pending.earlyToolExecutions,
          );
        }
        return;
      }

      const execution = await this.performToolExecution(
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
      this.emitEvent({ kind: "tool-execution-finished", execution: finished });
      enqueueDeferredToolOutputGuidance(pending.turn, pending.toolName, execution.output);

      const resumedState = await this.appendToolResultMessageWithOutputTruncation(
        pending.state,
        pending.toolCallId,
        execution.output.summaryText,
        {
          toolName: pending.toolName,
          request: pending.request,
          failed: execution.failed,
          ...(execution.output.execution?.outputBudgetManaged === true
            ? { outputBudgetManaged: true }
            : {}),
        },
      );
      const finishTurnResult = this.consumeCodeModeFinishTaskResult(
        pending.toolCallId,
        {
          failed: execution.failed,
          ...(execution.output.hostUi ? { hostUi: execution.output.hostUi } : {}),
        },
        resumedState,
        pending.turn,
      );
      if (finishTurnResult) {
        this.completeTurn(finishTurnResult, { viaFinishTask: true });
        return;
      }

      if (pending.remainingCalls.length > 0) {
        this.queuePendingToolCallContinuation(
          resumedState,
          pending.pendingUserInput,
          pending.remainingCalls,
          pending.turn,
          pending.resumeAsStreaming,
          pending.streamingEmitBeginResponse,
          pending.earlyToolExecutions,
        );
        return;
      }

      if (pending.resumeAsStreaming) {
        await this.startStreamingRound(
          resumedState,
          pending.pendingUserInput,
          pending.turn,
          pending.streamingEmitBeginResponse,
        );
        return;
      }

      this.startToolAgentRoundAsync(resumedState, pending.pendingUserInput, pending.turn);
      return;
    }

    if (decision.kind === "guidance") {
      const guidanceText = formatApprovalRejectionText(decision);
      const guidanceMessage = decision.userMessage.trim();
      commitSyntheticToolExecutionFailure(
        this as unknown as TurnMachineRuntime<Config, State, ToolRequest>,
        pending.turn,
        pending.request,
        pending.toolCallId,
        pending.toolName,
        guidanceText,
      );
      const resumedState = await this.appendToolResultMessageWithOutputTruncation(
        pending.state,
        pending.toolCallId,
        guidanceText,
      );
      this.advanceTurnToolState(pending.turn, resumedState);

      if (!guidanceMessage) {
        if (pending.remainingCalls.length > 0) {
          this.queuePendingToolCallContinuation(
            resumedState,
            pending.pendingUserInput,
            pending.remainingCalls,
            pending.turn,
            pending.resumeAsStreaming,
            pending.streamingEmitBeginResponse,
            pending.earlyToolExecutions,
          );
          return;
        }

        await this.resumeToolTurnAfterResolvedDenial(
          pending.turn,
          pending.pendingUserInput,
          pending.resumeAsStreaming,
          pending.streamingEmitBeginResponse,
        );
        return;
      }

      enqueueDeferredUserGuidance(pending.turn, guidanceMessage);

      if (pending.remainingCalls.length > 0) {
        this.queuePendingToolCallContinuation(
          resumedState,
          pending.pendingUserInput,
          pending.remainingCalls,
          pending.turn,
          pending.resumeAsStreaming,
          pending.streamingEmitBeginResponse,
          pending.earlyToolExecutions,
        );
        return;
      }

      await this.resumeToolTurnAfterResolvedDenial(
        pending.turn,
        pending.pendingUserInput,
        pending.resumeAsStreaming,
        true,
      );
      return;
    }

    const deniedText = formatApprovalRejectionText(decision);
    commitSyntheticToolExecutionFailure(
      this as unknown as TurnMachineRuntime<Config, State, ToolRequest>,
      pending.turn,
      pending.request,
      pending.toolCallId,
      pending.toolName,
      deniedText,
    );
    const resumedState = await this.appendToolResultMessageWithOutputTruncation(
      pending.state,
      pending.toolCallId,
      deniedText,
    );
    this.advanceTurnToolState(pending.turn, resumedState);

    if (pending.remainingCalls.length > 0) {
      this.queuePendingToolCallContinuation(
        resumedState,
        pending.pendingUserInput,
        pending.remainingCalls,
        pending.turn,
        pending.resumeAsStreaming,
        pending.streamingEmitBeginResponse,
        pending.earlyToolExecutions,
      );
      return;
    }

    await this.resumeToolTurnAfterResolvedDenial(
      pending.turn,
      pending.pendingUserInput,
      pending.resumeAsStreaming,
      pending.streamingEmitBeginResponse,
    );
  }

  async continuePendingQuestions(result: AskQuestionsResult, requestId?: string): Promise<void> {
    if (
      !this.pendingQuestions ||
      (requestId !== undefined && this.pendingQuestions.requestId !== requestId)
    ) {
      const pendingSubagent = this.findPendingSubagentWithQuestions(requestId);
      if (!pendingSubagent) {
        throw new Error(
          requestId !== undefined
            ? "This question form is no longer pending. Refresh the pending request."
            : "There is no pending question form to answer.",
        );
      }

      this.completedTurnResultStore = undefined;
      await pendingSubagent.childRuntime.continuePendingQuestions(result, requestId);
      this.refreshChildSessionRecord(pendingSubagent.childRecord, pendingSubagent.childRuntime);
      return;
    }

    const pending = this.pendingQuestions;
    this.pendingQuestions = undefined;
    pending.resolveCodeModeQuestions(result);
    this.promoteNextCodeModeQuestions();
  }

  async executeManualToolCommand(
    message: string,
  ): Promise<RuntimeManualToolCommandResult<State, ToolRequest>> {
    const result = await this.startManualToolCommand(message);
    return this.waitForStartedManualToolCommandResult(result);
  }

  async startManualToolCommand(
    message: string,
  ): Promise<RuntimeManualToolCommandStartResult<State, ToolRequest>> {
    return startManualToolCommandInternal(
      this as unknown as ManualToolsRuntime<Config, State, ToolRequest>,
      message,
    );
  }

  async startManualToolRequestDirect(
    request: ToolRequest,
    toolName: string,
  ): Promise<RuntimeManualToolCommandStartResult<State, ToolRequest>> {
    return this.startManualToolRequest(request, toolName);
  }

  async resumePendingManualToolApproval(
    decision: RuntimeApprovalDecision,
  ): Promise<RuntimeManualToolCommandResult<State, ToolRequest>> {
    const result = await this.continuePendingManualToolApproval(decision);
    return this.waitForStartedManualToolCommandResult(result);
  }

  async continuePendingManualToolApproval(
    decision: RuntimeApprovalDecision,
    requestId?: string,
  ): Promise<RuntimeManualToolCommandStartResult<State, ToolRequest>> {
    return continuePendingManualToolApprovalInternal(
      this as unknown as ManualToolsRuntime<Config, State, ToolRequest>,
      decision,
      requestId,
    );
  }

  private async runTurnLoop(
    state: State,
    pendingUserInput: string,
    turn: RuntimeTurnContext<ToolRequest>,
  ): Promise<RuntimeTurnResult<State, ToolRequest>> {
    return runTurnLoopInternal(
      this as unknown as TurnMachineRuntime<Config, State, ToolRequest>,
      state,
      pendingUserInput,
      turn,
    );
  }

  private async processToolCalls(
    state: State,
    pendingUserInput: string,
    calls: ToolCallRequest[],
    turn: RuntimeTurnContext<ToolRequest>,
  ): Promise<RuntimeTurnResult<State, ToolRequest>> {
    return processToolCallsInternal(
      this as unknown as TurnMachineRuntime<Config, State, ToolRequest>,
      state,
      pendingUserInput,
      calls,
      turn,
    );
  }

  private async executeAuthorizedToolCall(
    pendingUserInput: string,
    state: State,
    request: ToolRequest,
    toolCallId: string,
    toolName: string,
    remainingCalls: ToolCallRequest[],
    turn: RuntimeTurnContext<ToolRequest>,
  ): Promise<RuntimeTurnResult<State, ToolRequest>> {
    return executeAuthorizedToolCallInternal(
      this as unknown as TurnMachineRuntime<Config, State, ToolRequest>,
      pendingUserInput,
      state,
      request,
      toolCallId,
      toolName,
      remainingCalls,
      turn,
    );
  }

  private appendTrace(trace: JsonValue[], turn: RuntimeTurnContext<ToolRequest>): void {
    this.requestTraceStore.push(...trace);
    turn.requestTrace.push(...trace);
  }

  private startToolAgentRoundAsync(
    state: State,
    pendingUserInput: string,
    turn: RuntimeTurnContext<ToolRequest>,
    emptyAssistantRetries = 0,
  ): void {
    startToolAgentRoundAsyncInternal(
      this as unknown as TurnMachineRuntime<Config, State, ToolRequest>,
      state,
      pendingUserInput,
      turn,
      emptyAssistantRetries,
    );
  }

  private async pollPendingToolAgentRound(): Promise<void> {
    return pollPendingToolAgentRoundInternal(
      this as unknown as TurnMachineRuntime<Config, State, ToolRequest>,
    );
  }

  private async handlePendingToolAgentRoundCompletion(
    pending: PendingToolAgentRound<State, ToolRequest>,
    completion: ToolAgentRoundCompletion<State>,
  ): Promise<void> {
    return handlePendingToolAgentRoundCompletionInternal(
      this as unknown as TurnMachineRuntime<Config, State, ToolRequest>,
      pending,
      completion,
    );
  }

  private async processToolCallsAsync(
    state: State,
    pendingUserInput: string,
    calls: ToolCallRequest[],
    turn: RuntimeTurnContext<ToolRequest>,
    resumeAsStreaming = false,
    streamingEmitBeginResponse = true,
    earlyToolExecutions?: Map<string, PendingEarlyToolExecution<ToolRequest>>,
  ): Promise<void> {
    return processToolCallsAsyncInternal(
      this as unknown as TurnMachineRuntime<Config, State, ToolRequest>,
      state,
      pendingUserInput,
      calls,
      turn,
      resumeAsStreaming,
      streamingEmitBeginResponse,
      earlyToolExecutions,
    );
  }

  private queuePendingToolCallContinuation(
    state: State,
    pendingUserInput: string,
    calls: ToolCallRequest[],
    turn: RuntimeTurnContext<ToolRequest>,
    resumeAsStreaming = false,
    streamingEmitBeginResponse = true,
    earlyToolExecutions?: Map<string, PendingEarlyToolExecution<ToolRequest>>,
  ): void {
    this.advanceTurnToolState(turn, state);
    this.pendingToolCallContinuation = {
      pendingUserInput,
      state,
      calls: [...calls],
      turn,
      resumeAsStreaming,
      streamingEmitBeginResponse,
      ...(earlyToolExecutions ? { earlyToolExecutions } : {}),
    };
  }

  private startBackgroundToolExecutionAsync(
    pendingUserInput: string,
    state: State,
    request: ToolRequest,
    toolCallId: string,
    toolName: string,
    argumentsJson: string,
    remainingCalls: ToolCallRequest[],
    turn: RuntimeTurnContext<ToolRequest>,
    resumeAsStreaming = false,
    streamingEmitBeginResponse = true,
    earlyToolExecutions?: Map<string, PendingEarlyToolExecution<ToolRequest>>,
    postHookToolInput?: import("./ports.js").JsonObject,
  ): void {
    startBackgroundToolExecutionAsyncInternal(
      this as unknown as BackgroundToolsRuntime<Config, State, ToolRequest>,
      pendingUserInput,
      state,
      request,
      toolCallId,
      toolName,
      argumentsJson,
      remainingCalls,
      turn,
      resumeAsStreaming,
      streamingEmitBeginResponse,
      earlyToolExecutions,
      postHookToolInput,
    );
  }

  private scheduleBackgroundToolExecutionAsync(
    pendingUserInput: string,
    state: State,
    request: ToolRequest,
    toolCallId: string,
    toolName: string,
    argumentsJson: string,
    turn: RuntimeTurnContext<ToolRequest>,
    resumeAsStreaming = false,
    streamingEmitBeginResponse = true,
    earlyToolExecutions?: Map<string, PendingEarlyToolExecution<ToolRequest>>,
    postHookToolInput?: import("./ports.js").JsonObject,
  ): void {
    scheduleBackgroundToolExecutionAsyncInternal(
      this as unknown as BackgroundToolsRuntime<Config, State, ToolRequest>,
      pendingUserInput,
      state,
      request,
      toolCallId,
      toolName,
      argumentsJson,
      turn,
      resumeAsStreaming,
      streamingEmitBeginResponse,
      earlyToolExecutions,
      postHookToolInput,
    );
  }

  private async pollPendingToolCallContinuation(): Promise<void> {
    const pending = this.pendingToolCallContinuation;
    if (!pending) {
      return;
    }

    this.pendingToolCallContinuation = undefined;
    await this.processToolCallsAsync(
      pending.state,
      pending.pendingUserInput,
      pending.calls,
      pending.turn,
      pending.resumeAsStreaming,
      pending.streamingEmitBeginResponse,
      pending.earlyToolExecutions,
    );
  }

  private startManualBackgroundToolExecution(
    request: ToolRequest,
    toolName: string,
  ): string | undefined {
    return startManualBackgroundToolExecutionInternal(
      this as unknown as BackgroundToolsRuntime<Config, State, ToolRequest>,
      request,
      toolName,
    );
  }

  private async pollPendingBackgroundToolExecution(): Promise<void> {
    // Preview execution may finish first; commit results only after the stream records its calls.
    if (this.pendingStreamingRound) return;
    return pollPendingBackgroundToolExecutionInternal(
      this as unknown as BackgroundToolsRuntime<Config, State, ToolRequest>,
    );
  }

  private startHistoryCompactionAsync(
    retryState: State,
    pendingUserInput: string,
    turn: RuntimeTurnContext<ToolRequest>,
    originalError: string,
    toolTruncationApplied: boolean,
    resumeAsStreaming = false,
    streamingEmitBeginResponse = true,
  ): void {
    startHistoryCompactionAsyncInternal(
      this as unknown as CompactionRuntime<Config, State, ToolRequest>,
      retryState,
      pendingUserInput,
      turn,
      originalError,
      toolTruncationApplied,
      resumeAsStreaming,
      streamingEmitBeginResponse,
    );
  }

  private startManualHistoryCompactionAsync(): void {
    startManualHistoryCompactionAsyncInternal(
      this as unknown as CompactionRuntime<Config, State, ToolRequest>,
    );
  }

  private async pollPendingHistoryCompaction(): Promise<void> {
    return pollPendingHistoryCompactionInternal(
      this as unknown as CompactionRuntime<Config, State, ToolRequest>,
    );
  }

  private completeTurn(
    result: RuntimeTurnResult<State, ToolRequest>,
    options: { viaFinishTask?: boolean } = {},
  ): void {
    this.completedTurnResultStore = result;
    this.emitSyncTurnResultEvents(result, options.viaFinishTask === true);
    if (this.runtimeDepthStore === 0) {
      void this.syncSessionTranscriptFromHistory();
    }
  }

  private storeCompletedTurnResult(result: RuntimeTurnResult<State, ToolRequest>): void {
    // Failed streams terminate foreground work too; detached tasks remain session-owned.
    if (result.kind === "failed") this.abort();
    this.completedTurnResultStore = result;
    // Streaming turns complete here (not via completeTurn); keep transcript in sync.
    if (this.runtimeDepthStore === 0) {
      void this.syncSessionTranscriptFromHistory();
    }
  }

  async waitForCompletedTurnResult(): Promise<RuntimeTurnResult<State, ToolRequest>> {
    return waitForCompletedTurnResultInternal(
      this as unknown as TurnMachineRuntime<Config, State, ToolRequest>,
    );
  }

  private async prepareSubmittedUserTurn(
    userInput: string,
    explicitImages: string[],
    explicitWorkspaceFiles: PendingWorkspaceFile[] = [],
    activeSkillsForTurn: ToolAgentActiveSkill[] = [],
  ): Promise<State> {
    this.codeModeFinishTaskExecutions.clear();
    this.codeModeNestedAgentsByToolCallId.clear();
    this.deliveredCodeModeToolCallIds.clear();
    return prepareSubmittedUserTurnInternal(
      this as unknown as ContextRuntime<Config, State, ToolRequest>,
      userInput,
      explicitImages,
      explicitWorkspaceFiles,
      activeSkillsForTurn,
    );
  }

  private completeSubmitPromptDenied(error: SubmitPromptHookDeniedError): void {
    if (error.followupMessage) {
      this.recordContextMessage("system", error.followupMessage);
    }
    this.historyStore.push({
      role: "assistant",
      content: createLlmMessageContentFromText(error.denialMessage),
    });
    const state = this.options.createToolAgentState(this.historyStore, "");
    this.completedTurnResultStore = {
      kind: "completed",
      assistantText: error.denialMessage,
      state,
      requestTrace: [],
      toolExecutions: [],
      compactions: [],
    };
  }

  private async prepareMcpPromptTurn(
    server: string,
    prompt: string,
    argsJson?: string,
    userMessage?: string,
  ): Promise<{
    notice: string;
    state: State;
    userTurn: string;
  }> {
    if (this.hasPendingApproval()) {
      throw new Error("Respond to the current pending tool call first.");
    }

    if (this.isBusy()) {
      throw new Error("The previous reply is still being processed; please wait.");
    }

    const value = await this.options.toolExecutor.getMcpPrompt(server, prompt, argsJson);
    const promptMessages = promptMessagesFromValue(value);
    if (promptMessages.length === 0) {
      throw new Error("The MCP prompt did not return usable messages");
    }

    this.historyStore.push(...promptMessages);

    const trimmedUserMessage = userMessage?.trim();
    let userTurn: string;
    let state: State;
    if (trimmedUserMessage) {
      userTurn = trimmedUserMessage;
      state = await this.prepareSubmittedUserTurn(userTurn, []);
    } else {
      const promptUserMessage = [...promptMessages]
        .reverse()
        .find(
          (message) => message.role === "user" && llmMessageTextContent(message.content).trim(),
        );
      userTurn = promptUserMessage
        ? llmMessageTextContent(promptUserMessage.content)
        : `Continue based on the applied MCP prompt ${prompt}.`;
      this.pendingUserTurnStore = userTurn;
      state = this.options.createToolAgentState(this.historyStore, userTurn);
    }

    this.completedTurnResultStore = undefined;
    return {
      notice: `Applied MCP prompt: ${server} / ${prompt} (${promptMessages.length} messages)`,
      state,
      userTurn,
    };
  }

  private async startStreamingRound(
    state: State,
    pendingUserInput: string,
    turn: RuntimeTurnContext<ToolRequest>,
    emitBeginResponse: boolean,
  ): Promise<void> {
    return startStreamingRoundInternal(
      this as unknown as StreamingRuntime<Config, State, ToolRequest>,
      state,
      pendingUserInput,
      turn,
      emitBeginResponse,
    );
  }

  private async consumeStreamEvents(
    pending: PendingStreamingRound<State, ToolRequest>,
    eventStream: AsyncIterable<LlmStreamEvent>,
  ): Promise<void> {
    return consumeStreamEventsInternal(
      this as unknown as StreamingRuntime<Config, State, ToolRequest>,
      pending,
      eventStream,
    );
  }

  private async pollPendingStreamingRound(): Promise<void> {
    return pollPendingStreamingRoundInternal(
      this as unknown as StreamingRuntime<Config, State, ToolRequest>,
    );
  }

  private async handlePendingStreamEvent(
    pending: PendingStreamingRound<State, ToolRequest>,
    event: LlmStreamEvent,
  ): Promise<boolean> {
    return handlePendingStreamEventInternal(
      this as unknown as StreamingRuntime<Config, State, ToolRequest>,
      pending,
      event,
    );
  }

  private async handlePendingStreamingCompletion(
    pending: PendingStreamingRound<State, ToolRequest>,
    completion: ToolAgentRoundCompletion<State>,
  ): Promise<void> {
    return handlePendingStreamingCompletionInternal(
      this as unknown as StreamingRuntime<Config, State, ToolRequest>,
      pending,
      completion,
    );
  }

  private emitSyncTurnResultEvents(
    result: RuntimeTurnResult<State, ToolRequest>,
    viaFinishTask = false,
  ): void {
    if (result.kind === "completed") {
      if (viaFinishTask) {
        return;
      }
      this.emitEvent({ kind: "begin-assistant-response" });
      this.emitEvent({ kind: "assistant-chunk", text: result.assistantText });
      this.emitEvent({ kind: "assistant-response-completed" });
      return;
    }

    if (result.kind === "requires-approval") {
      this.emitEvent({
        kind: "approval-requested",
        approval: result.approval,
      });
      return;
    }

    if (result.kind === "requires-questions") {
      this.emitEvent({
        kind: "questions-requested",
        questions: result.questions,
      });
      return;
    }

    this.emitEvent({ kind: "remove-pending-assistant" });
    this.emitEvent({ kind: "assistant-response-completed" });
  }

  private emitEvent(event: RuntimeEvent<ToolRequest>): void {
    this.eventQueueStore.push(event);
    this.options.onEvent?.(event);
  }

  private clearPendingNonStreamingState(): void {
    this.pendingToolAgentRound = undefined;
    this.pendingToolCallContinuation = undefined;
    this.pendingBackgroundToolExecution = undefined;
    this.deferredBackgroundToolExecutions = [];
    this.pendingHistoryCompaction?.abortController?.abort();
    this.pendingHistoryCompaction = undefined;
    this.pendingQuestions = undefined;
    this.completedTurnResultStore = undefined;
    this.completedManualToolCommandResultStore = undefined;
    this.completedManualHistoryCompactionResultStore = undefined;
  }

  private currentAuxKind(): AssistantAuxKind | undefined {
    return currentAuxKindInternal(this as unknown as StreamingRuntime<Config, State, ToolRequest>);
  }

  private currentAuxText(): string | undefined {
    return currentAuxTextInternal(this as unknown as StreamingRuntime<Config, State, ToolRequest>);
  }

  private clearStreamingUiState(): void {
    clearStreamingUiStateInternal(this as unknown as StreamingRuntime<Config, State, ToolRequest>);
  }

  private clearPendingStreamingState(): void {
    clearPendingStreamingStateInternal(
      this as unknown as StreamingRuntime<Config, State, ToolRequest>,
    );
  }

  private async startManualToolRequest(
    request: ToolRequest,
    toolName: string,
  ): Promise<RuntimeManualToolCommandStartResult<State, ToolRequest>> {
    return startManualToolRequestInternal(
      this as unknown as ManualToolsRuntime<Config, State, ToolRequest>,
      request,
      toolName,
    );
  }

  private async waitForStartedManualToolCommandResult(
    result: RuntimeManualToolCommandStartResult<State, ToolRequest>,
  ): Promise<RuntimeManualToolCommandResult<State, ToolRequest>> {
    return waitForStartedManualToolCommandResultInternal(
      this as unknown as ManualToolsRuntime<Config, State, ToolRequest>,
      result,
    );
  }

  private async waitForCompletedManualToolCommandResult(): Promise<
    RuntimeCompletedManualToolCommandResult<ToolRequest>
  > {
    return waitForCompletedManualToolCommandResultInternal(
      this as unknown as ManualToolsRuntime<Config, State, ToolRequest>,
    );
  }

  private async waitForCompletedManualHistoryCompactionResult(): Promise<RuntimeManualHistoryCompactionResult> {
    return waitForCompletedManualHistoryCompactionResultInternal(
      this as unknown as CompactionRuntime<Config, State, ToolRequest>,
    );
  }

  private async performToolExecution(
    request: ToolRequest,
    toolName: string,
    toolCallId?: string,
  ): Promise<{
    output: ToolExecutionOutput;
    failed: boolean;
    backgroundExecution: boolean;
  }> {
    this.inFlightSynchronousToolExecutionsStore += 1;
    try {
      if (!this.options.backgroundTasks && isExecuteToolRequest(request)) {
        const callId = toolCallId ?? `execute_${Date.now()}`;
        const foregroundContext: SessionTaskContext = {
          taskId: `fg_${callId}`,
          signal: this.foregroundCodeModeAbortController.signal,
          writeOutput: async () => {},
          update: async () => {},
        };
        const result = await this.executeManagedCodeMode(request, callId, foregroundContext);
        return {
          output: result.output,
          failed: result.failed === true,
          backgroundExecution: false,
        };
      }
      return await performToolExecutionInternal(
        this as unknown as ToolExecutionRuntime<Config, State, ToolRequest>,
        request,
        toolName,
        toolCallId,
      );
    } finally {
      this.inFlightSynchronousToolExecutionsStore -= 1;
    }
  }

  private async executeManagedCodeMode(
    request: ExecuteToolRequest,
    toolCallId: string,
    context?: SessionTaskContext,
  ): Promise<SessionTaskResult> {
    return runCodeModeExecuteTool(this.createCodeModeRuntimeHost(), request, toolCallId, context);
  }

  private createCodeModeRuntimeHost(): CodeModeRuntimeHost<ToolRequest> {
    const approvalLevel = this.options.getApprovalLevel?.();
    return {
      toolExecutor: this.baseToolExecutor,
      emitEvent: (event) => this.emitEvent(event),
      runtimeOptions: this.options as unknown as AgentRuntimeOptions<unknown, unknown, ToolRequest>,
      recordContextMessage: (role, content) => this.recordContextMessage(role, content),
      enqueueUserGuidance: (userMessage) => {
        const trimmed = userMessage.trim();
        if (!trimmed) {
          return;
        }
        this.runtimeDeferredUserGuidances.push({
          userMessage: trimmed,
          contentForLlm: formatUserMessageContentForLlm(trimmed),
        });
      },
      recordNestedAgentsNotifications: (outerToolCallId, notifications) =>
        this.recordNestedAgentsNotifications(outerToolCallId, notifications),
      ...(approvalLevel !== undefined ? { approvalLevel } : {}),
      ...(this.options.reviewToolApproval
        ? { reviewToolApproval: this.options.reviewToolApproval }
        : {}),
      ...(this.options.backgroundTasks
        ? {
            backgroundTasks: {
              manager: this.options.backgroundTasks.manager,
              scope: this.options.backgroundTasks.scope,
            },
          }
        : {}),
      requestInteractiveApproval: (input) =>
        new Promise<RuntimeApprovalDecision>((resolveDecision) => {
          if (input.signal?.aborted) {
            resolveDecision({ kind: "deny", resultText: "Tool call aborted." });
            return;
          }
          const requestId = crypto.randomUUID();
          const dummyTurn = createTurnContext<ToolRequest>();
          let settled = false;
          const finishDecision = (decision: RuntimeApprovalDecision): void => {
            if (settled) return;
            settled = true;
            input.signal?.removeEventListener("abort", onAbort);
            resolveDecision(decision);
          };
          const onAbort = (): void => {
            const queuedIdx = this.codeModeApprovalQueue.findIndex(
              (entry) => entry.requestId === requestId,
            );
            if (queuedIdx >= 0) {
              this.codeModeApprovalQueue.splice(queuedIdx, 1);
            }
            if (this.pendingApproval?.requestId === requestId) {
              this.pendingApproval = undefined;
              this.promoteNextCodeModeApproval();
            }
            finishDecision({ kind: "deny", resultText: "Tool call aborted." });
          };
          input.signal?.addEventListener("abort", onAbort, { once: true });
          this.enqueueCodeModeApproval({
            requestId,
            pendingUserInput: this.lastSubmittedUserInputStore,
            state: undefined as unknown as State,
            request: input.request,
            prompt: input.prompt,
            ...(input.rememberTarget !== undefined ? { rememberTarget: input.rememberTarget } : {}),
            ...(input.autoReviewBlockReason !== undefined
              ? { autoReviewBlockReason: input.autoReviewBlockReason }
              : {}),
            toolCallId: input.toolCallId,
            toolName: input.toolName,
            argumentsJson: input.argumentsJson,
            remainingCalls: [],
            turn: dummyTurn,
            resumeAsStreaming: false,
            streamingEmitBeginResponse: false,
            source: "code-mode",
            resolveCodeModeDecision: finishDecision,
          });
        }),
      requestInteractiveQuestions: (input) =>
        new Promise<AskQuestionsResult>((resolveQuestions) => {
          if (input.signal?.aborted) {
            resolveQuestions({ status: "skipped" });
            return;
          }
          const requestId = crypto.randomUUID();
          let settled = false;
          const finishQuestions = (result: AskQuestionsResult): void => {
            if (settled) return;
            settled = true;
            input.signal?.removeEventListener("abort", onAbort);
            resolveQuestions(result);
          };
          const onAbort = (): void => {
            const queuedIdx = this.codeModeQuestionsQueue.findIndex(
              (entry) => entry.requestId === requestId,
            );
            if (queuedIdx >= 0) {
              this.codeModeQuestionsQueue.splice(queuedIdx, 1);
            }
            if (this.pendingQuestions?.requestId === requestId) {
              this.pendingQuestions = undefined;
              this.promoteNextCodeModeQuestions();
            }
            finishQuestions({ status: "skipped" });
          };
          input.signal?.addEventListener("abort", onAbort, { once: true });
          this.enqueueCodeModeQuestions({
            requestId,
            request: input.request,
            questions: input.questions,
            toolCallId: input.toolCallId,
            toolName: input.toolName,
            resolveCodeModeQuestions: finishQuestions,
          });
        }),
      executeSubagent: (request, toolCallId, context) =>
        this.executeManagedSubagent(request, toolCallId, context),
      ...(this.options.generateImage
        ? {
            executeGenerateImage: (request: ImageGenerationRequest) =>
              this.options.generateImage!(request),
          }
        : {}),
      ...(this.options.generateVideo
        ? {
            executeGenerateVideo: (request: VideoGenerationRequest) =>
              this.options.generateVideo!(request),
          }
        : {}),
      markFinishTaskCalled: (outerToolCallId, execution) => {
        if (!this.shuttingDown) {
          this.codeModeFinishTaskExecutions.set(outerToolCallId, execution);
        }
      },
      extractSubagentRequest: (request) => extractSubagentRequest(request),
      extractGenerateImageRequest: (request) => extractGenerateImageRequest(request),
      extractGenerateVideoRequest: (request) => extractGenerateVideoRequest(request),
      extractFinishTaskSummary: (request) => extractFinishTaskSummary(request),
      formatAskQuestionsToolOutput: (result) => JSON.stringify(result),
    };
  }

  private takePendingImages(): string[] {
    const images = [...this.pendingImagePathsStore];
    this.pendingImagePathsStore = [];
    return images;
  }

  private takePendingMcpResources(): PendingMcpResource[] {
    const resources = [...this.pendingMcpResourcesStore];
    this.pendingMcpResourcesStore = [];
    return resources;
  }

  private takePendingMcpAppModelContexts(): import("./tool-agent.js").ToolAgentMcpAppContext[] {
    const contexts = [...this.pendingMcpAppContextsStore.values()];
    this.pendingMcpAppContextsStore.clear();
    return contexts;
  }

  private refreshChildSessionRecord(
    record: RuntimeSubagentSessionArchiveEntry,
    childRuntime: AgentRuntime<Config, State, ToolRequest>,
  ): void {
    record.backgroundTaskNotifications = childRuntime.backgroundTaskNotifications();
    record.llmHistory = childRuntime
      .history()
      .map((message) => serializeRuntimeLlmMessageForArchive(message));
    const pendingAssistant = childRuntime.pendingAssistantText().trim();
    if (pendingAssistant.length > 0) {
      record.llmHistory.push({
        role: "assistant",
        content: createLlmMessageContentFromText(pendingAssistant),
      });
    }
    record.summary.updatedAtUnixMs = Date.now();

    const latestMessage =
      pendingAssistant.length > 0
        ? truncateTextForSubagentSummary(pendingAssistant, 180)
        : childRuntime.thinkingText().trim().length > 0
          ? truncateTextForSubagentSummary(childRuntime.thinkingText().trim(), 180)
          : latestAssistantMessage(record.llmHistory);
    if (latestMessage !== undefined) {
      record.summary.latestMessage = latestMessage;
    } else {
      delete record.summary.latestMessage;
    }
  }

  private async continuePendingSubagentApproval(
    decision: RuntimeApprovalDecision,
    requestId?: string,
  ): Promise<void> {
    const pending = this.findPendingSubagentWithApproval(requestId);
    if (!pending) {
      throw new Error(
        requestId !== undefined
          ? "This approval is no longer pending. Refresh the pending request."
          : "There is no pending tool call to confirm.",
      );
    }

    this.completedTurnResultStore = undefined;
    await pending.childRuntime.continuePendingApproval(decision, requestId);
    this.refreshChildSessionRecord(pending.childRecord, pending.childRuntime);
    pending.childRecord.summary.status = pending.childRuntime.currentPendingApproval()
      ? "blocked"
      : "running";
    if (pending.childRuntime.currentPendingApproval()) {
      pending.childRecord.summary.latestMessage = `Awaiting foreground approval: ${pending.childRuntime.currentPendingApproval()?.toolName}`;
    }
  }

  private async executeManagedSubagent(
    request: SubagentRequest,
    parentToolCallId: string,
    context: SessionTaskContext,
  ): Promise<SessionTaskResult> {
    if (this.runtimeDepthStore >= 1 && !request.sessionId) {
      throw new Error("Nested subagents are not supported.");
    }
    if (this.options.subagentSessionDelegate) {
      return this.options.subagentSessionDelegate.execute({
        prompt: request.prompt,
        ...(request.model !== undefined ? { model: request.model } : {}),
        parentToolCallId,
        ...(request.sessionId ? { sessionId: request.sessionId } : {}),
        ...(request.worktree !== undefined ? { worktree: request.worktree } : {}),
        context,
      });
    }
    if (request.model !== undefined) {
      throw new Error("Subagent model selection requires a native session delegate.");
    }
    const tasks = this.options.backgroundTasks;
    if (!tasks) throw new Error("Background task support is not configured.");
    const sessionId = this.nextChildSessionId();
    const record: RuntimeSubagentSessionArchiveEntry = {
      summary: {
        sessionId,
        parentToolCallId,
        title: truncateTextForSubagentSummary(request.prompt.trim(), 72) || "SubAgent",
        status: request.worktree ? "bootstrapping" : "running",
        startedAtUnixMs: Date.now(),
        updatedAtUnixMs: Date.now(),
      },
      llmHistory: [],
    };
    this.childSessionsStore.push(record);
    let childRuntime: AgentRuntime<Config, State, ToolRequest> | undefined;
    let workspaceRoot: string | undefined;
    let childExecutor = this.baseToolExecutor;
    let rollbackBootstrap: (() => Promise<void>) | undefined;
    let markWorkspaceStarted: (() => void) | undefined;
    let disposeWorkspace: (() => Promise<void>) | undefined;
    let workspaceRuntimeOptions: AgentRuntimeOptions<Config, State, ToolRequest> | undefined;
    let output: { text: string; failed: boolean };
    let phase: "running" | "blocked" | "waiting-for-background" = "running";
    const updatePhase = async (next: typeof phase): Promise<void> => {
      if (phase === next) return;
      phase = next;
      record.summary.status = next === "blocked" ? "blocked" : "running";
      await context.update({}, next);
    };
    const cancel = (): void => childRuntime?.abort();
    context.signal.addEventListener("abort", cancel, { once: true });
    try {
      const bootstrap = this.options.bootstrapSubagentWorkspace;
      if (request.worktree && !bootstrap)
        throw new Error("Worktree subagents are not supported on this host.");
      if (bootstrap) {
        const boot = await bootstrap({
          subagentSessionId: sessionId,
          task: request.prompt,
          worktree: request.worktree === true,
          parentWorkspaceRoot: resolveHookSessionContext(this.options).workspaceRoot ?? "",
          signal: context.signal,
        });
        if ("error" in boot) throw new Error(boot.error);
        rollbackBootstrap = boot.rollback;
        markWorkspaceStarted = boot.markStarted;
        disposeWorkspace = boot.dispose;
        workspaceRuntimeOptions = boot.runtimeOptions;
        workspaceRoot = boot.workspaceRoot;
        childExecutor = boot.toolExecutor ?? this.baseToolExecutor;
        if (boot.worktreePath) record.summary.worktreePath = boot.worktreePath;
        if (boot.branchName) record.summary.worktreeBranch = boot.branchName;
      }
      context.signal.throwIfAborted();
      const denied = await this.subagentStartHook(sessionId, request, workspaceRoot);
      if (denied) throw new Error(denied);
      childRuntime = this.createChildRuntime(
        sessionId,
        record.summary.title,
        childExecutor,
        workspaceRoot,
        { context, record, onInputRequested: () => updatePhase("blocked") },
        workspaceRuntimeOptions,
      );
      this.managedSubagents.set(sessionId, { parentToolCallId, childRuntime, childRecord: record });
      markWorkspaceStarted?.();
      rollbackBootstrap = undefined;
      await childRuntime.startUserTurnStreaming(buildSubagentUserTurn(request));
      const scope = { runtimeId: sessionId, parentTaskId: context.taskId };
      let finalResult:
        | Extract<RuntimeTurnResult<State, ToolRequest>, { kind: "completed" | "failed" }>
        | undefined;
      for (;;) {
        context.signal.throwIfAborted();
        await childRuntime.poll();
        this.refreshChildSessionRecord(record, childRuntime);
        const result = childRuntime.takeCompletedTurnResult();
        if (result?.kind === "completed" || result?.kind === "failed") finalResult = result;
        const active = tasks.manager.hasActive(scope);
        const notices = tasks.manager.pendingNotifications(scope).length > 0;
        if (
          finalResult?.kind === "failed" ||
          (finalResult && !childRuntime.isBusy() && !active && !notices)
        )
          break;
        const nextPhase =
          childRuntime.hasPendingApproval() || childRuntime.hasPendingQuestions()
            ? "blocked"
            : finalResult && !childRuntime.isBusy() && active
              ? "waiting-for-background"
              : "running";
        await updatePhase(nextPhase);
        await waitForTaskDelay(0.025, context.signal);
      }
      if (!finalResult) throw new Error("The subagent ended without a result.");
      output = {
        text: resolveSubagentResultText(
          finalResult.kind === "completed"
            ? finalResult.assistantText
            : `[subagent failed] ${finalResult.error}`,
          record,
          finalResult.kind === "failed",
        ),
        failed: finalResult.kind === "failed",
      };
    } catch (error) {
      output = { text: `[subagent failed] ${renderError(error)}`, failed: true };
    } finally {
      context.signal.removeEventListener("abort", cancel);
      if (childRuntime) this.refreshChildSessionRecord(record, childRuntime);
      for (const cleanup of [disposeWorkspace, rollbackBootstrap]) {
        try {
          await cleanup?.();
        } catch (error) {
          output = {
            text: `${output!.text}\n[subagent cleanup failed] ${renderError(error)}`,
            failed: true,
          };
        }
      }
      this.managedSubagents.delete(sessionId);
    }
    record.summary.latestMessage = truncateTextForSubagentSummary(output.text, 180);
    if (output.failed) record.summary.error = output.text;
    else record.summary.finalOutput = output.text;
    record.summary.status = output.failed ? "failed" : "completed";
    record.summary.completedAtUnixMs = Date.now();
    record.summary.updatedAtUnixMs = record.summary.completedAtUnixMs;
    await context.writeOutput(`\n\nFinal response:\n${output.text}\n`);
    if (this.options.syncSubagentTranscript) {
      await this.options.syncSubagentTranscript({
        messages: buildSessionTranscriptMessages(record.llmHistory),
        subagentSessionId: sessionId,
        ...(resolveHookSessionContext(this.options).sessionId
          ? { sessionId: resolveHookSessionContext(this.options).sessionId! }
          : {}),
      });
    }
    await this.dispatchSubagentEndHook(request, record, output, workspaceRoot);
    const text = prependSubagentWorktreeMeta(
      buildParentSubagentToolResultText(
        output.text,
        output.failed,
        sessionId,
        this.resolveSubagentTranscriptPath(sessionId),
      ),
      record.summary.worktreePath,
      record.summary.worktreeBranch,
    );
    return { output: createToolExecutionTextOutput(text), failed: output.failed };
  }

  private createChildRuntime(
    subagentSessionId: string,
    subagentTitle: string,
    childToolExecutor?: AgentRuntimeOptions<Config, State, ToolRequest>["toolExecutor"],
    childWorkspaceRoot?: string,
    managed?: {
      context: SessionTaskContext;
      record: RuntimeSubagentSessionArchiveEntry;
      onInputRequested(): Promise<void>;
    },
    workspaceRuntimeOptions?: AgentRuntimeOptions<Config, State, ToolRequest>,
  ): AgentRuntime<Config, State, ToolRequest> {
    const baseExecutor = childToolExecutor ?? this.baseToolExecutor;
    const scopedOptions =
      workspaceRuntimeOptions ??
      (childWorkspaceRoot?.trim()
        ? scopeAgentRuntimeOptionsForSubagentWorkspace(this.options, childWorkspaceRoot)
        : this.options);
    // Parent owns transcript files; child must not overwrite the main session transcript.
    // onEvent is the parent session's host channel (e.g. the server broadcasts it as
    // `runtime.event`); child events must reach hosts only via drainActiveChildSessionEvents,
    // otherwise child thinking/text leaks into the main session's event stream.
    const {
      syncSessionTranscript: _omitSyncSessionTranscript,
      syncSubagentTranscript: _omitSyncSubagentTranscript,
      onEvent: _omitOnEvent,
      backgroundTasks: _omitBackgroundTasks,
      ...childRuntimeOptions
    } = scopedOptions;
    const backgroundTasks =
      managed && this.options.backgroundTasks
        ? {
            ...this.options.backgroundTasks,
            scope: { runtimeId: subagentSessionId, parentTaskId: managed.context.taskId },
            persistHistory: async () => {
              this.refreshChildSessionRecord(managed.record, childRuntime);
              await this.options.backgroundTasks!.persistHistory();
            },
          }
        : undefined;
    const childRuntime = new AgentRuntime<Config, State, ToolRequest>(
      {
        ...childRuntimeOptions,
        llmTransport: workspaceRuntimeOptions?.llmTransport ?? this.baseLlmTransport,
        toolExecutor: createSubagentToolExecutor(baseExecutor, subagentSessionId, subagentTitle),
        ...(backgroundTasks ? { backgroundTasks } : {}),
        ...(managed
          ? {
              onEvent: (event: RuntimeEvent<ToolRequest>) => {
                // A streaming tool poll can await input before returning to the child pump.
                if (event.kind === "approval-requested" || event.kind === "questions-requested") {
                  void managed.onInputRequested().catch((error: unknown) =>
                    this.emitEvent({
                      kind: "background-task-error",
                      taskId: managed.context.taskId,
                      error: renderError(error),
                    }),
                  );
                }
                const text =
                  event.kind === "assistant-chunk"
                    ? event.text
                    : event.kind === "begin-assistant-response"
                      ? "\n\n"
                      : event.kind === "replace-pending-assistant"
                        ? `\n\n${event.text}`
                        : undefined;
                if (text !== undefined) {
                  void managed.context.writeOutput(text).catch((error: unknown) =>
                    this.emitEvent({
                      kind: "background-task-error",
                      taskId: managed.context.taskId,
                      error: renderError(error),
                    }),
                  );
                }
              },
            }
          : {}),
      },
      [],
      this.runtimeDepthStore + 1,
    );
    return childRuntime;
  }

  private nextChildSessionId(): string {
    this.childSessionCounterStore += 1;
    return `subagent-${Date.now()}-${this.childSessionCounterStore}`;
  }

  private async subagentStartHook(
    subagentSessionId: string,
    request: SubagentRequest,
    hookWorkspaceRoot?: string,
  ): Promise<string | undefined> {
    const hookRunner = resolveHookRunner(this.options);
    if (!hookRunner) {
      return undefined;
    }

    const context = resolveHookSessionContext(this.options);
    const workspaceRoot = hookWorkspaceRoot?.trim() || context.workspaceRoot;
    const result = await hookRunner.runSubagentStart({
      sessionId: context.sessionId,
      conversationPath: context.conversationPath,
      workspaceRoot,
      model: context.model,
      subagentSessionId,
      subagentType: request.subagentType ?? "generalPurpose",
      task: request.prompt,
    });

    appendHookAdditionalContexts(
      (role, content) => this.recordContextMessage(role, content),
      result.additionalContexts,
    );

    if (!result.denied) {
      return undefined;
    }
    return result.userMessage ?? result.agentMessage ?? "Subagent start denied by hook.";
  }

  private async dispatchSubagentEndHook(
    request: SubagentRequest,
    record: RuntimeSubagentSessionArchiveEntry,
    output: { text: string; failed: boolean },
    hookWorkspaceRoot?: string,
  ): Promise<void> {
    const hookRunner = resolveHookRunner(this.options);
    if (!hookRunner) {
      return;
    }

    const context = resolveHookSessionContext(this.options);
    const workspaceRoot = hookWorkspaceRoot?.trim() || context.workspaceRoot;
    const result = await hookRunner.runSubagentEnd({
      sessionId: context.sessionId,
      conversationPath: context.conversationPath,
      workspaceRoot,
      model: context.model,
      subagentSessionId: record.summary.sessionId,
      subagentType: request.subagentType ?? "generalPurpose",
      status: output.failed ? "error" : "completed",
      task: request.prompt,
      summary: output.text,
      modifiedFiles: undefined,
    });

    appendHookAdditionalContexts(
      (role, content) => this.recordContextMessage(role, content),
      result.additionalContexts,
    );

    if (!output.failed && result.followupMessage?.trim()) {
      this.recordContextMessage(
        "user",
        formatUserMessageContentForLlm(result.followupMessage.trim()),
      );
    }
  }
}

function extractGenerateImageRequest<ToolRequest>(
  request: ToolRequest,
): ImageGenerationRequest | undefined {
  if (!isJsonObject(request) || readOptionalStringField(request, "name") !== "generate_image") {
    return undefined;
  }

  let value: Record<string, JsonValue>;
  if (readOptionalStringField(request, "prompt") !== undefined) {
    value = request;
  } else {
    const argumentsJson = readOptionalStringField(request, "argumentsJson");
    if (argumentsJson === undefined) {
      return undefined;
    }

    try {
      const parsed = JSON.parse(argumentsJson) as JsonValue;
      if (!isJsonObject(parsed)) {
        return undefined;
      }
      value = parsed;
    } catch {
      return undefined;
    }
  }

  const prompt = readOptionalStringField(value, "prompt");
  if (prompt === undefined) {
    return undefined;
  }

  return {
    prompt,
    size: readOptionalStringField(value, "size") ?? DEFAULT_IMAGE_GENERATION_SIZE,
    ...(typeof value.count === "number" && Number.isFinite(value.count)
      ? { count: Math.trunc(value.count) }
      : {}),
    ...(value.output_format === "webp" ||
    value.output_format === "png" ||
    value.output_format === "jpeg"
      ? { outputFormat: value.output_format }
      : {}),
    ...(value.reasoning_strength === "low" || value.reasoning_strength === "high"
      ? { reasoningStrength: value.reasoning_strength }
      : {}),
    ...(value.response_format === "b64_json" || value.response_format === "url"
      ? { responseFormat: value.response_format }
      : {}),
    ...(Array.isArray(value.reference_images)
      ? {
          referenceImages: value.reference_images.flatMap((path) =>
            typeof path === "string" && path.trim() ? [{ path: path.trim() }] : [],
          ),
        }
      : {}),
  };
}

function extractGenerateVideoRequest<ToolRequest>(
  request: ToolRequest,
): VideoGenerationRequest | undefined {
  if (!isJsonObject(request) || readOptionalStringField(request, "name") !== "generate_video") {
    return undefined;
  }

  let value: Record<string, JsonValue>;
  if (readOptionalStringField(request, "prompt") !== undefined) {
    value = request;
  } else {
    const argumentsJson = readOptionalStringField(request, "argumentsJson");
    if (argumentsJson === undefined) {
      return undefined;
    }

    try {
      const parsed = JSON.parse(argumentsJson) as JsonValue;
      if (!isJsonObject(parsed)) {
        return undefined;
      }
      value = parsed;
    } catch {
      return undefined;
    }
  }

  const prompt = readOptionalStringField(value, "prompt");
  if (prompt === undefined) {
    return undefined;
  }

  const durationField = value.duration;
  const duration =
    typeof durationField === "number" && Number.isFinite(durationField) ? durationField : undefined;

  const aspectRatio = readOptionalStringField(value, "aspect_ratio");
  const resolution = readOptionalStringField(value, "resolution");

  return {
    prompt,
    duration: duration ?? DEFAULT_VIDEO_GENERATION_DURATION,
    ...(aspectRatio ? { aspectRatio } : {}),
    ...(resolution ? { resolution } : {}),
  };
}

function extractFinishTaskSummary<ToolRequest>(request: ToolRequest): string | undefined {
  if (!isJsonObject(request) || readOptionalStringField(request, "name") !== "finish_task") {
    return undefined;
  }

  return readOptionalStringField(request, "summary") ?? "";
}

function extractSubagentRequest<ToolRequest>(request: ToolRequest): SubagentRequest | undefined {
  if (!isJsonObject(request) || readOptionalStringField(request, "name") !== "subagent") {
    return undefined;
  }

  let value: Record<string, JsonValue>;
  if (readOptionalStringField(request, "prompt") !== undefined) {
    value = request;
  } else {
    const argumentsJson = readOptionalStringField(request, "argumentsJson");
    if (argumentsJson === undefined) {
      return undefined;
    }

    try {
      const parsed = JSON.parse(argumentsJson) as JsonValue;
      if (!isJsonObject(parsed)) {
        return undefined;
      }
      value = parsed;
    } catch {
      return undefined;
    }
  }
  const prompt = readOptionalStringField(value, "prompt");
  if (prompt === undefined) {
    return undefined;
  }

  const subagentType = readOptionalStringField(value, "subagent_type", "subagentType");
  const model = readOptionalStringField(value, "model");
  const sessionId = readOptionalStringField(value, "session_id", "sessionId");
  const worktree = value.worktree === true ? true : undefined;

  return {
    prompt,
    ...(model !== undefined ? { model } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(subagentType !== undefined ? { subagentType } : {}),
    ...(worktree !== undefined ? { worktree } : {}),
  };
}

export function buildSubagentUserTurn(request: SubagentRequest): string {
  return request.prompt;
}

function resolveSubagentResultText(
  outputText: string,
  record: RuntimeSubagentSessionArchiveEntry,
  failed: boolean,
): string {
  const normalizedOutput = outputText.trim();
  if (normalizedOutput.length > 0) {
    return normalizedOutput;
  }

  if (failed) {
    return record.summary.error?.trim() || record.summary.latestMessage?.trim() || normalizedOutput;
  }

  return (
    record.summary.finalOutput?.trim() ||
    latestAssistantMessage(record.llmHistory)?.trim() ||
    record.summary.latestMessage?.trim() ||
    normalizedOutput
  );
}

function createSubagentToolExecutor<ToolRequest>(
  base: AgentRuntimeOptions<unknown, unknown, ToolRequest>["toolExecutor"],
  subagentSessionId: string,
  subagentTitle: string,
): AgentRuntimeOptions<unknown, unknown, ToolRequest>["toolExecutor"] {
  const filteredDescriptors = () =>
    base.codeModeToolDescriptors
      ? base
          .codeModeToolDescriptors()
          .filter((descriptor) => descriptor.canonicalName !== "subagent")
      : undefined;
  return {
    toolDefinitionsJson: () =>
      filterSubagentToolDefinitions(base.toolDefinitionsJson(), filteredDescriptors()),
    parseCommand: (message) => base.parseCommand(message),
    requestFromFunctionCall: (name, argumentsJson) =>
      base.requestFromFunctionCall(name, argumentsJson),
    authorize: (request) => base.authorize(request),
    rememberApproval: (target, scope) => base.rememberApproval(target, scope),
    execute: (request) => base.execute(request),
    startMcpBackgroundRefresh: () => base.startMcpBackgroundRefresh(),
    mcpStatusSnapshot: () => base.mcpStatusSnapshot(),
    addMcpServer: (name, config) => base.addMcpServer(name, config),
    listMcpServers: () => base.listMcpServers(),
    inspectMcpServer: (name) => base.inspectMcpServer(name),
    listMcpTools: (name) => base.listMcpTools(name),
    listMcpResources: (name) => base.listMcpResources(name),
    readMcpResource: (name, uri) => base.readMcpResource(name, uri),
    listCachedMcpPrompts: (name) => base.listCachedMcpPrompts(name),
    listMcpPrompts: (name) => base.listMcpPrompts(name),
    getMcpPrompt: (name, prompt, argsJson) => base.getMcpPrompt(name, prompt, argsJson),
    ...(base.codeModeToolDescriptors
      ? {
          codeModeToolDescriptors: () => filteredDescriptors() ?? [],
        }
      : {}),
    ...(base.requestFromCodeModeInnerCall
      ? {
          requestFromCodeModeInnerCall: (name: string, argumentsJson: string) =>
            base.requestFromCodeModeInnerCall!(name, argumentsJson),
        }
      : {}),
    ...(base.attachRequestMetadata
      ? {
          attachRequestMetadata: (request: ToolRequest, metadata: ToolRequestExecutionMetadata) =>
            base.attachRequestMetadata!(request, {
              ...metadata,
              subagentSessionId,
              subagentTitle,
            }),
        }
      : {}),
    ...(base.shouldExecuteInBackground
      ? {
          shouldExecuteInBackground: (request: ToolRequest) =>
            base.shouldExecuteInBackground!(request),
        }
      : {}),
    ...(base.backgroundStatusText
      ? {
          backgroundStatusText: (request: ToolRequest) => base.backgroundStatusText!(request),
        }
      : {}),
  };
}

function filterSubagentToolDefinitions(
  value: JsonValue,
  codeModeDescriptors?: readonly import("@spiritagent/code-mode").CodeModeToolDescriptor[],
): JsonValue {
  if (!Array.isArray(value)) {
    return value;
  }

  return value.map((entry) => {
    if (
      codeModeDescriptors &&
      isJsonObject(entry) &&
      isJsonObject(entry.function) &&
      entry.function.name === EXECUTE_TOOL_NAME
    ) {
      const params = isJsonObject(entry.function.parameters)
        ? entry.function.parameters
        : undefined;
      const props = params && isJsonObject(params.properties) ? params.properties : undefined;
      const backgroundTasksEnabled = props ? "background" in props : false;
      const nonLazyTools = codeModeDescriptors.filter((descriptor) => !descriptor.lazy);
      const hasLazyTools = codeModeDescriptors.some((descriptor) => descriptor.lazy);
      return buildExecuteHostToolDefinition({
        nonLazyTools,
        hasLazyTools,
        backgroundTasksEnabled,
      });
    }
    return entry;
  });
}

function latestAssistantMessage(history: LlmMessage[]): string | undefined {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const message = history[index];
    const text = message ? llmMessageTextContent(message.content).trim() : "";
    if (message?.role === "assistant" && text.length > 0) {
      return truncateTextForSubagentSummary(text, 180);
    }
  }

  return undefined;
}

function truncateTextForSubagentSummary(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) {
    return text;
  }
  return `${chars.slice(0, maxChars).join("")}...`;
}

function readOptionalStringField(
  value: Record<string, JsonValue>,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate;
    }
  }

  return undefined;
}

function isJsonObject(value: unknown): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function serializeRuntimeLlmMessageForArchive(message: LlmMessage): StoredLlmMessageArchiveEntry {
  return {
    role: message.role,
    content: cloneLlmMessageContent(message.content),
    ...(message.toolCallId !== undefined ? { toolCallId: message.toolCallId } : {}),
    ...(message.toolCalls !== undefined
      ? {
          toolCalls: message.toolCalls.map((toolCall) => ({
            id: toolCall.id,
            name: toolCall.name,
            argumentsJson: toolCall.argumentsJson,
          })),
        }
      : {}),
    ...(message.providerState !== undefined
      ? { providerState: cloneLlmProviderState(message.providerState) }
      : {}),
  };
}
