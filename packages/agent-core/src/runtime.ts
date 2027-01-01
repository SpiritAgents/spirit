import { HarnessTurn } from "./runtime/harness-turn.js";
import { randomUUID } from "node:crypto";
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
  AssistantAuxArchiveEntry,
  ChatArchive,
  JsonValue,
  LlmMessage,
  ToolDefinition,
  ToolExecutionOutput,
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
  hasUnansweredAssistantToolCalls,
  pendingMcpResourceFromReadResult,
  promptMessagesFromValue,
  renderError,
  repairMissingToolResultsInHistory,
  shortLabelForPendingMcpResource,
} from "./runtime/helpers.js";
import type { ToolAgentActiveSkill } from "./tool-agent.js";
import { prepareSubmittedUserTurn as prepareSubmittedUserTurnInternal } from "./runtime/context.js";
import {
  appendHookAdditionalContexts,
  resolveHookRunner,
  runSubmitPromptHook,
  resolveHookSessionContext,
  SubmitPromptHookDeniedError,
  throwIfHookDenied,
  type SubagentEndHookInput,
  type SubagentStartHookInput,
} from "./hooks/index.js";
import {
  continuePendingManualToolApproval as continuePendingManualToolApprovalInternal,
  startManualToolCommand as startManualToolCommandInternal,
  startManualToolRequest as startManualToolRequestInternal,
  waitForStartedManualToolCommandResult as waitForStartedManualToolCommandResultInternal,
} from "./runtime/manual-tools.js";
import {
  buildRuntimeToolExecution,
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
  shouldStartForegroundCompaction,
  pollPendingForegroundCompaction as pollPendingForegroundCompactionInternal,
  startForegroundCompactionAsync as startForegroundCompactionAsyncInternal,
  startManualForegroundCompactionAsync as startManualForegroundCompactionAsyncInternal,
  waitForCompletedManualForegroundCompactionResult as waitForCompletedManualForegroundCompactionResultInternal,
} from "./runtime/foreground-compaction.js";
import { buildSessionTranscriptMessages } from "./transcript.js";
import {
  clearPendingStreamingState as clearPendingStreamingStateInternal,
  clearStreamingUiState as clearStreamingUiStateInternal,
  currentAuxKind as currentAuxKindInternal,
  currentAuxText as currentAuxTextInternal,
  handleStreamStallTimeout as handleStreamStallTimeoutInternal,
  hasPendingRawEvents,
  pollPendingStreamingRound as pollPendingStreamingRoundInternal,
  startStreamingRound as startStreamingRoundInternal,
} from "./runtime/streaming.js";
import { performToolExecution as performToolExecutionInternal } from "./runtime/tool-execution.js";
import {
  continueAllowedFormalApproval as continueAllowedFormalApprovalInternal,
  continueRejectedFormalApproval as continueRejectedFormalApprovalInternal,
  type ApprovalContinuationRuntime,
} from "./runtime/approval-continuation.js";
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
  ThreadMessage,
  DeferredUserGuidance,
  FormalPendingApprovalState,
  PendingAssistantAux,
  PendingForegroundCompaction,
  PendingMcpResource,
  PendingWorkspaceFile,
  PendingToolCallContinuation,
  PendingToolAgentRound,
  ProcessToolCallsAsyncOptions,
  DirectToolTurn,
  QueuePendingToolCallContinuationOptions,
  RuntimeApprovalDecision,
  RuntimeCompletedManualToolCommandResult,
  RuntimeCompactionRecord,
  RuntimeEvent,
  RuntimeManualForegroundCompactionResult,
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
  StartForegroundCompactionOptions,
} from "./runtime/types.js";
import type { ContextRuntime } from "./runtime/context.js";
import type { ManualToolsRuntime } from "./runtime/manual-tools.js";
import type { TurnMachineRuntime } from "./runtime/turn-machine.js";
import type { BackgroundToolsRuntime } from "./runtime/background-tools.js";
import { rebuildAfterCompaction } from "./runtime/compaction.js";
import { BackgroundCompaction } from "./runtime/background-compaction.js";
import type { ForegroundCompactionRuntime } from "./runtime/foreground-compaction.js";
import type { StreamingRuntime } from "./runtime/streaming.js";
import type { ToolExecutionRuntime } from "./runtime/tool-execution.js";

export { pendingWorkspaceFilesFromInput } from "./runtime/helpers.js";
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
} from "./runtime/types.js";

type SubagentHookTask = Pick<
  SubagentStartHookInput,
  "subagentSessionId" | "subagentType" | "task"
> & {
  workspaceRoot?: string | undefined;
};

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
  private readonly codeMode = new CodeModeRuntimeState();
  private pendingToolAgentRound: PendingToolAgentRound<State, ToolRequest> | undefined;
  private pendingToolCallContinuation: PendingToolCallContinuation<State, ToolRequest> | undefined;
  private readonly turnToolStateByTurn = new WeakMap<RuntimeTurnContext<ToolRequest>, State>();
  private pendingForegroundCompaction: PendingForegroundCompaction<State, ToolRequest> | undefined;
  private childSessionsStore: RuntimeSubagentSessionArchiveEntry[];
  /** pendingToolCallContinuation is already cleared during a synchronous await of performToolExecution, so these are counted separately */
  private inFlightSynchronousToolExecutionsStore = 0;
  /** Tracks async continuePendingApproval continuations so isBusy() stays true across internal awaits and abort() can clear them cleanly. */
  private readonly inFlightApprovalContinuations = new Set<object>();
  private completedTurnResultStore: RuntimeTurnResult<State, ToolRequest> | undefined;
  private completedManualForegroundCompactionResultStore:
    | RuntimeManualForegroundCompactionResult
    | undefined;
  private baseToolExecutor: AgentRuntimeOptions<Config, State, ToolRequest>["toolExecutor"];
  private lastSubmittedUserInputStore = "";
  private readonly pendingTaskHookContexts: LlmMessage[] = [];
  private taskNotificationsStore: import("./background-tasks.js").BackgroundTaskNotification[] = [];
  // Notification writes must settle before the host releases its session lease.
  private readonly taskNotificationWrites = new Set<Promise<boolean>>();
  private foregroundGeneration = 0;
  private foregroundAbortController = new AbortController();
  private harness?: HarnessTurn<ToolRequest>;
  private directTurn?: { controller: AbortController; cancel: () => void };
  private readonly managedSessionTaskCalls = new WeakMap<object, ManagedCall>();
  private shuttingDown = false;
  private stateChangeVersionStore = 0;
  private readonly stateChangeWaiters = new Set<() => void>();
  private approvalContinuationContextStore:
    | ApprovalContinuationRuntime<Config, State, ToolRequest>
    | undefined;
  private turnMachineContextStore: TurnMachineRuntime<Config, State, ToolRequest> | undefined;
  private backgroundToolsContextStore:
    | BackgroundToolsRuntime<Config, State, ToolRequest>
    | undefined;
  private streamingContextStore: StreamingRuntime<Config, State, ToolRequest> | undefined;
  private foregroundCompactionContextStore:
    | ForegroundCompactionRuntime<Config, State, ToolRequest>
    | undefined;
  private manualToolsContextStore: ManualToolsRuntime<Config, State, ToolRequest> | undefined;
  private contextRuntimeStore: ContextRuntime<Config, State, ToolRequest> | undefined;
  private toolExecutionContextStore: ToolExecutionRuntime<Config, State, ToolRequest> | undefined;

  constructor(
    options: AgentRuntimeOptions<Config, State, ToolRequest>,
    initialHistory: LlmMessage[] = [],
  ) {
    this.baseToolExecutor = options.toolExecutor;
    this.options = this.configureOptions(options);
    this.historyStore = cloneHistory(initialHistory);
    this.requestTraceStore = [];
    this.eventQueueStore = [];
    this.pendingImagePathsStore = [];
    this.pendingMcpResourcesStore = [];
    this.pendingMcpAppContextsStore = new Map();
    this.childSessionsStore = [];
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
    this.backgroundCompaction.cancel();
    this.foregroundInputTokens = undefined;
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

  private async prepareTaskNotificationState(state: State): Promise<State> {
    const generation = this.foregroundGeneration;
    const changed = await this.deliverTaskNotifications();
    if (generation !== this.foregroundGeneration) {
      throw new Error("The foreground turn stopped before model dispatch.");
    }
    if (!changed) return state;
    return buildToolContinuationStateFromHistory(
      this.options,
      this.historyStore,
      this.pendingUserTurnStore ?? this.lastSubmittedUserInputStore,
    );
  }

  private deliverTaskNotifications(restored = false): Promise<boolean> {
    if (this.shuttingDown) return Promise.reject(new Error("Runtime is shutting down."));
    const operation = this.writeTaskNotifications(restored);
    this.taskNotificationWrites.add(operation);
    return operation.finally(() => this.taskNotificationWrites.delete(operation));
  }

  private async writeTaskNotifications(restored: boolean): Promise<boolean> {
    const tasks = this.options.backgroundTasks;
    if (
      !tasks ||
      hasUnansweredAssistantToolCalls(this.historyStore) ||
      this.approvals.pendingApproval ||
      this.approvals.pendingQuestions
    )
      return false;
    const notifications = tasks.manager.pendingNotifications(tasks.scope);
    const contexts = this.pendingTaskHookContexts.splice(0);
    if (notifications.length === 0 && contexts.length === 0) return false;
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
        this.historyStore.push({
          role: "user",
          content: [{ type: "text", text: content, source: "harness" }],
        });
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
    return true;
  }

  async restoreBackgroundTaskNotifications(): Promise<void> {
    const tasks = this.options.backgroundTasks;
    if (!tasks) return;
    if (this.isBusy()) throw new Error("Task recovery requires an idle session.");
    await tasks.manager.restore();
    this.restoreLastUserInput();
    await this.deliverTaskNotifications(true);
  }

  backgroundTaskRecords(): import("./background-tasks.js").BackgroundTaskRecord[] {
    return this.options.backgroundTasks?.manager.records() ?? [];
  }

  backgroundTaskNotifications(): import("./background-tasks.js").BackgroundTaskNotification[] {
    return structuredClone(this.taskNotificationsStore);
  }

  async settlePendingTaskNotifications(): Promise<void> {
    const settled = await Promise.allSettled(this.taskNotificationWrites);
    const failures = settled.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (failures.length) {
      throw new AggregateError(failures, "Background task notification persistence failed.");
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.backgroundCompaction.cancel();
    this.abort();
    await this.waitForHarnessStop();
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
    this.notifyStateChange();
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

  private takeThreadMessages?: () => ThreadMessage[];

  setThreadMessageSource(take: () => ThreadMessage[]): void {
    this.takeThreadMessages = take;
  }

  async prepareThreadMessage(text: string, senderThreadId: string): Promise<ThreadMessage> {
    const hook = await runSubmitPromptHook(this.options, text);
    if (hook.denied)
      throw new Error(hook.userMessage ?? hook.agentMessage ?? "Prompt denied by hook.");
    return { text, senderThreadId, additionalContexts: hook.additionalContexts };
  }

  private subagentHookInput(task: SubagentHookTask) {
    const context = resolveHookSessionContext(this.options);
    return {
      ...context,
      workspaceRoot: task.workspaceRoot ?? context.workspaceRoot,
      subagentSessionId: task.subagentSessionId,
      subagentType: task.subagentType,
      task: task.task,
    };
  }

  async runSubagentStartHook(task: SubagentHookTask): Promise<void> {
    const runner = resolveHookRunner(this.options);
    if (!runner) return;
    const result = await runner.runSubagentStart(this.subagentHookInput(task));
    appendHookAdditionalContexts(
      (role, content) => this.recordContextMessage(role, content),
      result.additionalContexts,
    );
    throwIfHookDenied("subagentStart", result);
  }

  async runSubagentEndHook(
    task: SubagentHookTask &
      Pick<SubagentEndHookInput, "status"> &
      Partial<Pick<SubagentEndHookInput, "summary" | "modifiedFiles">>,
  ): Promise<void> {
    const runner = resolveHookRunner(this.options);
    if (!runner) return;
    const result = await runner.runSubagentEnd({
      ...this.subagentHookInput(task),
      status: task.status,
      summary: task.summary,
      modifiedFiles: task.modifiedFiles,
    });
    // Only explicit hook context belongs in the parent. Follow-ups must use thread messaging.
    appendHookAdditionalContexts(
      (role, content) => this.recordContextMessage(role, content),
      result.additionalContexts,
    );
  }

  private drainRuntimeDeferredGuidances(): DeferredUserGuidance[] {
    const deferred = this.codeMode.drainDeferredGuidances();
    if (!hasUnansweredAssistantToolCalls(this.historyStore)) {
      for (const message of this.takeThreadMessages?.() ?? []) {
        deferred.push({
          userMessage: message.text,
          additionalContexts: message.additionalContexts,
          contentForLlm: formatUserMessageContentForLlm(
            message.text,
            [],
            [],
            message.senderThreadId,
          ),
        });
      }
    }
    return deferred;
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

  childSessionArchives(): readonly RuntimeSubagentSessionArchiveEntry[] {
    return this.childSessionsStore.map((entry) => ({
      summary: { ...entry.summary },
      ...(entry.backgroundTaskNotifications
        ? { backgroundTaskNotifications: structuredClone(entry.backgroundTaskNotifications) }
        : {}),
      ...(entry.externalSenders ? { externalSenders: structuredClone(entry.externalSenders) } : {}),
      llmHistory: structuredClone(entry.llmHistory),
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
      ...(entry.externalSenders ? { externalSenders: structuredClone(entry.externalSenders) } : {}),
      llmHistory: structuredClone(entry.llmHistory),
    };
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

  takeCompletedManualForegroundCompactionResult():
    | RuntimeManualForegroundCompactionResult
    | undefined {
    const result = this.completedManualForegroundCompactionResultStore;
    this.completedManualForegroundCompactionResultStore = undefined;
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
      this.harness?.pending !== undefined ||
      this.approvals.pendingApproval !== undefined ||
      this.approvals.pendingManualApproval !== undefined
    );
  }

  hasPendingQuestions(): boolean {
    return this.approvals.pendingQuestions !== undefined;
  }

  currentPendingApproval(requestId?: string): RuntimePendingApproval<ToolRequest> | undefined {
    const external = this.harness?.pending;
    if (external && (requestId === undefined || requestId === external.requestId)) return external;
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

    return undefined;
  }

  readOutstandingToolTurnFlags(): {
    hasPendingApproval: boolean;
    hasPendingContinuation: boolean;
    hasPendingQuestions: boolean;
    deferredBgCount: number;
  } {
    const hasFormalPendingApproval =
      this.harness?.pending !== undefined ||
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
      this.harness !== undefined ||
      this.directTurn !== undefined ||
      this.inFlightSynchronousToolExecutionsStore > 0 ||
      this.inFlightApprovalContinuations.size > 0 ||
      this.streaming.pendingRound !== undefined ||
      this.pendingToolAgentRound !== undefined ||
      this.pendingToolCallContinuation !== undefined ||
      this.backgroundTools.isActive() ||
      this.backgroundTools.deferredExecutions.length > 0 ||
      this.pendingForegroundCompaction !== undefined ||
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

    if (this.harness) {
      this.harness.controller.abort();
      this.harness.finish();
      return;
    }
    this.directTurn?.cancel();
    this.options.toolExecutor.abortRunningShell?.();
    if (this.options.backgroundTasks) {
      const answeredToolCallIds = new Set<string>();
      for (const message of this.historyStore) {
        if (message.role === "tool" && message.toolCallId !== undefined) {
          answeredToolCallIds.add(message.toolCallId);
        }
      }
      const originalLength = this.historyStore.length;
      for (let index = 0; index < originalLength; index += 1) {
        const message = this.historyStore[index]!;
        if (message.role !== "assistant" || !message.toolCalls?.length) continue;
        for (const call of message.toolCalls) {
          if (!answeredToolCallIds.has(call.id)) {
            answeredToolCallIds.add(call.id);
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
    this.notifyStateChange();
  }

  hasPendingManualApproval(): boolean {
    return this.approvals.pendingManualApproval !== undefined;
  }

  replaceHistory(history: LlmMessage[], options: { retainBackgroundHistory?: boolean } = {}): void {
    this.backgroundCompaction.cancel();
    this.foregroundInputTokens = undefined;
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
    this.childSessionsStore = [];
    this.options.nestedAgentsTracker?.resetForCompaction();
    this.restoreLastUserInput();
    this.notifyStateChange();
  }

  replaceFromArchive(archive: ChatArchive): void {
    this.taskNotificationsStore = [
      ...new Map(
        [...(archive.backgroundTaskNotifications ?? []), ...this.taskNotificationsStore].map(
          (entry) => [entry.task.terminalEventId, structuredClone(entry)],
        ),
      ).values(),
    ];
    this.backgroundCompaction.cancel();
    this.foregroundInputTokens = undefined;
    this.historyStore = this.mergeRetainedTaskMessages(
      repairMissingToolResultsInHistory(
        archive.llmHistory.map((message) => normalizeStoredLlmMessage(message)),
      ),
    );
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
      ...(entry.externalSenders ? { externalSenders: entry.externalSenders } : {}),
      llmHistory: entry.llmHistory.map((message) => normalizeStoredLlmMessage(message)),
    }));
    this.options.nestedAgentsTracker?.restoreState(archive.nestedAgentsSeen ?? {});
    this.restoreLastUserInput();
    this.notifyStateChange();
  }

  private mergeRetainedTaskMessages(history: LlmMessage[]): LlmMessage[] {
    if (this.historyStore.length === 0) return history;
    const markers = new Set<string>();
    const multiline: string[] = [];
    for (const { terminalEventId } of this.backgroundTaskRecords()) {
      if (!terminalEventId) continue;
      // A custom store can supply an event ID that spans more than one line.
      if (terminalEventId.includes("\n")) multiline.push(`\ntask_event_id: ${terminalEventId}\n`);
      else markers.add(`\ntask_event_id: ${terminalEventId}`);
    }
    if (markers.size === 0 && multiline.length === 0) return history;

    const matches = (text: string): boolean => {
      if (!text.includes("\ntask_event_id: ")) return false;
      // Adjacent markers can share a newline. Keep the delimiter for the next match.
      for (const match of text.matchAll(/\ntask_event_id: [^\n]+(?=\n)/gu)) {
        if (markers.has(match[0])) return true;
      }
      return multiline.some((marker) => text.includes(marker));
    };

    let retained: Set<string> | undefined;
    for (const message of this.historyStore) {
      if (message.role !== "user") continue;
      const content = llmMessageTextContent(message.content);
      if (!matches(content)) continue;
      if (!retained) {
        retained = new Set();
        for (const entry of history) {
          if (entry.role === "user") retained.add(llmMessageTextContent(entry.content));
        }
      }
      if (retained.has(content)) continue;
      retained.add(content);
      history.push({ role: "user", content: cloneLlmMessageContent(message.content) });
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
        ...(entry.externalSenders ? { externalSenders: entry.externalSenders } : {}),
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
    if (this.options.harnessTurn) {
      this.startHarnessTurn(
        started.state,
        this.options.harnessTurn,
        this.historyStore.at(-1)?.role !== "user",
      );
    } else {
      this.startToolAgentRoundAsync(started.state, started.userTurn, started.turn);
    }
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
    if (this.options.harnessTurn) {
      this.startHarnessTurn(
        started.state,
        this.options.harnessTurn,
        this.historyStore.at(-1)?.role !== "user",
      );
    } else {
      await this.startStreamingRound(started.state, started.userTurn, started.turn, true);
    }
    return started.notice;
  }

  async runForegroundCompaction(): Promise<RuntimeCompactionRecord> {
    await this.startManualForegroundCompaction();
    const result = await this.waitForCompletedManualForegroundCompactionResult();
    if (result.kind === "failed") {
      throw new Error(result.error);
    }

    return result.result;
  }

  async startManualForegroundCompaction(): Promise<void> {
    if (this.options.harnessTurn)
      throw new Error("This agent manages its own context and does not support manual compaction.");
    if (this.isBusy()) {
      throw new Error("Wait for the current operation to finish before compacting.");
    }

    this.completedManualForegroundCompactionResultStore = undefined;
    this.emitEvent({
      kind: "begin-assistant-response",
      auxKind: "compacting",
      origin: "manual-compaction",
    });
    this.backgroundCompaction.cancel();
    this.foregroundInputTokens = undefined;
    this.startManualForegroundCompactionAsync();
  }

  private readonly backgroundCompaction = new BackgroundCompaction();
  private foregroundInputTokens: number | undefined;

  // Consume each measurement once. Replaying stale usage after replacing the
  // history would start another compaction before the first post-summary turn.
  private prepareCompaction(state: State, input: string, turn: RuntimeTurnContext<ToolRequest>) {
    if (turn.emptyAssistantRetry) return { state, foreground: false };
    const tokens = this.foregroundInputTokens;
    this.foregroundInputTokens = undefined;
    const runtime = this.createForegroundCompactionContext();
    if (this.backgroundCompaction.applyReady(runtime, turn))
      return { state: rebuildAfterCompaction(runtime, state, input, turn), foreground: false };
    const foreground = shouldStartForegroundCompaction(tokens, this.options.contextLength);
    if (!foreground) this.backgroundCompaction.start(runtime, tokens, turn);
    return { state, foreground };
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

    this.completedTurnResultStore = undefined;
    try {
      const images = [...(explicitImages.length ? explicitImages : this.pendingImagePathsStore)];
      const state = await this.prepareSubmittedUserTurn(
        userInput,
        explicitImages,
        explicitWorkspaceFiles,
        activeSkillsForTurn,
      );
      if (this.options.harnessTurn) {
        this.startHarnessTurn(state, this.options.harnessTurn);
        return;
      }
      if (this.options.directToolTurn) {
        this.startDirectToolTurn(
          state,
          this.options.directToolTurn({
            content: this.historyStore.at(-1)!.content,
            input: userInput,
            images,
            files: explicitWorkspaceFiles,
          }),
        );
        return;
      }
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
    threadMessage?: ThreadMessage,
  ): Promise<void> {
    if (this.isBusy()) {
      throw new Error("A response or approval is already being processed; please wait.");
    }

    this.completedTurnResultStore = undefined;
    try {
      const images = [...(explicitImages.length ? explicitImages : this.pendingImagePathsStore)];
      const state = await this.prepareSubmittedUserTurn(
        userInput,
        explicitImages,
        explicitWorkspaceFiles,
        activeSkillsForTurn,
        threadMessage,
      );
      if (this.options.harnessTurn) {
        this.startHarnessTurn(state, this.options.harnessTurn);
        return;
      }
      if (this.options.directToolTurn) {
        this.startDirectToolTurn(
          state,
          this.options.directToolTurn({
            content: this.historyStore.at(-1)!.content,
            input: userInput,
            images: threadMessage ? [] : images,
            files: threadMessage ? [] : explicitWorkspaceFiles,
          }),
        );
        return;
      }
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
    if (this.options.harnessTurn) {
      this.startHarnessTurn(state, this.options.harnessTurn, true);
      return;
    }
    await this.startStreamingRound(
      state,
      pendingUserText,
      createTurnContext<ToolRequest>(),
      "continuation",
    );
  }

  hasPendingBackgroundTaskNotifications(): boolean {
    const tasks = this.options.backgroundTasks;
    return Boolean(tasks && tasks.manager.hasPendingNotifications(tasks.scope));
  }

  /** Returns true only when delivery started a new assistant turn. */
  async resumeBackgroundTaskNotifications(
    options: { deliverOnly?: boolean } = {},
  ): Promise<boolean> {
    if (
      this.isBusy() ||
      this.taskNotificationWrites.size > 0 ||
      this.hasPendingApproval() ||
      this.hasPendingQuestions() ||
      hasUnansweredAssistantToolCalls(this.historyStore) ||
      !this.hasPendingBackgroundTaskNotifications()
    )
      return false;
    if (options.deliverOnly || this.options.directToolTurn || this.options.harnessTurn) {
      // A task can outlive its chat binding. Keep its notice durable without a model call.
      await this.deliverTaskNotifications();
      return false;
    }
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
    await this.pollPendingForegroundCompaction();
    await this.pollPendingBackgroundToolExecution();
    if (this.options.backgroundTasks) {
      await this.options.backgroundTasks.manager.checkpoint();
      if (
        options.allowBackgroundWakeup !== false &&
        !this.isBusy() &&
        !this.completedTurnResultStore &&
        !hasUnansweredAssistantToolCalls(this.historyStore) &&
        this.options.backgroundTasks.manager.hasPendingNotifications(
          this.options.backgroundTasks.scope,
        )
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
    const result = await resumePendingApprovalInternal(this.createTurnMachineContext(), decision);
    this.scheduleBackgroundCompaction(result);
    return result;
  }

  async continuePendingApproval(
    decision: RuntimeApprovalDecision,
    requestId?: string,
  ): Promise<void> {
    if (this.harness?.pending && (!requestId || this.harness.pending.requestId === requestId)) {
      this.harness.reply(decision, requestId);
      return;
    }
    if (
      this.approvals.pendingManualApproval &&
      (requestId === undefined || this.approvals.pendingManualApproval.requestId === requestId)
    ) {
      // Only guard `allow` so `guidance` can call startUserTurn() (which requires !isBusy()) and `deny` stays idle.
      const manualToken = decision.kind === "allow" ? {} : undefined;
      if (manualToken) {
        this.inFlightApprovalContinuations.add(manualToken);
      }
      try {
        const result = await this.continuePendingManualToolApproval(decision, requestId);
        if (result.kind === "completed") {
          this.backgroundTools.completedManualResult = result;
          this.notifyStateChange();
        }
        return;
      } finally {
        if (manualToken) {
          this.inFlightApprovalContinuations.delete(manualToken);
          this.notifyStateChange();
        }
      }
    }
    const pending = this.approvals.pendingApproval;
    if (!pending || (requestId !== undefined && pending.requestId !== requestId)) {
      throw new Error(
        requestId !== undefined
          ? "This approval is no longer pending. Refresh the pending request."
          : "There is no pending tool call to confirm.",
      );
    }

    const continuationToken = {};
    this.inFlightApprovalContinuations.add(continuationToken);
    try {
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
    } finally {
      this.inFlightApprovalContinuations.delete(continuationToken);
      this.notifyStateChange();
    }
  }

  private pumpApprovalQueues(): void {
    this.approvals.pumpEarlyQueue({
      emitEvent: (event) => this.emitEvent(event),
      resolveTurnToolState: (turn, fallback) => this.resolveTurnToolState(turn, fallback),
    });
    this.promoteNextCodeModeApproval();
    this.notifyStateChange();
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
    return (this.approvalContinuationContextStore ??=
      AgentRuntime.buildApprovalContinuationContext(this));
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
      startStreamingRound: (state, pendingUserInput, turn, emitBeginResponse) =>
        runtime.startStreamingRound(state, pendingUserInput, turn, emitBeginResponse),
      startToolAgentRoundAsync: (state, pendingUserInput, turn) =>
        runtime.startToolAgentRoundAsync(state, pendingUserInput, turn),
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
      throw new Error(
        requestId !== undefined
          ? "This question form is no longer pending. Refresh the pending request."
          : "There is no pending question form to answer.",
      );
    }

    const pending = this.approvals.pendingQuestions;
    this.approvals.pendingQuestions = undefined;
    pending.resolveCodeModeQuestions(result);
    this.promoteNextCodeModeQuestions();
    this.notifyStateChange();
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
    return (this.turnMachineContextStore ??= AgentRuntime.buildTurnMachineContext(this));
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
        runtime.notifyStateChange();
      },
      appendTrace: (trace, turn) => runtime.appendTrace(trace, turn),
      clearStreamingUiState: () => runtime.clearStreamingUiState(),
      completeTurn: (result) => runtime.completeTurn(result),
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
      prepareCompaction: (state, input, turn) => runtime.prepareCompaction(state, input, turn),
      startForegroundCompactionAsync: (input) => runtime.startForegroundCompactionAsync(input),
      startStreamingRound: (state, pendingUserInput, turn, emitBeginResponse) =>
        runtime.startStreamingRound(state, pendingUserInput, turn, emitBeginResponse),
      queuePendingToolCallContinuation: (input) => runtime.queuePendingToolCallContinuation(input),
      takeCompletedTurnResult: () => runtime.takeCompletedTurnResult(),
      isBusy: () => runtime.isBusy(),
      poll: () => runtime.poll(),
      notifyStateChange: () => runtime.notifyStateChange(),
      stateChangeVersion: () => runtime.stateChangeVersionStore,
      waitForStateChange: (observedVersion) => runtime.waitForStateChange(observedVersion),
    };
  }

  private createBackgroundToolsContext(): BackgroundToolsRuntime<Config, State, ToolRequest> {
    return (this.backgroundToolsContextStore ??= AgentRuntime.buildBackgroundToolsContext(this));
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
        runtime.notifyStateChange();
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
        runtime.notifyStateChange();
      },
      emitEvent: (event) => runtime.emitEvent(event),
      recordContextMessage: (role, content) => runtime.recordContextMessage(role, content),
      startToolAgentRoundAsync: (state, pendingUserInput, turn) =>
        runtime.startToolAgentRoundAsync(state, pendingUserInput, turn),
      startStreamingRound: (state, pendingUserInput, turn, emitBeginResponse) =>
        runtime.startStreamingRound(state, pendingUserInput, turn, emitBeginResponse),
      queuePendingToolCallContinuation: (input) => runtime.queuePendingToolCallContinuation(input),
      processToolCallsAsync: (input) => runtime.processToolCallsAsync(input),
      readOutstandingToolTurnFlags: () => runtime.readOutstandingToolTurnFlags(),
      advanceTurnToolState: (turn, state) => runtime.advanceTurnToolState(turn, state),
      resolveTurnToolState: (turn, fallback) => runtime.resolveTurnToolState(turn, fallback),
      takeCodeModeNestedAgentsNotifications: (toolCallId) =>
        runtime.takeCodeModeNestedAgentsNotifications(toolCallId),
      notifyStateChange: () => runtime.notifyStateChange(),
    };
  }

  private createStreamingContext(): StreamingRuntime<Config, State, ToolRequest> {
    return (this.streamingContextStore ??= AgentRuntime.buildStreamingContext(this));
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
        runtime.notifyStateChange();
      },
      get pendingToolAgentRound() {
        return runtime.pendingToolAgentRound;
      },
      set pendingToolAgentRound(value) {
        runtime.pendingToolAgentRound = value;
        runtime.notifyStateChange();
      },
      get pendingBackgroundToolExecution() {
        return runtime.backgroundTools.pendingExecution;
      },
      set pendingBackgroundToolExecution(value) {
        runtime.backgroundTools.pendingExecution = value;
        runtime.notifyStateChange();
      },
      get pendingForegroundCompaction() {
        return runtime.pendingForegroundCompaction;
      },
      set pendingForegroundCompaction(value) {
        runtime.pendingForegroundCompaction = value;
        runtime.notifyStateChange();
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
      prepareCompaction: (state, input, turn) => runtime.prepareCompaction(state, input, turn),
      startForegroundCompactionAsync: (input) => runtime.startForegroundCompactionAsync(input),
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
      notifyStateChange: () => runtime.notifyStateChange(),
    };
  }

  private createForegroundCompactionContext(): ForegroundCompactionRuntime<
    Config,
    State,
    ToolRequest
  > {
    return (this.foregroundCompactionContextStore ??=
      AgentRuntime.buildForegroundCompactionContext(this));
  }

  private static buildForegroundCompactionContext<Config, State, ToolRequest>(
    runtime: AgentRuntime<Config, State, ToolRequest>,
  ): ForegroundCompactionRuntime<Config, State, ToolRequest> {
    return {
      background: runtime.backgroundCompaction,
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
      get pendingForegroundCompaction() {
        return runtime.pendingForegroundCompaction;
      },
      set pendingForegroundCompaction(value) {
        runtime.pendingForegroundCompaction = value;
        runtime.notifyStateChange();
      },
      get completedManualForegroundCompactionResultStore() {
        return runtime.completedManualForegroundCompactionResultStore;
      },
      set completedManualForegroundCompactionResultStore(value) {
        runtime.completedManualForegroundCompactionResultStore = value;
        runtime.notifyStateChange();
      },
      emitEvent: (event) => runtime.emitEvent(event),
      completeTurn: (result) => runtime.completeTurn(result),
      startToolAgentRoundAsync: (state, pendingUserInput, turn) =>
        runtime.startToolAgentRoundAsync(state, pendingUserInput, turn),
      startStreamingRound: (state, pendingUserInput, turn, emitBeginResponse) =>
        runtime.startStreamingRound(state, pendingUserInput, turn, emitBeginResponse),
      takeCompletedManualForegroundCompactionResult: () =>
        runtime.takeCompletedManualForegroundCompactionResult(),
      isBusy: () => runtime.isBusy(),
      poll: () => runtime.poll(),
      notifyStateChange: () => runtime.notifyStateChange(),
      stateChangeVersion: () => runtime.stateChangeVersionStore,
      waitForStateChange: (observedVersion) => runtime.waitForStateChange(observedVersion),
      syncSessionTranscriptFromHistory: (history) =>
        runtime.syncSessionTranscriptFromHistory(history),
    };
  }

  private createManualToolsContext(): ManualToolsRuntime<Config, State, ToolRequest> {
    return (this.manualToolsContextStore ??= AgentRuntime.buildManualToolsContext(this));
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
        runtime.notifyStateChange();
      },
      get completedManualToolCommandResultStore() {
        return runtime.backgroundTools.completedManualResult;
      },
      set completedManualToolCommandResultStore(value) {
        runtime.backgroundTools.completedManualResult = value;
        runtime.notifyStateChange();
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
      stateChangeVersion: () => runtime.stateChangeVersionStore,
      waitForStateChange: (observedVersion) => runtime.waitForStateChange(observedVersion),
    };
  }

  private createContextRuntime(): ContextRuntime<Config, State, ToolRequest> {
    return (this.contextRuntimeStore ??= AgentRuntime.buildContextRuntime(this));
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
      stagePendingDraft: (explicitImages) => runtime.stagePendingDraft(explicitImages),
      recordContextMessage: (role, content) => runtime.recordContextMessage(role, content),
    };
  }

  private createToolExecutionContext(): ToolExecutionRuntime<Config, State, ToolRequest> {
    return (this.toolExecutionContextStore ??= AgentRuntime.buildToolExecutionContext(this));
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
  ): void {
    startToolAgentRoundAsyncInternal(
      this.createTurnMachineContext(),
      state,
      pendingUserInput,
      turn,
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
    this.notifyStateChange();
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

  private startForegroundCompactionAsync(
    input: StartForegroundCompactionOptions<State, ToolRequest>,
  ): void {
    this.foregroundInputTokens = undefined;
    startForegroundCompactionAsyncInternal(this.createForegroundCompactionContext(), input);
  }

  private startManualForegroundCompactionAsync(): void {
    startManualForegroundCompactionAsyncInternal(this.createForegroundCompactionContext());
  }

  private async pollPendingForegroundCompaction(): Promise<void> {
    return pollPendingForegroundCompactionInternal(this.createForegroundCompactionContext());
  }

  private completeTurn(result: RuntimeTurnResult<State, ToolRequest>): void {
    this.storeCompletedTurnResult(result);
    this.emitSyncTurnResultEvents(result);
  }

  private storeCompletedTurnResult(result: RuntimeTurnResult<State, ToolRequest>): void {
    // Failed turns terminate foreground work too; detached tasks remain session-owned.
    if (result.kind === "failed") {
      this.abort();
      this.pendingUserTurnStore = undefined;
    }
    this.completedTurnResultStore = result;
    this.notifyStateChange();
    this.scheduleBackgroundCompaction(result, this.syncSessionTranscriptFromHistory());
  }

  private scheduleBackgroundCompaction(
    result: RuntimeTurnResult<State, ToolRequest>,
    transcript?: Promise<string | undefined>,
  ): void {
    if (
      result.kind === "completed" &&
      this.foregroundInputTokens !== undefined &&
      !this.shuttingDown &&
      !shouldStartForegroundCompaction(this.foregroundInputTokens, this.options.contextLength)
    ) {
      this.backgroundCompaction.start(
        this.createForegroundCompactionContext(),
        this.foregroundInputTokens,
        undefined,
        transcript,
      );
      this.foregroundInputTokens = undefined;
    }
  }

  async waitForCompletedTurnResult(): Promise<RuntimeTurnResult<State, ToolRequest>> {
    return waitForCompletedTurnResultInternal(this.createTurnMachineContext());
  }

  waitForHarnessStop(): Promise<void> | undefined {
    return this.harness?.settled.promise;
  }

  private startHarnessTurn(
    state: State,
    driver: NonNullable<AgentRuntimeOptions<Config, State, ToolRequest>["harnessTurn"]>,
    continuation = false,
  ) {
    const turn: HarnessTurn<ToolRequest> = new HarnessTurn<ToolRequest>(
      this.historyStore,
      (event) => {
        if (this.harness !== turn) return;
        if (event.kind === "assistant-chunk") this.streaming.pendingAssistantText += event.text;
        if (event.kind === "update-pending-assistant-thinking")
          this.streaming.thinkingText = event.text;
        if (event.kind === "assistant-thinking-segment-finalized") this.streaming.thinkingText = "";
        this.emitEvent(event);
      },
      {
        options: this.options,
      },
      (input) =>
        this.createCodeModeRuntimeHost().requestInteractiveQuestions({
          ...input,
          argumentsJson: JSON.stringify(input.request),
          signal: turn.controller.signal,
        }),
    );
    this.harness = turn;
    this.emitEvent({
      kind: "begin-assistant-response",
      harnessHistoryStart: this.historyStore.length,
      ...(continuation ? { origin: "continuation" } : {}),
    });
    const finish = (
      result?: { checkpoint?: import("./ports.js").JsonObject; suggestion?: string | null },
      error?: string,
    ) => {
      try {
        if (this.harness !== turn) return;
        const cancelled = turn.controller.signal.aborted;
        this.approvals.clearCodeModeQuestions();
        turn.finish(cancelled ? undefined : result?.checkpoint);
        delete this.harness;
        this.pendingUserTurnStore = undefined;
        this.streaming.pendingAssistantText = "";
        this.streaming.thinkingText = "";
        this.emitEvent({
          kind:
            turn.text || turn.executions.length
              ? "assistant-response-completed"
              : "remove-pending-assistant",
        });
        if (cancelled) {
          this.notifyStateChange();
          void this.syncSessionTranscriptFromHistory();
          return;
        }
        const base = { state, toolExecutions: turn.executions, requestTrace: [], compactions: [] };
        this.storeCompletedTurnResult(
          error !== undefined
            ? { kind: "failed", error, ...base }
            : {
                kind: "completed",
                assistantText: turn.text,
                suggestion: result?.suggestion ?? null,
                ...base,
              },
        );
      } finally {
        turn.settled.resolve();
      }
    };
    void turn.run(driver, continuation).then(
      (result) => finish(result),
      (error) => finish(undefined, renderError(error)),
    );
  }

  /** Keep long operations outside the session lock. Cancellation closes the tool pair
   * immediately, and a late response cannot complete a later turn. */
  private startDirectToolTurn(state: State, operation: DirectToolTurn<ToolRequest>): void {
    const toolCallId = randomUUID();
    const { name: toolName, argumentsJson, request } = operation;
    const controller = new AbortController();
    const event = { toolCallId, toolName, request };
    this.historyStore.push({
      role: "assistant",
      content: [],
      toolCalls: [{ id: toolCallId, name: toolName, argumentsJson }],
    });
    const finish = (output: ToolExecutionOutput, failed: boolean) => {
      if (this.directTurn?.controller !== controller) return;
      delete this.directTurn;
      this.pendingUserTurnStore = undefined;
      const execution = buildRuntimeToolExecution({ ...event, output, failed });
      this.historyStore.push({
        role: "tool",
        toolCallId,
        content: createLlmMessageContentFromText(output.summaryText),
      });
      this.emitEvent({ kind: "tool-execution-finished", execution });
      if (controller.signal.aborted) return;
      const turn = { state, toolExecutions: [execution], requestTrace: [], compactions: [] };
      this.storeCompletedTurnResult(
        failed
          ? { kind: "failed", error: output.summaryText, ...turn }
          : { kind: "completed", assistantText: "", ...turn },
      );
      this.emitEvent({ kind: "assistant-response-completed" });
    };
    this.directTurn = {
      controller,
      cancel: () => {
        controller.abort();
        finish(createToolExecutionTextOutput("Generation cancelled."), true);
      },
    };
    this.emitEvent({ kind: "tool-call-started", ...event });
    void Promise.resolve()
      .then(() => operation.execute(controller.signal))
      .then(
        (output) => finish(output, output.execution?.failed === true),
        (error) => finish(createToolExecutionTextOutput(renderError(error)), true),
      );
  }

  private async prepareSubmittedUserTurn(
    userInput: string,
    explicitImages: string[],
    explicitWorkspaceFiles: PendingWorkspaceFile[] = [],
    activeSkillsForTurn: ToolAgentActiveSkill[] = [],
    threadMessage?: ThreadMessage,
    commitMcpPrompt?: () => void,
  ): Promise<State> {
    this.codeMode.clearPerTurnCaches();
    const state = await prepareSubmittedUserTurnInternal(
      this.createContextRuntime(),
      userInput,
      explicitImages,
      explicitWorkspaceFiles,
      activeSkillsForTurn,
      threadMessage,
      commitMcpPrompt,
    );
    this.lastSubmittedUserInputStore = userInput;
    return state;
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
    this.notifyStateChange();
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
    turn: RuntimeTurnContext<ToolRequest>;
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

    const turn = createTurnContext<ToolRequest>();
    const commitMcpPrompt = () => {
      this.historyStore = repairMissingToolResultsInHistory(this.historyStore);
      turn.pendingMcpPromptStart = this.historyStore.length;
      this.historyStore.push(...promptMessages);
    };

    const trimmedUserMessage = userMessage?.trim();
    let userTurn: string;
    let state: State;
    if (trimmedUserMessage) {
      userTurn = trimmedUserMessage;
      state = await this.prepareSubmittedUserTurn(userTurn, [], [], [], undefined, commitMcpPrompt);
    } else {
      commitMcpPrompt();
      const promptUserMessage = [...promptMessages]
        .reverse()
        .find(
          (message) => message.role === "user" && llmMessageTextContent(message.content).trim(),
        );
      userTurn = promptUserMessage
        ? llmMessageTextContent(promptUserMessage.content)
        : `Continue based on the applied MCP prompt ${prompt}.`;
      this.pendingUserTurnStore = userTurn;
      // Keep the same trailing user message when rebuilding the request after compaction.
      if (!this.options.harnessTurn && promptMessages.at(-1)?.role !== "user") {
        this.historyStore.push({
          role: "user",
          content: [{ type: "text", text: userTurn, source: "harness" }],
        });
      }
      state = this.options.createToolAgentState(this.historyStore, userTurn);
    }

    this.completedTurnResultStore = undefined;
    return {
      notice: `Applied MCP prompt: ${server} / ${prompt} (${promptMessages.length} messages)`,
      state,
      userTurn,
      turn,
    };
  }

  private async startStreamingRound(
    state: State,
    pendingUserInput: string,
    turn: RuntimeTurnContext<ToolRequest>,
    emitBeginResponse: boolean | "continuation",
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

  private emitSyncTurnResultEvents(result: RuntimeTurnResult<State, ToolRequest>): void {
    if (result.kind === "completed") {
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
    if (event.kind === "history-compacted") this.backgroundCompaction.cancel();
    if (event.kind === "context-usage-updated")
      this.foregroundInputTokens = event.usage.inputTokens;
    this.eventQueueStore.push(event);
    this.notifyStateChange();
    this.options.onEvent?.(event);
  }

  private notifyStateChange(): void {
    this.stateChangeVersionStore += 1;
    if (this.stateChangeWaiters.size === 0) {
      return;
    }
    const waiters = [...this.stateChangeWaiters];
    this.stateChangeWaiters.clear();
    for (const resolve of waiters) {
      resolve();
    }
  }

  private hasImmediatePollWork(): boolean {
    const streaming = this.streaming.pendingRound;
    if (streaming) {
      if (hasPendingRawEvents(streaming)) {
        return true;
      }
      if (
        !streaming.completionHandled &&
        streaming.completion !== undefined &&
        streaming.streamConsumerFinished
      ) {
        return true;
      }
    }
    if (this.pendingToolCallContinuation !== undefined) {
      return true;
    }
    const round = this.pendingToolAgentRound;
    if (round && !round.completionHandled && round.completion !== undefined) {
      return true;
    }
    const compaction = this.pendingForegroundCompaction;
    if (compaction && (compaction.result !== undefined || compaction.failure !== undefined)) {
      return true;
    }
    const background = this.backgroundTools.pendingExecution;
    if (
      !streaming &&
      background &&
      background.output !== undefined &&
      background.failed !== undefined
    ) {
      return true;
    }
    return false;
  }

  private waitForStateChange(observedVersion: number): Promise<void> {
    if (
      this.stateChangeVersionStore !== observedVersion ||
      this.hasImmediatePollWork() ||
      !this.isBusy()
    ) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.stateChangeWaiters.add(resolve);
    });
  }

  private clearPendingNonStreamingState(): void {
    this.inFlightApprovalContinuations.clear();
    this.pendingToolAgentRound = undefined;
    this.pendingToolCallContinuation = undefined;
    this.backgroundTools.clearAll();
    this.backgroundTools.completedManualResult = undefined;
    this.pendingForegroundCompaction?.abortController?.abort();
    this.pendingForegroundCompaction = undefined;
    this.approvals.pendingQuestions = undefined;
    this.completedTurnResultStore = undefined;
    this.completedManualForegroundCompactionResultStore = undefined;
    this.notifyStateChange();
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

  private async waitForCompletedManualForegroundCompactionResult(): Promise<RuntimeManualForegroundCompactionResult> {
    return waitForCompletedManualForegroundCompactionResultInternal(
      this.createForegroundCompactionContext(),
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
      this.notifyStateChange();
    }
  }

  private async executeManagedCodeMode(
    request: ExecuteToolRequest,
    toolCallId: string,
    context?: SessionTaskContext,
    launchSnapshot?: {
      readonly options: AgentRuntimeOptions<Config, State, ToolRequest>;
      readonly baseToolExecutor: AgentRuntimeOptions<Config, State, ToolRequest>["toolExecutor"];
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
        }
      | undefined;
    let unsubscribeHandoff: (() => void) | undefined;
    if (context?.isBackground?.()) {
      pinned = launchSnapshot ?? {
        options: this.options,
        baseToolExecutor: this.baseToolExecutor,
      };
    } else if (context?.onBackgroundHandoff) {
      unsubscribeHandoff = context.onBackgroundHandoff(() => {
        pinned ??= {
          options: this.options,
          baseToolExecutor: this.baseToolExecutor,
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
      emitEvent: (event) => runtime.emitEvent(event),
      recordContextMessage: (role, content) => runtime.recordContextMessage(role, content),
      recordNestedAgentsNotifications: (outerToolCallId, notifications) =>
        runtime.recordNestedAgentsNotifications(outerToolCallId, notifications),
      pumpApprovalQueues: () => runtime.pumpApprovalQueues(),
    };
  }

  private stagePendingDraft(explicitImages: string[]) {
    const pendingImages = explicitImages.length ? undefined : this.pendingImagePathsStore;
    const pendingResources = this.pendingMcpResourcesStore;
    const images = [...(pendingImages ?? explicitImages)];
    const resources = [...pendingResources];
    const appContexts = [...this.pendingMcpAppContextsStore.values()];
    return {
      images,
      resources,
      appContexts,
      // New attachments or app updates can arrive while the host snapshots media.
      consumeAttachments: () => {
        if (this.pendingImagePathsStore === pendingImages) {
          this.pendingImagePathsStore = pendingImages.slice(images.length);
        }
        if (this.pendingMcpResourcesStore === pendingResources) {
          this.pendingMcpResourcesStore = pendingResources.slice(resources.length);
        }
      },
      consumeAppContexts: () => {
        for (const context of appContexts) {
          if (this.pendingMcpAppContextsStore.get(context.appId) === context) {
            this.pendingMcpAppContextsStore.delete(context.appId);
          }
        }
      },
    };
  }
}
