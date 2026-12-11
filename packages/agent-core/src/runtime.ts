import { formatBackgroundTaskNotification } from "./background-tasks.js";
import { EXECUTE_TOOL_NAME } from "./code-mode-config.js";
import {
  buildExecuteHostToolDefinition,
  isExecuteToolRequest,
  type ExecuteToolRequest,
} from "./code-mode.js";
import { isJsonObject } from "./json-guards.js";
import { runCodeModeExecuteTool, type CodeModeRuntimeHost } from "./runtime/code-mode-execution.js";
import { createSessionTaskExecutor } from "./runtime/session-task-executor.js";
import {
  waitForTaskDelay,
  type SessionTaskContext,
  type SessionTaskResult,
} from "./runtime/session-tasks.js";
import { formatUserMessageContentForLlm } from "./runtime/user-turn-timestamp.js";
import type { NestedAgentsNotification } from "./nested-agents.js";
import type {
  AskQuestionsResult,
  SubagentRequest,
  AssistantAuxArchiveEntry,
  ChatArchive,
  ImageGenerationRequest,
  VideoGenerationRequest,
  JsonValue,
  LlmMessage,
  ToolDefinition,
  ToolExecutionHostUi,
  ToolExecutionOutput,
  ToolRequestExecutionMetadata,
  StoredLlmMessageArchiveEntry,
} from "./ports.js";
import {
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
  waitForStartedManualToolCommandResult as waitForStartedManualToolCommandResultInternal,
} from "./runtime/manual-tools.js";
import {
  buildRuntimeToolExecution,
  commitSyntheticToolExecutionFailure,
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
import { commitToolOutcome } from "./runtime/tool-gate.js";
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
    this.childSessionsStore = [];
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
    if (decision.remember && pending.rememberTarget !== undefined) {
      await this.options.toolExecutor.rememberApproval(pending.rememberTarget, decision.remember);
    }

    if (this.options.toolExecutor.shouldExecuteInBackground?.(pending.request) ?? false) {
      const executionState = this.resolveTurnToolState(pending.turn, pending.state);
      this.scheduleBackgroundToolExecutionAsync({
        pendingUserInput: pending.pendingUserInput,
        state: executionState,
        request: pending.request,
        toolCallId: pending.toolCallId,
        toolName: pending.toolName,
        argumentsJson: pending.argumentsJson,
        turn: pending.turn,
        resumeAsStreaming: pending.resumeAsStreaming,
        streamingEmitBeginResponse: pending.streamingEmitBeginResponse,
        ...(pending.earlyToolExecutions
          ? { earlyToolExecutions: pending.earlyToolExecutions }
          : {}),
      });
      if (pending.remainingCalls.length > 0) {
        this.queuePendingToolCallContinuation({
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

    const committed = await commitToolOutcome(
      {
        options: this.options,
        historyStore: this.historyStore,
        takeCodeModeNestedAgentsNotifications: (id) =>
          this.takeCodeModeNestedAgentsNotifications(id),
        appendToolResultToState: (state, toolCallId, content) =>
          this.options.appendToolResultMessage(state, toolCallId, content),
        consumeCodeModeFinishTaskResult: (outerToolCallId, exec, state, turn) =>
          this.consumeCodeModeFinishTaskResult(outerToolCallId, exec, state, turn),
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
      this.completeTurn(committed.result, { viaFinishTask: true });
      return;
    }

    if (pending.remainingCalls.length > 0) {
      this.queuePendingToolCallContinuation({
        state: committed.state,
        pendingUserInput: pending.pendingUserInput,
        calls: pending.remainingCalls,
        turn: pending.turn,
        resumeAsStreaming: pending.resumeAsStreaming,
        streamingEmitBeginResponse: pending.streamingEmitBeginResponse,
        ...(pending.earlyToolExecutions
          ? { earlyToolExecutions: pending.earlyToolExecutions }
          : {}),
      });
      return;
    }

    if (pending.resumeAsStreaming) {
      await this.startStreamingRound(
        committed.state,
        pending.pendingUserInput,
        pending.turn,
        pending.streamingEmitBeginResponse,
      );
      return;
    }

    this.startToolAgentRoundAsync(committed.state, pending.pendingUserInput, pending.turn);
  }

  private async continueRejectedFormalApproval(
    pending: FormalPendingApprovalState<State, ToolRequest>,
    decision: Extract<RuntimeApprovalDecision, { kind: "deny" | "guidance" }>,
  ): Promise<void> {
    const rejectionText = formatApprovalRejectionText(decision);
    commitSyntheticToolExecutionFailure(
      this.createTurnMachineContext(),
      pending.turn,
      pending.request,
      pending.toolCallId,
      pending.toolName,
      rejectionText,
    );
    const resumedState = await this.appendToolResultMessageWithOutputTruncation(
      pending.state,
      pending.toolCallId,
      rejectionText,
    );
    this.advanceTurnToolState(pending.turn, resumedState);

    const hasGuidanceMessage =
      decision.kind === "guidance" && decision.userMessage.trim().length > 0;
    if (hasGuidanceMessage) {
      enqueueDeferredUserGuidance(pending.turn, decision.userMessage.trim());
    }

    if (pending.remainingCalls.length > 0) {
      this.queuePendingToolCallContinuation({
        state: resumedState,
        pendingUserInput: pending.pendingUserInput,
        calls: pending.remainingCalls,
        turn: pending.turn,
        resumeAsStreaming: pending.resumeAsStreaming,
        streamingEmitBeginResponse: pending.streamingEmitBeginResponse,
        ...(pending.earlyToolExecutions
          ? { earlyToolExecutions: pending.earlyToolExecutions }
          : {}),
      });
      return;
    }

    await this.resumeToolTurnAfterResolvedDenial(
      pending.turn,
      pending.pendingUserInput,
      pending.resumeAsStreaming,
      hasGuidanceMessage ? true : pending.streamingEmitBeginResponse,
    );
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
  ): Promise<SessionTaskResult> {
    return runCodeModeExecuteTool(this.createCodeModeRuntimeHost(), request, toolCallId, context);
  }

  private createCodeModeRuntimeHost(): CodeModeRuntimeHost<ToolRequest> {
    return {
      toolExecutor: this.baseToolExecutor,
      emitEvent: (event) => this.emitEvent(event),
      runtimeOptions: this.options,
      recordContextMessage: (role, content) => this.recordContextMessage(role, content),
      enqueueUserGuidance: (userMessage) => {
        const trimmed = userMessage.trim();
        if (!trimmed) {
          return;
        }
        this.codeMode.deferredUserGuidances.push({
          userMessage: trimmed,
          contentForLlm: formatUserMessageContentForLlm(trimmed),
        });
      },
      recordNestedAgentsNotifications: (outerToolCallId, notifications) =>
        this.recordNestedAgentsNotifications(outerToolCallId, notifications),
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
            this.approvals.removeCodeModeApprovalById(
              requestId,
              (event) => this.emitEvent(event),
              () => this.pumpApprovalQueues(),
            );
            finishDecision({ kind: "deny", resultText: "Tool call aborted." });
          };
          input.signal?.addEventListener("abort", onAbort, { once: true });
          this.approvals.enqueueCodeModeApproval((event) => this.emitEvent(event), {
            requestId,
            pendingUserInput: this.lastSubmittedUserInputStore,
            request: input.request,
            prompt: input.prompt,
            ...(input.rememberTarget !== undefined ? { rememberTarget: input.rememberTarget } : {}),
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
            this.approvals.removeCodeModeQuestionsById(requestId, (event) => this.emitEvent(event));
            finishQuestions({ status: "skipped" });
          };
          input.signal?.addEventListener("abort", onAbort, { once: true });
          this.approvals.enqueueCodeModeQuestions((event) => this.emitEvent(event), {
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
        this.codeMode.recordFinishTask(outerToolCallId, execution, this.shuttingDown);
      },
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
  definitions: readonly ToolDefinition[],
  codeModeDescriptors?: readonly import("@spiritagent/code-mode").CodeModeToolDescriptor[],
): ToolDefinition[] {
  return definitions.map((entry) => {
    if (codeModeDescriptors && entry.name === EXECUTE_TOOL_NAME) {
      const props = isJsonObject(entry.inputSchema.properties)
        ? entry.inputSchema.properties
        : undefined;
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
