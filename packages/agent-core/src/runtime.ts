import { formatBackgroundTaskNotification } from "./background-tasks.js";
import { isExecuteToolRequest, type ExecuteToolRequest } from "./code-mode.js";
import {
  createCodeModeRuntimeHost as createCodeModeRuntimeHostInternal,
  runCodeModeExecuteTool,
  type CodeModeHostAdapterRuntime,
  type CodeModeRuntimeHost,
} from "./runtime/code-mode-execution.js";
import { createSessionTaskExecutor, type ManagedCall } from "./runtime/session-task-executor.js";
import type { SessionTaskContext, SessionTaskResult } from "./runtime/session-tasks.js";
import { formatUserMessageContentForLlm } from "./runtime/user-turn-timestamp.js";
import type { NestedAgentsNotification } from "./nested-agents.js";
import type {
  AskQuestionsResult,
  SubagentRequest,
  AssistantAuxArchiveEntry,
  ChatArchive,
  JsonValue,
  LlmMessage,
  ToolDefinition,
  ToolExecutionHostUi,
  ToolExecutionOutput,
} from "./ports.js";
import {
  cloneLlmProviderState,
  cloneLlmMessageContent,
  createLlmMessageContentFromText,
  llmMessageTextContent,
  normalizeStoredLlmMessage,
} from "./ports.js";
import { STREAM_STALL_TIMEOUT_MS } from "./runtime/constants.js";
import {
  buildToolContinuationStateFromHistory,
  cloneHistory,
  createTurnContext,
  hasUnansweredAssistantToolCalls,
  pendingMcpResourceFromReadResult,
  promptMessagesFromValue,
  renderError,
  repairMissingToolResultsInHistory,
  shortLabelForPendingMcpResource,
} from "./runtime/helpers.js";
import type { ToolAgentActiveSkill } from "./tool-agent.js";
import { prepareSubmittedUserTurn as prepareSubmittedUserTurnInternal } from "./runtime/context.js";
import { resolveHookSessionContext, SubmitPromptHookDeniedError } from "./hooks/index.js";
import {
  continuePendingManualToolApproval as continuePendingManualToolApprovalInternal,
  startManualToolCommand as startManualToolCommandInternal,
  startManualToolRequest as startManualToolRequestInternal,
  waitForStartedManualToolCommandResult as waitForStartedManualToolCommandResultInternal,
} from "./runtime/manual-tools.js";
import {
  pollPendingToolAgentRound as pollPendingToolAgentRoundInternal,
  processToolCallsAsync as processToolCallsAsyncInternal,
  resumePendingApproval as resumePendingApprovalInternal,
  startEarlyToolExecution as startEarlyToolExecutionInternal,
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
  currentAuxKind as currentAuxKindInternal,
  currentAuxText as currentAuxTextInternal,
  handleStreamStallTimeout as handleStreamStallTimeoutInternal,
  pollPendingStreamingRound as pollPendingStreamingRoundInternal,
  startStreamingRound as startStreamingRoundInternal,
} from "./runtime/streaming.js";
import { performToolExecution as performToolExecutionInternal } from "./runtime/tool-execution.js";
import {
  continueAllowedFormalApproval as continueAllowedFormalApprovalInternal,
  continueRejectedFormalApproval as continueRejectedFormalApprovalInternal,
  type ApprovalContinuationRuntime,
} from "./runtime/approval-continuation.js";
import {
  continuePendingSubagentApproval as continuePendingSubagentApprovalInternal,
  executeManagedSubagent as executeManagedSubagentInternal,
  findPendingSubagentBySessionId as findPendingSubagentBySessionIdInternal,
  findPendingSubagentWithApproval as findPendingSubagentWithApprovalInternal,
  findPendingSubagentWithQuestions as findPendingSubagentWithQuestionsInternal,
  refreshChildSessionRecord as refreshChildSessionRecordInternal,
  serializeRuntimeLlmMessageForArchive,
  type ManagedSubagentEntry,
  type SubagentRunnerRuntime,
} from "./runtime/subagent-runner.js";
import { ApprovalQueueController } from "./runtime/state/approval-queue.js";
import { BackgroundToolSlot } from "./runtime/state/background-tool-slot.js";
import { CodeModeRuntimeState } from "./runtime/state/code-mode-state.js";
import { StreamingRoundState } from "./runtime/state/streaming-round.js";
import {
  prepareAndSyncRuntimeToolResultToHistory,
  type RuntimeToolResultDiscoveryContext,
} from "./runtime/tool-output-append.js";
import type {
  AgentRuntimeOptions,
  AssistantAuxKind,
  CodeModePendingApprovalState,
  DeferredUserGuidance,
  FormalPendingApprovalState,
  PendingAssistantAux,
  PendingHistoryCompaction,
  PendingMcpResource,
  PendingWorkspaceFile,
  PendingToolCallContinuation,
  PendingToolAgentRound,
  ProcessToolCallsAsyncOptions,
  QueuePendingToolCallContinuationOptions,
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
  RuntimeTurnContext,
  RuntimeTurnResult,
  ScheduleBackgroundToolExecutionOptions,
  StartBackgroundToolExecutionOptions,
  StartHistoryCompactionOptions,
} from "./runtime/types.js";
import type { ContextRuntime } from "./runtime/context.js";
import type { ManualToolsRuntime } from "./runtime/manual-tools.js";
import type { TurnMachineRuntime } from "./runtime/turn-machine.js";
import type { BackgroundToolsRuntime } from "./runtime/background-tools.js";
import type { CompactionRuntime } from "./runtime/compaction.js";
import type { StreamingRuntime } from "./runtime/streaming.js";
import type { ToolExecutionRuntime } from "./runtime/tool-execution.js";

export { pendingWorkspaceFilesFromInput } from "./runtime/helpers.js";
export { buildSubagentUserTurn } from "./runtime/subagent-runner.js";
export { buildParentSubagentToolResultText } from "./runtime/subagent-parent-tool-result.js";
export { prependSubagentWorktreeMeta } from "./runtime/subagent-worktree-meta.js";
export type {
  AgentRuntimeOptions,
  PendingAssistantAux,
  PendingMcpResource,
  PendingWorkspaceFile,
  RuntimeApprovalDecision,
  RuntimeEvent,
  RuntimePendingApproval,
  RuntimeSubagentSessionArchiveEntry,
  RuntimeSubagentSessionSummary,
  RuntimePendingQuestions,
  RuntimeToolExecution,
  RuntimeTurnResult,
  SubagentSessionDelegate,
  SubagentSessionExecutionRequest,
  SubagentWorkspaceBootstrap,
} from "./runtime/types.js";

export class AgentRuntime<Config, State, ToolRequest> {
  private options: AgentRuntimeOptions<Config, State, ToolRequest>;
  private historyStore: LlmMessage[];
  private requestTraceStore: JsonValue[];
  private eventQueueStore: RuntimeEvent<ToolRequest>[];
  private pendingImagePathsStore: string[];
  private pendingMcpResourcesStore: PendingMcpResource[];
  private pendingMcpAppContextsStore: Map<string, import("./tool-agent.js").ToolAgentMcpAppContext>;
  private pendingUserTurnStore: string | undefined;
  private readonly approvals = new ApprovalQueueController<State, ToolRequest>();
  private readonly streaming = new StreamingRoundState<State, ToolRequest>();
  private readonly backgroundTools = new BackgroundToolSlot<State, ToolRequest>();
  private readonly codeMode = new CodeModeRuntimeState<ToolRequest>();
  private pendingToolAgentRound: PendingToolAgentRound<State, ToolRequest> | undefined;
  private pendingToolCallContinuation: PendingToolCallContinuation<State, ToolRequest> | undefined;
  private readonly turnToolStateByTurn = new WeakMap<RuntimeTurnContext<ToolRequest>, State>();
  private pendingHistoryCompaction: PendingHistoryCompaction<State, ToolRequest> | undefined;
  private childSessionsStore: RuntimeSubagentSessionArchiveEntry[];
  /** pendingToolCallContinuation is already cleared during a synchronous await of performToolExecution, so these are counted separately */
  private inFlightSynchronousToolExecutionsStore = 0;
  private completedTurnResultStore: RuntimeTurnResult<State, ToolRequest> | undefined;
  private completedManualHistoryCompactionResultStore:
    | RuntimeManualHistoryCompactionResult
    | undefined;
  private loopEnabledStore: boolean;
  private readonly runtimeDepthStore: number;
  private childSessionCounterStore: number;
  private baseToolExecutor: AgentRuntimeOptions<Config, State, ToolRequest>["toolExecutor"];
  private baseLlmTransport: AgentRuntimeOptions<Config, State, ToolRequest>["llmTransport"];
  private readonly managedSubagents = new Map<string, ManagedSubagentEntry<State, ToolRequest>>();
  private lastSubmittedUserInputStore = "";
  private readonly pendingTaskHookContexts: LlmMessage[] = [];
  private taskNotificationsStore: import("./background-tasks.js").BackgroundTaskNotification[] = [];
  // Notification writes must settle before the host releases its session lease.
  private readonly taskNotificationPreparations = new Set<Promise<State>>();
  private foregroundGeneration = 0;
  private foregroundAbortController = new AbortController();
  private readonly managedSessionTaskCalls = new WeakMap<object, ManagedCall>();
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
    this.childSessionsStore = [];
    this.loopEnabledStore = false;
    this.runtimeDepthStore = runtimeDepth;
    this.childSessionCounterStore = 0;
    this.restoreLastUserInput();
  }

  /** Rebind foreground host options while active background tasks retain their original environment. */
  replaceHostOptions(
    options: AgentRuntimeOptions<Config, State, ToolRequest>,
    replaceOptions?: { allowWhileBusy?: boolean },
  ): void {
    if (
      replaceOptions?.allowWhileBusy !== true &&
      (this.isBusy() || this.hasPendingApproval() || this.hasPendingQuestions())
    ) {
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
    this.options.toolExecutor.setLoopToolExposure?.(this.loopEnabledStore);
    if (previousNestedAgentsState && this.options.nestedAgentsTracker) {
      this.options.nestedAgentsTracker.restoreState(previousNestedAgentsState);
    }
  }

  private configureOptions(
    options: AgentRuntimeOptions<Config, State, ToolRequest>,
  ): AgentRuntimeOptions<Config, State, ToolRequest> {
    if (!options.backgroundTasks) {
      return options;
    }
    let configured!: AgentRuntimeOptions<Config, State, ToolRequest>;
    configured = {
      ...options,
      toolExecutor: createSessionTaskExecutor(options.toolExecutor, {
        ...options.backgroundTasks,
        calls: this.managedSessionTaskCalls,
        foregroundAbort: {
          signal: () => this.foregroundAbortController.signal,
          abort: (reason) => {
            this.foregroundAbortController.abort(reason);
            this.foregroundAbortController = new AbortController();
          },
        },
        executeCodeMode: (request, toolCallId, context) =>
          this.executeManagedCodeMode(request, toolCallId, context, {
            options: configured,
            baseToolExecutor: options.toolExecutor,
            baseLlmTransport: options.llmTransport,
          }),
      }),
      llmTransport: new Proxy(options.llmTransport, {
        get: (target, key) => {
          if (key === "startToolAgentRound") {
            return async (config: Config, state: State, tools: readonly ToolDefinition[]) =>
              target.startToolAgentRound(
                config,
                await this.prepareTaskNotificationState(state),
                tools,
              );
          }
          if (key === "startToolAgentRoundStreaming" && target.startToolAgentRoundStreaming) {
            return async (config: Config, state: State, tools: readonly ToolDefinition[]) =>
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
    };
    return configured;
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
      this.approvals.pendingApproval ||
      this.approvals.pendingQuestions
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

  private promoteNextCodeModeApproval(): void {
    this.approvals.promoteNextCodeModeApproval((event) => this.emitEvent(event));
  }

  private promoteNextCodeModeQuestions(): void {
    this.approvals.promoteNextCodeModeQuestions((event) => this.emitEvent(event));
  }

  private settleAllCodeModeWaiters(): void {
    this.approvals.clearCodeModeApprovals("Tool call aborted.");
    this.approvals.clearCodeModeQuestions();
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
    this.codeMode.recordNestedAgents(outerToolCallId, notifications, (reminder) => {
      this.recordContextMessage("system", reminder);
    });
  }

  private takeCodeModeNestedAgentsNotifications(
    toolCallId: string,
  ): readonly NestedAgentsNotification[] {
    return this.codeMode.takeNestedAgents(toolCallId);
  }

  private drainRuntimeDeferredGuidances(): DeferredUserGuidance[] {
    return this.codeMode.drainDeferredGuidances();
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
    const finishExecution = this.codeMode.takeFinishTask(outerToolCallId);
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
      this.backgroundTools.isActive() ||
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
    return this.backgroundTools.takeCompletedManualResult();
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
    return this.streaming.pendingAssistantText;
  }

  thinkingText(): string {
    return this.streaming.thinkingText;
  }

  compactionText(): string {
    return this.streaming.compactionText;
  }

  backgroundToolStatus(): string | undefined {
    return this.backgroundTools.statusText;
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
      this.approvals.pendingApproval !== undefined ||
      this.approvals.pendingManualApproval !== undefined ||
      this.findPendingSubagentWithApproval() !== undefined
    );
  }

  hasPendingQuestions(): boolean {
    return (
      this.approvals.pendingQuestions !== undefined ||
      this.findPendingSubagentWithQuestions() !== undefined
    );
  }

  currentPendingApproval(requestId?: string): RuntimePendingApproval<ToolRequest> | undefined {
    const pendingApproval = this.approvals.pendingApproval;
    if (pendingApproval && (requestId === undefined || pendingApproval.requestId === requestId)) {
      return {
        requestId: pendingApproval.requestId,
        prompt: pendingApproval.prompt,
        request: pendingApproval.request,
        ...(pendingApproval.rememberTarget !== undefined
          ? { rememberTarget: pendingApproval.rememberTarget }
          : {}),
        toolCallId: pendingApproval.toolCallId,
        toolName: pendingApproval.toolName,
        ...(pendingApproval.source === "code-mode" ? { codeModeInner: true } : {}),
      };
    }

    const pendingManual = this.approvals.pendingManualApproval;
    if (pendingManual && (requestId === undefined || pendingManual.requestId === requestId)) {
      return {
        requestId: pendingManual.requestId,
        prompt: pendingManual.prompt,
        request: pendingManual.request,
        ...(pendingManual.rememberTarget !== undefined
          ? { rememberTarget: pendingManual.rememberTarget }
          : {}),
        toolName: pendingManual.toolName,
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
    const pendingQuestions = this.approvals.pendingQuestions;
    if (pendingQuestions && (requestId === undefined || pendingQuestions.requestId === requestId)) {
      return {
        requestId: pendingQuestions.requestId,
        request: pendingQuestions.request,
        toolCallId: pendingQuestions.toolCallId,
        toolName: pendingQuestions.toolName,
        questions: pendingQuestions.questions,
        codeModeInner: true,
      };
    }

    const pendingSubagent = this.findPendingSubagentWithQuestions(requestId);
    if (pendingSubagent) {
      return pendingSubagent.childRuntime.currentPendingQuestions(requestId);
    }

    return undefined;
  }

  private findPendingSubagentBySessionId(
    sessionId: string,
  ): ManagedSubagentEntry<State, ToolRequest> | undefined {
    return findPendingSubagentBySessionIdInternal(this.managedSubagents, sessionId);
  }

  private findPendingSubagentWithApproval(
    requestId?: string,
  ): ManagedSubagentEntry<State, ToolRequest> | undefined {
    return findPendingSubagentWithApprovalInternal(this.managedSubagents, requestId);
  }

  private findPendingSubagentWithQuestions(
    requestId?: string,
  ): ManagedSubagentEntry<State, ToolRequest> | undefined {
    return findPendingSubagentWithQuestionsInternal(this.managedSubagents, requestId);
  }

  readOutstandingToolTurnFlags(): {
    hasPendingApproval: boolean;
    hasPendingContinuation: boolean;
    hasPendingQuestions: boolean;
    deferredBgCount: number;
  } {
    const hasFormalPendingApproval =
      this.approvals.pendingManualApproval !== undefined ||
      (this.approvals.pendingApproval !== undefined &&
        this.approvals.pendingApproval.source !== "code-mode") ||
      this.approvals.earlyApprovalQueue.length > 0;
    return {
      hasPendingApproval: hasFormalPendingApproval,
      hasPendingContinuation: this.pendingToolCallContinuation !== undefined,
      hasPendingQuestions: false,
      deferredBgCount: this.backgroundTools.deferredExecutions.length,
    };
  }

  advanceTurnToolState(turn: RuntimeTurnContext<ToolRequest>, state: State): void {
    this.turnToolStateByTurn.set(turn, state);
    if (
      this.approvals.pendingApproval &&
      this.approvals.pendingApproval.source !== "code-mode" &&
      this.approvals.pendingApproval.turn === turn
    ) {
      this.approvals.pendingApproval = { ...this.approvals.pendingApproval, state };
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
      this.streaming.pendingRound !== undefined ||
      this.pendingToolAgentRound !== undefined ||
      this.pendingToolCallContinuation !== undefined ||
      this.backgroundTools.isActive() ||
      this.backgroundTools.deferredExecutions.length > 0 ||
      this.pendingHistoryCompaction !== undefined ||
      this.approvals.pendingQuestions !== undefined ||
      this.approvals.pendingApproval !== undefined ||
      this.approvals.pendingManualApproval !== undefined
    );
  }

  abort(): void {
    this.foregroundGeneration += 1;
    this.codeMode.clearAll();
    this.codeMode.abortForeground(new Error("Foreground turn stopped."));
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

    const hasPendingAssistantText = this.streaming.pendingAssistantText.trim().length > 0;
    const completedProviderTools = this.streaming.pendingRound
      ? [...this.streaming.pendingRound.completedProviderTools.values()]
      : [];

    if (hasPendingAssistantText) {
      this.historyStore.push({
        role: "assistant",
        content: [
          ...completedProviderTools,
          ...createLlmMessageContentFromText(this.streaming.pendingAssistantText),
        ],
      });
      this.emitEvent({ kind: "assistant-response-completed" });
    } else {
      this.emitEvent({ kind: "remove-pending-assistant" });
    }

    this.pendingUserTurnStore = undefined;
    this.approvals.clearEarlyWaiters();
    if (this.approvals.pendingApproval?.source !== "code-mode") {
      this.approvals.pendingApproval = undefined;
      this.promoteNextCodeModeApproval();
    }
    this.approvals.pendingManualApproval = undefined;
    this.backgroundTools.statusText = undefined;
    this.clearPendingStreamingState();
    this.clearPendingNonStreamingState();
  }

  hasPendingManualApproval(): boolean {
    return this.approvals.pendingManualApproval !== undefined;
  }

  replaceHistory(history: LlmMessage[], options: { retainBackgroundHistory?: boolean } = {}): void {
    if (options.retainBackgroundHistory === false) this.taskNotificationsStore = [];
    const repaired = repairMissingToolResultsInHistory(cloneHistory(history));
    this.historyStore =
      options.retainBackgroundHistory === false
        ? repaired
        : this.mergeRetainedTaskMessages(repaired);
    this.approvals.clearEarlyWaiters();
    this.clearPendingStreamingState();
    this.clearPendingNonStreamingState();
    this.backgroundTools.statusText = undefined;
    this.pendingImagePathsStore = [];
    this.pendingMcpResourcesStore = [];
    this.pendingMcpAppContextsStore.clear();
    this.pendingUserTurnStore = undefined;
    this.codeMode.clearAll();
    if (options.retainBackgroundHistory === false) {
      this.settleAllCodeModeWaiters();
    }
    if (this.approvals.pendingApproval?.source !== "code-mode") {
      this.approvals.pendingApproval = undefined;
      this.promoteNextCodeModeApproval();
    }
    this.approvals.pendingManualApproval = undefined;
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
    this.approvals.clearEarlyWaiters();
    this.clearPendingStreamingState();
    this.clearPendingNonStreamingState();
    this.backgroundTools.statusText = undefined;
    this.pendingImagePathsStore = [];
    this.pendingMcpResourcesStore = [];
    this.pendingMcpAppContextsStore.clear();
    this.pendingUserTurnStore = undefined;
    this.codeMode.clearAll();
    if (this.approvals.pendingApproval?.source !== "code-mode") {
      this.approvals.pendingApproval = undefined;
      this.promoteNextCodeModeApproval();
    }
    this.approvals.pendingManualApproval = undefined;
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
    return compactHistoryImmediateInternal(this.createCompactionContext());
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
    handleStreamStallTimeoutInternal(this.createStreamingContext(), nowMs, stallTimeoutMs);
  }

  async resumePendingApproval(
    decision: RuntimeApprovalDecision,
  ): Promise<RuntimeTurnResult<State, ToolRequest>> {
    return resumePendingApprovalInternal(this.createTurnMachineContext(), decision);
  }

  async continuePendingApproval(
    decision: RuntimeApprovalDecision,
    requestId?: string,
  ): Promise<void> {
    if (
      this.approvals.pendingManualApproval &&
      (requestId === undefined || this.approvals.pendingManualApproval.requestId === requestId)
    ) {
      const result = await this.continuePendingManualToolApproval(decision, requestId);
      if (result.kind === "completed") this.backgroundTools.completedManualResult = result;
      return;
    }
    const pending = this.approvals.pendingApproval;
    if (!pending || (requestId !== undefined && pending.requestId !== requestId)) {
      await this.continuePendingSubagentApproval(decision, requestId);
      return;
    }

    this.approvals.pendingApproval = undefined;
    this.emitEvent({
      kind: "approval-resolved",
      toolCallId: pending.toolCallId,
      toolName: pending.toolName,
      request: pending.request,
      decisionKind: decision.kind,
      ...(pending.source === "code-mode" ? { codeModeInner: true } : {}),
    });

    if (pending.source === "code-mode") {
      await this.continueCodeModePendingApproval(pending, decision);
      return;
    }

    this.completedTurnResultStore = undefined;

    if (pending.source === "early-stream") {
      pending.resolveEarlyDecision?.(decision);
    }
    // Always promote queued early/code-mode approvals once the single slot opens.
    this.pumpApprovalQueues();
    if (pending.source === "early-stream") {
      return;
    }

    if (decision.kind === "allow") {
      await this.continueAllowedFormalApproval(pending, decision);
      return;
    }

    await this.continueRejectedFormalApproval(pending, decision);
  }

  private pumpApprovalQueues(): void {
    this.approvals.pumpEarlyQueue({
      emitEvent: (event) => this.emitEvent(event),
      resolveTurnToolState: (turn, fallback) => this.resolveTurnToolState(turn, fallback),
    });
    this.promoteNextCodeModeApproval();
  }

  private async continueCodeModePendingApproval(
    pending: CodeModePendingApprovalState<ToolRequest>,
    decision: RuntimeApprovalDecision,
  ): Promise<void> {
    if (decision.kind === "allow" && decision.remember && pending.rememberTarget !== undefined) {
      await this.options.toolExecutor.rememberApproval(pending.rememberTarget, decision.remember);
    }
    pending.resolveCodeModeDecision(decision);
    this.pumpApprovalQueues();
  }

  private async continueAllowedFormalApproval(
    pending: FormalPendingApprovalState<State, ToolRequest>,
    decision: Extract<RuntimeApprovalDecision, { kind: "allow" }>,
  ): Promise<void> {
    return continueAllowedFormalApprovalInternal(
      this.createApprovalContinuationContext(),
      pending,
      decision,
    );
  }

  private async continueRejectedFormalApproval(
    pending: FormalPendingApprovalState<State, ToolRequest>,
    decision: Extract<RuntimeApprovalDecision, { kind: "deny" | "guidance" }>,
  ): Promise<void> {
    return continueRejectedFormalApprovalInternal(
      this.createApprovalContinuationContext(),
      pending,
      decision,
    );
  }

  private createApprovalContinuationContext(): ApprovalContinuationRuntime<
    Config,
    State,
    ToolRequest
  > {
    return AgentRuntime.buildApprovalContinuationContext(this);
  }

  private static buildApprovalContinuationContext<Config, State, ToolRequest>(
    runtime: AgentRuntime<Config, State, ToolRequest>,
  ): ApprovalContinuationRuntime<Config, State, ToolRequest> {
    return {
      get options() {
        return runtime.options;
      },
      get historyStore() {
        return runtime.historyStore;
      },
      emitEvent: (event) => runtime.emitEvent(event),
      resolveTurnToolState: (turn, fallback) => runtime.resolveTurnToolState(turn, fallback),
      advanceTurnToolState: (turn, state) => runtime.advanceTurnToolState(turn, state),
      scheduleBackgroundToolExecutionAsync: (input) =>
        runtime.scheduleBackgroundToolExecutionAsync(input),
      queuePendingToolCallContinuation: (input) => runtime.queuePendingToolCallContinuation(input),
      performToolExecution: (request, toolName, toolCallId) =>
        runtime.performToolExecution(request, toolName, toolCallId),
      takeCodeModeNestedAgentsNotifications: (toolCallId) =>
        runtime.takeCodeModeNestedAgentsNotifications(toolCallId),
      consumeCodeModeFinishTaskResult: (outerToolCallId, execution, state, turn) =>
        runtime.consumeCodeModeFinishTaskResult(outerToolCallId, execution, state, turn),
      completeTurn: (result, options) => runtime.completeTurn(result, options),
      startStreamingRound: (state, pendingUserInput, turn, emitBeginResponse) =>
        runtime.startStreamingRound(state, pendingUserInput, turn, emitBeginResponse),
      startToolAgentRoundAsync: (state, pendingUserInput, turn, emptyAssistantRetries) =>
        runtime.startToolAgentRoundAsync(state, pendingUserInput, turn, emptyAssistantRetries),
      appendToolResultMessageWithOutputTruncation: (state, toolCallId, content) =>
        runtime.appendToolResultMessageWithOutputTruncation(state, toolCallId, content),
      resumeToolTurnAfterResolvedDenial: (
        turn,
        pendingUserInput,
        resumeAsStreaming,
        streamingEmitBeginResponse,
      ) =>
        runtime.resumeToolTurnAfterResolvedDenial(
          turn,
          pendingUserInput,
          resumeAsStreaming,
          streamingEmitBeginResponse,
        ),
    };
  }

  async continuePendingQuestions(result: AskQuestionsResult, requestId?: string): Promise<void> {
    if (
      !this.approvals.pendingQuestions ||
      (requestId !== undefined && this.approvals.pendingQuestions.requestId !== requestId)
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

    const pending = this.approvals.pendingQuestions;
    this.approvals.pendingQuestions = undefined;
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
    return startManualToolCommandInternal(this.createManualToolsContext(), message);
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
      this.createManualToolsContext(),
      decision,
      requestId,
    );
  }

  private createTurnMachineContext(): TurnMachineRuntime<Config, State, ToolRequest> {
    return AgentRuntime.buildTurnMachineContext(this);
  }

  private static buildTurnMachineContext<Config, State, ToolRequest>(
    runtime: AgentRuntime<Config, State, ToolRequest>,
  ): TurnMachineRuntime<Config, State, ToolRequest> {
    return {
      get options() {
        return runtime.options;
      },
      get historyStore() {
        return runtime.historyStore;
      },
      set historyStore(value) {
        runtime.historyStore = value;
      },
      get requestTraceStore() {
        return runtime.requestTraceStore;
      },
      get pendingUserTurnStore() {
        return runtime.pendingUserTurnStore;
      },
      set pendingUserTurnStore(value) {
        runtime.pendingUserTurnStore = value;
      },
      approvals: runtime.approvals,
      get pendingToolAgentRound() {
        return runtime.pendingToolAgentRound;
      },
      set pendingToolAgentRound(value) {
        runtime.pendingToolAgentRound = value;
      },
      appendTrace: (trace, turn) => runtime.appendTrace(trace, turn),
      clearStreamingUiState: () => runtime.clearStreamingUiState(),
      completeTurn: (result, options) => runtime.completeTurn(result, options),
      consumeCodeModeFinishTaskResult: (outerToolCallId, execution, state, turn) =>
        runtime.consumeCodeModeFinishTaskResult(outerToolCallId, execution, state, turn),
      drainRuntimeDeferredGuidances: () => runtime.drainRuntimeDeferredGuidances(),
      flushPendingHookContexts: () => runtime.flushPendingHookContexts(),
      takeCodeModeNestedAgentsNotifications: (toolCallId) =>
        runtime.takeCodeModeNestedAgentsNotifications(toolCallId),
      emitEvent: (event) => runtime.emitEvent(event),
      recordContextMessage: (role, content) => runtime.recordContextMessage(role, content),
      performToolExecution: (request, toolName, toolCallId) =>
        runtime.performToolExecution(request, toolName, toolCallId),
      startBackgroundToolExecutionAsync: (input) =>
        runtime.startBackgroundToolExecutionAsync(input),
      scheduleBackgroundToolExecutionAsync: (input) =>
        runtime.scheduleBackgroundToolExecutionAsync(input),
      resolveTurnToolState: (turn, fallback) => runtime.resolveTurnToolState(turn, fallback),
      advanceTurnToolState: (turn, state) => runtime.advanceTurnToolState(turn, state),
      startHistoryCompactionAsync: (input) => runtime.startHistoryCompactionAsync(input),
      startStreamingRound: (state, pendingUserInput, turn, emitBeginResponse) =>
        runtime.startStreamingRound(state, pendingUserInput, turn, emitBeginResponse),
      queuePendingToolCallContinuation: (input) => runtime.queuePendingToolCallContinuation(input),
      takeCompletedTurnResult: () => runtime.takeCompletedTurnResult(),
      compactHistoryImmediate: () => runtime.compactHistoryImmediate(),
      loopEnabled: () => runtime.loopEnabled(),
      isBusy: () => runtime.isBusy(),
      poll: () => runtime.poll(),
    };
  }

  private createBackgroundToolsContext(): BackgroundToolsRuntime<Config, State, ToolRequest> {
    return AgentRuntime.buildBackgroundToolsContext(this);
  }

  private static buildBackgroundToolsContext<Config, State, ToolRequest>(
    runtime: AgentRuntime<Config, State, ToolRequest>,
  ): BackgroundToolsRuntime<Config, State, ToolRequest> {
    return {
      get options() {
        return runtime.options;
      },
      get historyStore() {
        return runtime.historyStore;
      },
      set historyStore(value) {
        runtime.historyStore = value;
      },
      get pendingBackgroundToolStatusStore() {
        return runtime.backgroundTools.statusText;
      },
      set pendingBackgroundToolStatusStore(value) {
        runtime.backgroundTools.statusText = value;
      },
      get pendingBackgroundToolExecution() {
        return runtime.backgroundTools.pendingExecution;
      },
      set pendingBackgroundToolExecution(value) {
        runtime.backgroundTools.pendingExecution = value;
      },
      get deferredBackgroundToolExecutions() {
        return runtime.backgroundTools.deferredExecutions;
      },
      set deferredBackgroundToolExecutions(value) {
        runtime.backgroundTools.deferredExecutions = value;
      },
      get completedManualToolCommandResultStore() {
        return runtime.backgroundTools.completedManualResult;
      },
      set completedManualToolCommandResultStore(value) {
        runtime.backgroundTools.completedManualResult = value;
      },
      emitEvent: (event) => runtime.emitEvent(event),
      recordContextMessage: (role, content) => runtime.recordContextMessage(role, content),
      startToolAgentRoundAsync: (state, pendingUserInput, turn, emptyAssistantRetries) =>
        runtime.startToolAgentRoundAsync(state, pendingUserInput, turn, emptyAssistantRetries),
      startStreamingRound: (state, pendingUserInput, turn, emitBeginResponse) =>
        runtime.startStreamingRound(state, pendingUserInput, turn, emitBeginResponse),
      queuePendingToolCallContinuation: (input) => runtime.queuePendingToolCallContinuation(input),
      processToolCallsAsync: (input) => runtime.processToolCallsAsync(input),
      readOutstandingToolTurnFlags: () => runtime.readOutstandingToolTurnFlags(),
      advanceTurnToolState: (turn, state) => runtime.advanceTurnToolState(turn, state),
      resolveTurnToolState: (turn, fallback) => runtime.resolveTurnToolState(turn, fallback),
      completeTurn: (result, options) => runtime.completeTurn(result, options),
      consumeCodeModeFinishTaskResult: (outerToolCallId, execution, state, turn) =>
        runtime.consumeCodeModeFinishTaskResult(outerToolCallId, execution, state, turn),
      takeCodeModeNestedAgentsNotifications: (toolCallId) =>
        runtime.takeCodeModeNestedAgentsNotifications(toolCallId),
    };
  }

  private createStreamingContext(): StreamingRuntime<Config, State, ToolRequest> {
    return AgentRuntime.buildStreamingContext(this);
  }

  private static buildStreamingContext<Config, State, ToolRequest>(
    runtime: AgentRuntime<Config, State, ToolRequest>,
  ): StreamingRuntime<Config, State, ToolRequest> {
    return {
      get options() {
        return runtime.options;
      },
      get historyStore() {
        return runtime.historyStore;
      },
      set historyStore(value) {
        runtime.historyStore = value;
      },
      get pendingUserTurnStore() {
        return runtime.pendingUserTurnStore;
      },
      set pendingUserTurnStore(value) {
        runtime.pendingUserTurnStore = value;
      },
      get pendingStreamingRound() {
        return runtime.streaming.pendingRound;
      },
      set pendingStreamingRound(value) {
        runtime.streaming.pendingRound = value;
      },
      get pendingToolAgentRound() {
        return runtime.pendingToolAgentRound;
      },
      set pendingToolAgentRound(value) {
        runtime.pendingToolAgentRound = value;
      },
      get pendingBackgroundToolExecution() {
        return runtime.backgroundTools.pendingExecution;
      },
      set pendingBackgroundToolExecution(value) {
        runtime.backgroundTools.pendingExecution = value;
      },
      get pendingHistoryCompaction() {
        return runtime.pendingHistoryCompaction;
      },
      set pendingHistoryCompaction(value) {
        runtime.pendingHistoryCompaction = value;
      },
      get pendingBackgroundToolStatusStore() {
        return runtime.backgroundTools.statusText;
      },
      set pendingBackgroundToolStatusStore(value) {
        runtime.backgroundTools.statusText = value;
      },
      get pendingAssistantTextStore() {
        return runtime.streaming.pendingAssistantText;
      },
      set pendingAssistantTextStore(value) {
        runtime.streaming.pendingAssistantText = value;
      },
      get thinkingTextStore() {
        return runtime.streaming.thinkingText;
      },
      set thinkingTextStore(value) {
        runtime.streaming.thinkingText = value;
      },
      get toolPreviewSeenInStreamRoundStore() {
        return runtime.streaming.toolPreviewSeenInRound;
      },
      set toolPreviewSeenInStreamRoundStore(value) {
        runtime.streaming.toolPreviewSeenInRound = value;
      },
      get providerBuiltinToolTerminalSeenInStreamRoundStore() {
        return runtime.streaming.providerBuiltinToolTerminalSeenInRound;
      },
      set providerBuiltinToolTerminalSeenInStreamRoundStore(value) {
        runtime.streaming.providerBuiltinToolTerminalSeenInRound = value;
      },
      get awaitingPostBuiltInToolStreamDeltaStore() {
        return runtime.streaming.awaitingPostBuiltInToolStreamDelta;
      },
      set awaitingPostBuiltInToolStreamDeltaStore(value) {
        runtime.streaming.awaitingPostBuiltInToolStreamDelta = value;
      },
      get compactionTextStore() {
        return runtime.streaming.compactionText;
      },
      set compactionTextStore(value) {
        runtime.streaming.compactionText = value;
      },
      get pendingLastEventAtStore() {
        return runtime.streaming.pendingLastEventAt;
      },
      set pendingLastEventAtStore(value) {
        runtime.streaming.pendingLastEventAt = value;
      },
      emitEvent: (event) => runtime.emitEvent(event),
      appendTrace: (trace, turn) => runtime.appendTrace(trace as JsonValue[], turn),
      storeCompletedTurnResult: (result) => runtime.storeCompletedTurnResult(result),
      drainRuntimeDeferredGuidances: () => runtime.drainRuntimeDeferredGuidances(),
      flushPendingHookContexts: () => runtime.flushPendingHookContexts(),
      startHistoryCompactionAsync: (input) => runtime.startHistoryCompactionAsync(input),
      processToolCallsAsync: (input) => runtime.processToolCallsAsync(input),
      queuePendingToolCallContinuation: (input) => runtime.queuePendingToolCallContinuation(input),
      startEarlyToolExecution: (call, earlyToolExecutions, context) =>
        startEarlyToolExecutionInternal(
          runtime.createTurnMachineContext(),
          call,
          earlyToolExecutions,
          context,
        ),
      performToolExecution: (request, toolName, toolCallId) =>
        runtime.performToolExecution(request, toolName, toolCallId),
      loopEnabled: () => runtime.loopEnabled(),
    };
  }

  private createCompactionContext(): CompactionRuntime<Config, State, ToolRequest> {
    return AgentRuntime.buildCompactionContext(this);
  }

  private static buildCompactionContext<Config, State, ToolRequest>(
    runtime: AgentRuntime<Config, State, ToolRequest>,
  ): CompactionRuntime<Config, State, ToolRequest> {
    return {
      get options() {
        return runtime.options;
      },
      get historyStore() {
        return runtime.historyStore;
      },
      set historyStore(value) {
        runtime.historyStore = value;
      },
      get compactionTextStore() {
        return runtime.streaming.compactionText;
      },
      set compactionTextStore(value) {
        runtime.streaming.compactionText = value;
      },
      get pendingHistoryCompaction() {
        return runtime.pendingHistoryCompaction;
      },
      set pendingHistoryCompaction(value) {
        runtime.pendingHistoryCompaction = value;
      },
      get completedManualHistoryCompactionResultStore() {
        return runtime.completedManualHistoryCompactionResultStore;
      },
      set completedManualHistoryCompactionResultStore(value) {
        runtime.completedManualHistoryCompactionResultStore = value;
      },
      emitEvent: (event) => runtime.emitEvent(event),
      completeTurn: (result) => runtime.completeTurn(result),
      startToolAgentRoundAsync: (state, pendingUserInput, turn, emptyAssistantRetries) =>
        runtime.startToolAgentRoundAsync(state, pendingUserInput, turn, emptyAssistantRetries),
      startStreamingRound: (state, pendingUserInput, turn, emitBeginResponse) =>
        runtime.startStreamingRound(state, pendingUserInput, turn, emitBeginResponse),
      takeCompletedManualHistoryCompactionResult: () =>
        runtime.takeCompletedManualHistoryCompactionResult(),
      isBusy: () => runtime.isBusy(),
      poll: () => runtime.poll(),
      syncSessionTranscriptFromHistory: (history) =>
        runtime.syncSessionTranscriptFromHistory(history),
    };
  }

  private createManualToolsContext(): ManualToolsRuntime<Config, State, ToolRequest> {
    return AgentRuntime.buildManualToolsContext(this);
  }

  private static buildManualToolsContext<Config, State, ToolRequest>(
    runtime: AgentRuntime<Config, State, ToolRequest>,
  ): ManualToolsRuntime<Config, State, ToolRequest> {
    return {
      get options() {
        return runtime.options;
      },
      get pendingManualApproval() {
        return runtime.approvals.pendingManualApproval;
      },
      set pendingManualApproval(value) {
        runtime.approvals.pendingManualApproval = value;
      },
      get completedManualToolCommandResultStore() {
        return runtime.backgroundTools.completedManualResult;
      },
      set completedManualToolCommandResultStore(value) {
        runtime.backgroundTools.completedManualResult = value;
      },
      emitEvent: (event) => runtime.emitEvent(event),
      isBusy: () => runtime.isBusy(),
      startUserTurn: (userInput, explicitImages) =>
        runtime.startUserTurn(userInput, explicitImages),
      startManualBackgroundToolExecution: (request, toolName) =>
        runtime.startManualBackgroundToolExecution(request, toolName),
      performToolExecution: (request, toolName, toolCallId) =>
        runtime.performToolExecution(request, toolName, toolCallId),
      takeCompletedManualToolCommandResult: () => runtime.takeCompletedManualToolCommandResult(),
      waitForCompletedTurnResult: () => runtime.waitForCompletedTurnResult(),
      poll: () => runtime.poll(),
    };
  }

  private createContextRuntime(): ContextRuntime<Config, State, ToolRequest> {
    return AgentRuntime.buildContextRuntime(this);
  }

  private static buildContextRuntime<Config, State, ToolRequest>(
    runtime: AgentRuntime<Config, State, ToolRequest>,
  ): ContextRuntime<Config, State, ToolRequest> {
    return {
      get options() {
        return runtime.options;
      },
      get historyStore() {
        return runtime.historyStore;
      },
      set historyStore(value) {
        runtime.historyStore = value;
      },
      get pendingUserTurnStore() {
        return runtime.pendingUserTurnStore;
      },
      set pendingUserTurnStore(value) {
        runtime.pendingUserTurnStore = value;
      },
      takePendingImages: () => runtime.takePendingImages(),
      takePendingMcpResources: () => runtime.takePendingMcpResources(),
      takePendingMcpAppModelContexts: () => runtime.takePendingMcpAppModelContexts(),
      recordContextMessage: (role, content) => runtime.recordContextMessage(role, content),
    };
  }

  private createToolExecutionContext(): ToolExecutionRuntime<Config, State, ToolRequest> {
    return AgentRuntime.buildToolExecutionContext(this);
  }

  private static buildToolExecutionContext<Config, State, ToolRequest>(
    runtime: AgentRuntime<Config, State, ToolRequest>,
  ): ToolExecutionRuntime<Config, State, ToolRequest> {
    return {
      get options() {
        return runtime.options;
      },
      get historyStore() {
        return runtime.historyStore;
      },
      get pendingBackgroundToolStatusStore() {
        return runtime.backgroundTools.statusText;
      },
      set pendingBackgroundToolStatusStore(value) {
        runtime.backgroundTools.statusText = value;
      },
      emitEvent: (event) => runtime.emitEvent(event),
    };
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
      this.createTurnMachineContext(),
      state,
      pendingUserInput,
      turn,
      emptyAssistantRetries,
    );
  }

  private async pollPendingToolAgentRound(): Promise<void> {
    return pollPendingToolAgentRoundInternal(this.createTurnMachineContext());
  }

  private async processToolCallsAsync(
    input: ProcessToolCallsAsyncOptions<State, ToolRequest>,
  ): Promise<void> {
    return processToolCallsAsyncInternal(this.createTurnMachineContext(), input);
  }

  private queuePendingToolCallContinuation(
    input: QueuePendingToolCallContinuationOptions<State, ToolRequest>,
  ): void {
    this.advanceTurnToolState(input.turn, input.state);
    this.pendingToolCallContinuation = {
      pendingUserInput: input.pendingUserInput,
      state: input.state,
      calls: [...input.calls],
      turn: input.turn,
      resumeAsStreaming: input.resumeAsStreaming ?? false,
      streamingEmitBeginResponse: input.streamingEmitBeginResponse ?? true,
      ...(input.earlyToolExecutions ? { earlyToolExecutions: input.earlyToolExecutions } : {}),
    };
  }

  private startBackgroundToolExecutionAsync(
    input: StartBackgroundToolExecutionOptions<State, ToolRequest>,
  ): void {
    startBackgroundToolExecutionAsyncInternal(this.createBackgroundToolsContext(), input);
  }

  private scheduleBackgroundToolExecutionAsync(
    input: ScheduleBackgroundToolExecutionOptions<State, ToolRequest>,
  ): void {
    scheduleBackgroundToolExecutionAsyncInternal(this.createBackgroundToolsContext(), input);
  }

  private async pollPendingToolCallContinuation(): Promise<void> {
    const pending = this.pendingToolCallContinuation;
    if (!pending) {
      return;
    }

    this.pendingToolCallContinuation = undefined;
    await this.processToolCallsAsync({
      state: pending.state,
      pendingUserInput: pending.pendingUserInput,
      calls: pending.calls,
      turn: pending.turn,
      resumeAsStreaming: pending.resumeAsStreaming,
      streamingEmitBeginResponse: pending.streamingEmitBeginResponse,
      ...(pending.earlyToolExecutions ? { earlyToolExecutions: pending.earlyToolExecutions } : {}),
    });
  }

  private startManualBackgroundToolExecution(
    request: ToolRequest,
    toolName: string,
  ): string | undefined {
    return startManualBackgroundToolExecutionInternal(
      this.createBackgroundToolsContext(),
      request,
      toolName,
    );
  }

  private async pollPendingBackgroundToolExecution(): Promise<void> {
    // Preview execution may finish first; commit results only after the stream records its calls.
    if (this.streaming.pendingRound) return;
    return pollPendingBackgroundToolExecutionInternal(this.createBackgroundToolsContext());
  }

  private startHistoryCompactionAsync(
    input: StartHistoryCompactionOptions<State, ToolRequest>,
  ): void {
    startHistoryCompactionAsyncInternal(this.createCompactionContext(), input);
  }

  private startManualHistoryCompactionAsync(): void {
    startManualHistoryCompactionAsyncInternal(this.createCompactionContext());
  }

  private async pollPendingHistoryCompaction(): Promise<void> {
    return pollPendingHistoryCompactionInternal(this.createCompactionContext());
  }

  private completeTurn(
    result: RuntimeTurnResult<State, ToolRequest>,
    options: { viaFinishTask?: boolean } = {},
  ): void {
    this.storeCompletedTurnResult(result);
    this.emitSyncTurnResultEvents(result, options.viaFinishTask === true);
  }

  private storeCompletedTurnResult(result: RuntimeTurnResult<State, ToolRequest>): void {
    // Failed turns terminate foreground work too; detached tasks remain session-owned.
    if (result.kind === "failed") {
      this.abort();
      this.pendingUserTurnStore = undefined;
    }
    this.completedTurnResultStore = result;
    if (this.runtimeDepthStore === 0) {
      void this.syncSessionTranscriptFromHistory();
    }
  }

  async waitForCompletedTurnResult(): Promise<RuntimeTurnResult<State, ToolRequest>> {
    return waitForCompletedTurnResultInternal(this.createTurnMachineContext());
  }

  private async prepareSubmittedUserTurn(
    userInput: string,
    explicitImages: string[],
    explicitWorkspaceFiles: PendingWorkspaceFile[] = [],
    activeSkillsForTurn: ToolAgentActiveSkill[] = [],
  ): Promise<State> {
    this.codeMode.clearPerTurnCaches();
    return prepareSubmittedUserTurnInternal(
      this.createContextRuntime(),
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
      this.createStreamingContext(),
      state,
      pendingUserInput,
      turn,
      emitBeginResponse,
    );
  }

  private async pollPendingStreamingRound(): Promise<void> {
    return pollPendingStreamingRoundInternal(this.createStreamingContext());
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
    this.backgroundTools.clearAll();
    this.backgroundTools.completedManualResult = undefined;
    this.pendingHistoryCompaction?.abortController?.abort();
    this.pendingHistoryCompaction = undefined;
    this.approvals.pendingQuestions = undefined;
    this.completedTurnResultStore = undefined;
    this.completedManualHistoryCompactionResultStore = undefined;
  }

  private currentAuxKind(): AssistantAuxKind | undefined {
    return currentAuxKindInternal(this.createStreamingContext());
  }

  private currentAuxText(): string | undefined {
    return currentAuxTextInternal(this.createStreamingContext());
  }

  private clearStreamingUiState(): void {
    clearStreamingUiStateInternal(this.createStreamingContext());
  }

  private clearPendingStreamingState(): void {
    clearPendingStreamingStateInternal(this.createStreamingContext());
  }

  private async startManualToolRequest(
    request: ToolRequest,
    toolName: string,
  ): Promise<RuntimeManualToolCommandStartResult<State, ToolRequest>> {
    return startManualToolRequestInternal(this.createManualToolsContext(), request, toolName);
  }

  private async waitForStartedManualToolCommandResult(
    result: RuntimeManualToolCommandStartResult<State, ToolRequest>,
  ): Promise<RuntimeManualToolCommandResult<State, ToolRequest>> {
    return waitForStartedManualToolCommandResultInternal(this.createManualToolsContext(), result);
  }

  private async waitForCompletedManualHistoryCompactionResult(): Promise<RuntimeManualHistoryCompactionResult> {
    return waitForCompletedManualHistoryCompactionResultInternal(this.createCompactionContext());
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
          signal: this.codeMode.foregroundAbortController.signal,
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
        this.createToolExecutionContext(),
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
    launchSnapshot?: {
      readonly options: AgentRuntimeOptions<Config, State, ToolRequest>;
      readonly baseToolExecutor: AgentRuntimeOptions<Config, State, ToolRequest>["toolExecutor"];
      readonly baseLlmTransport: AgentRuntimeOptions<Config, State, ToolRequest>["llmTransport"];
    },
  ): Promise<SessionTaskResult> {
    let pinned:
      | {
          readonly options: AgentRuntimeOptions<Config, State, ToolRequest>;
          readonly baseToolExecutor: AgentRuntimeOptions<
            Config,
            State,
            ToolRequest
          >["toolExecutor"];
          readonly baseLlmTransport: AgentRuntimeOptions<
            Config,
            State,
            ToolRequest
          >["llmTransport"];
        }
      | undefined;
    let unsubscribeHandoff: (() => void) | undefined;
    if (context?.isBackground?.()) {
      pinned = launchSnapshot ?? {
        options: this.options,
        baseToolExecutor: this.baseToolExecutor,
        baseLlmTransport: this.baseLlmTransport,
      };
    } else if (context?.onBackgroundHandoff) {
      unsubscribeHandoff = context.onBackgroundHandoff(() => {
        pinned ??= {
          options: this.options,
          baseToolExecutor: this.baseToolExecutor,
          baseLlmTransport: this.baseLlmTransport,
        };
      });
    }
    try {
      return await runCodeModeExecuteTool(
        this.createCodeModeRuntimeHost(() => pinned),
        request,
        toolCallId,
        context,
      );
    } finally {
      unsubscribeHandoff?.();
    }
  }

  private createCodeModeRuntimeHost(
    getPinnedEnvironment?: () =>
      | {
          readonly options: AgentRuntimeOptions<Config, State, ToolRequest>;
          readonly baseToolExecutor: AgentRuntimeOptions<
            Config,
            State,
            ToolRequest
          >["toolExecutor"];
          readonly baseLlmTransport: AgentRuntimeOptions<
            Config,
            State,
            ToolRequest
          >["llmTransport"];
        }
      | undefined,
  ): CodeModeRuntimeHost<ToolRequest> {
    return createCodeModeRuntimeHostInternal(
      this.createCodeModeHostAdapterContext(getPinnedEnvironment),
    );
  }

  private createCodeModeHostAdapterContext(
    getPinnedEnvironment?: () =>
      | {
          readonly options: AgentRuntimeOptions<Config, State, ToolRequest>;
          readonly baseToolExecutor: AgentRuntimeOptions<
            Config,
            State,
            ToolRequest
          >["toolExecutor"];
          readonly baseLlmTransport: AgentRuntimeOptions<
            Config,
            State,
            ToolRequest
          >["llmTransport"];
        }
      | undefined,
  ): CodeModeHostAdapterRuntime<Config, State, ToolRequest> {
    return AgentRuntime.buildCodeModeHostAdapterContext(this, getPinnedEnvironment);
  }

  private static buildCodeModeHostAdapterContext<Config, State, ToolRequest>(
    runtime: AgentRuntime<Config, State, ToolRequest>,
    getPinnedEnvironment?: () =>
      | {
          readonly options: AgentRuntimeOptions<Config, State, ToolRequest>;
          readonly baseToolExecutor: AgentRuntimeOptions<
            Config,
            State,
            ToolRequest
          >["toolExecutor"];
          readonly baseLlmTransport: AgentRuntimeOptions<
            Config,
            State,
            ToolRequest
          >["llmTransport"];
        }
      | undefined,
  ): CodeModeHostAdapterRuntime<Config, State, ToolRequest> {
    return {
      get options() {
        return getPinnedEnvironment?.()?.options ?? runtime.options;
      },
      get baseToolExecutor() {
        return getPinnedEnvironment?.()?.baseToolExecutor ?? runtime.baseToolExecutor;
      },
      approvals: runtime.approvals,
      codeMode: runtime.codeMode,
      get lastSubmittedUserInputStore() {
        return runtime.lastSubmittedUserInputStore;
      },
      get shuttingDown() {
        return runtime.shuttingDown;
      },
      emitEvent: (event) => runtime.emitEvent(event),
      recordContextMessage: (role, content) => runtime.recordContextMessage(role, content),
      recordNestedAgentsNotifications: (outerToolCallId, notifications) =>
        runtime.recordNestedAgentsNotifications(outerToolCallId, notifications),
      pumpApprovalQueues: () => runtime.pumpApprovalQueues(),
      executeManagedSubagent: (request, parentToolCallId, context) =>
        runtime.executeManagedSubagent(
          request,
          parentToolCallId,
          context,
          getPinnedEnvironment?.(),
        ),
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

  private createSubagentRunnerContext(pinned?: {
    readonly options: AgentRuntimeOptions<Config, State, ToolRequest>;
    readonly baseToolExecutor: AgentRuntimeOptions<Config, State, ToolRequest>["toolExecutor"];
    readonly baseLlmTransport: AgentRuntimeOptions<Config, State, ToolRequest>["llmTransport"];
  }): SubagentRunnerRuntime<Config, State, ToolRequest> {
    return AgentRuntime.buildSubagentRunnerContext(this, pinned);
  }

  private static buildSubagentRunnerContext<Config, State, ToolRequest>(
    runtime: AgentRuntime<Config, State, ToolRequest>,
    pinned?: {
      readonly options: AgentRuntimeOptions<Config, State, ToolRequest>;
      readonly baseToolExecutor: AgentRuntimeOptions<Config, State, ToolRequest>["toolExecutor"];
      readonly baseLlmTransport: AgentRuntimeOptions<Config, State, ToolRequest>["llmTransport"];
    },
  ): SubagentRunnerRuntime<Config, State, ToolRequest> {
    return {
      get options() {
        return pinned?.options ?? runtime.options;
      },
      get baseToolExecutor() {
        return pinned?.baseToolExecutor ?? runtime.baseToolExecutor;
      },
      get baseLlmTransport() {
        return pinned?.baseLlmTransport ?? runtime.baseLlmTransport;
      },
      get runtimeDepthStore() {
        return runtime.runtimeDepthStore;
      },
      get childSessionsStore() {
        return runtime.childSessionsStore;
      },
      managedSubagents: runtime.managedSubagents,
      get completedTurnResultStore() {
        return runtime.completedTurnResultStore;
      },
      set completedTurnResultStore(value) {
        runtime.completedTurnResultStore = value;
      },
      nextChildSessionId: () => runtime.nextChildSessionId(),
      emitEvent: (event) => runtime.emitEvent(event),
      recordContextMessage: (role, content) => runtime.recordContextMessage(role, content),
      resolveSubagentTranscriptPath: (subagentSessionId) =>
        runtime.resolveSubagentTranscriptPath(subagentSessionId),
      createChildRuntimeInstance: (options, initialHistory, runtimeDepth) =>
        new AgentRuntime<Config, State, ToolRequest>(options, initialHistory, runtimeDepth),
    };
  }

  private refreshChildSessionRecord(
    record: RuntimeSubagentSessionArchiveEntry,
    childRuntime: ManagedSubagentEntry<State, ToolRequest>["childRuntime"],
  ): void {
    refreshChildSessionRecordInternal(record, childRuntime);
  }

  private async continuePendingSubagentApproval(
    decision: RuntimeApprovalDecision,
    requestId?: string,
  ): Promise<void> {
    return continuePendingSubagentApprovalInternal(
      this.createSubagentRunnerContext(),
      decision,
      requestId,
    );
  }

  private async executeManagedSubagent(
    request: SubagentRequest,
    parentToolCallId: string,
    context: SessionTaskContext,
    pinned?: {
      readonly options: AgentRuntimeOptions<Config, State, ToolRequest>;
      readonly baseToolExecutor: AgentRuntimeOptions<Config, State, ToolRequest>["toolExecutor"];
      readonly baseLlmTransport: AgentRuntimeOptions<Config, State, ToolRequest>["llmTransport"];
    },
  ): Promise<SessionTaskResult> {
    return executeManagedSubagentInternal(
      this.createSubagentRunnerContext(pinned),
      request,
      parentToolCallId,
      context,
    );
  }

  private nextChildSessionId(): string {
    this.childSessionCounterStore += 1;
    return `subagent-${Date.now()}-${this.childSessionCounterStore}`;
  }
}
