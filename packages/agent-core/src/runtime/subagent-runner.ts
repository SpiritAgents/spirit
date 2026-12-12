import type { CodeModeToolDescriptor } from "@spiritagent/code-mode";

import type { BackgroundTaskNotification } from "../background-tasks.js";
import { EXECUTE_TOOL_NAME } from "../code-mode-config.js";
import { buildExecuteHostToolDefinition } from "../code-mode.js";
import {
  appendHookAdditionalContexts,
  resolveHookRunner,
  resolveHookSessionContext,
} from "../hooks/index.js";
import { isJsonObject } from "../json-guards.js";
import type {
  AskQuestionsResult,
  LlmMessage,
  StoredLlmMessageArchiveEntry,
  SubagentRequest,
  ToolDefinition,
  ToolRequestExecutionMetadata,
} from "../ports.js";
import {
  cloneLlmMessageContent,
  cloneLlmProviderState,
  createLlmMessageContentFromText,
  createToolExecutionTextOutput,
  llmMessageTextContent,
} from "../ports.js";
import { buildSessionTranscriptMessages } from "../transcript.js";
import { renderError } from "./helpers.js";
import {
  waitForTaskDelay,
  type SessionTaskContext,
  type SessionTaskResult,
} from "./session-tasks.js";
import { buildParentSubagentToolResultText } from "./subagent-parent-tool-result.js";
import { scopeAgentRuntimeOptionsForSubagentWorkspace } from "./subagent-workspace-scope.js";
import { prependSubagentWorktreeMeta } from "./subagent-worktree-meta.js";
import type {
  AgentRuntimeOptions,
  PendingAssistantAux,
  RuntimeApprovalDecision,
  RuntimeEvent,
  RuntimePendingApproval,
  RuntimePendingQuestions,
  RuntimeSubagentSessionArchiveEntry,
  RuntimeTurnResult,
} from "./types.js";
import { formatUserMessageContentForLlm } from "./user-turn-timestamp.js";

export interface ManagedSubagentChildRuntime<State, ToolRequest> {
  backgroundTaskNotifications(): BackgroundTaskNotification[];
  history(): readonly LlmMessage[];
  pendingAssistantText(): string;
  thinkingText(): string;
  drainEvents(): RuntimeEvent<ToolRequest>[];
  pendingAuxState(): PendingAssistantAux | undefined;
  currentPendingApproval(requestId?: string): RuntimePendingApproval<ToolRequest> | undefined;
  currentPendingQuestions(requestId?: string): RuntimePendingQuestions<ToolRequest> | undefined;
  continuePendingApproval(decision: RuntimeApprovalDecision, requestId?: string): Promise<void>;
  continuePendingQuestions(result: AskQuestionsResult, requestId?: string): Promise<void>;
  startUserTurnStreaming(userInput: string): Promise<void>;
  poll(): Promise<void>;
  takeCompletedTurnResult(): RuntimeTurnResult<State, ToolRequest> | undefined;
  isBusy(): boolean;
  hasPendingApproval(): boolean;
  hasPendingQuestions(): boolean;
  abort(): void;
}

export interface ManagedSubagentEntry<State, ToolRequest> {
  parentToolCallId: string;
  childRecord: RuntimeSubagentSessionArchiveEntry;
  childRuntime: ManagedSubagentChildRuntime<State, ToolRequest>;
}

export interface SubagentRunnerRuntime<Config, State, ToolRequest> {
  readonly options: AgentRuntimeOptions<Config, State, ToolRequest>;
  readonly baseToolExecutor: AgentRuntimeOptions<Config, State, ToolRequest>["toolExecutor"];
  readonly baseLlmTransport: AgentRuntimeOptions<Config, State, ToolRequest>["llmTransport"];
  readonly runtimeDepthStore: number;
  readonly childSessionsStore: RuntimeSubagentSessionArchiveEntry[];
  readonly managedSubagents: Map<string, ManagedSubagentEntry<State, ToolRequest>>;
  completedTurnResultStore: RuntimeTurnResult<State, ToolRequest> | undefined;
  nextChildSessionId(): string;
  emitEvent(event: RuntimeEvent<ToolRequest>): void;
  recordContextMessage(role: "system" | "user" | "assistant", content: string): void;
  resolveSubagentTranscriptPath(subagentSessionId: string): string | undefined;
  createChildRuntimeInstance(
    options: AgentRuntimeOptions<Config, State, ToolRequest>,
    initialHistory: LlmMessage[],
    runtimeDepth: number,
  ): ManagedSubagentChildRuntime<State, ToolRequest>;
}

export function buildSubagentUserTurn(request: SubagentRequest): string {
  return request.prompt;
}

export function findPendingSubagentBySessionId<State, ToolRequest>(
  managedSubagents: Map<string, ManagedSubagentEntry<State, ToolRequest>>,
  sessionId: string,
): ManagedSubagentEntry<State, ToolRequest> | undefined {
  for (const pending of managedSubagents.values()) {
    if (pending.childRecord.summary.sessionId === sessionId) {
      return pending;
    }
  }
  return undefined;
}

export function findPendingSubagentWithApproval<State, ToolRequest>(
  managedSubagents: Map<string, ManagedSubagentEntry<State, ToolRequest>>,
  requestId?: string,
): ManagedSubagentEntry<State, ToolRequest> | undefined {
  for (const pending of managedSubagents.values()) {
    if (pending.childRuntime.currentPendingApproval(requestId)) {
      return pending;
    }
  }
  return undefined;
}

export function findPendingSubagentWithQuestions<State, ToolRequest>(
  managedSubagents: Map<string, ManagedSubagentEntry<State, ToolRequest>>,
  requestId?: string,
): ManagedSubagentEntry<State, ToolRequest> | undefined {
  for (const pending of managedSubagents.values()) {
    if (pending.childRuntime.currentPendingQuestions(requestId)) {
      return pending;
    }
  }
  return undefined;
}

export function refreshChildSessionRecord<State, ToolRequest>(
  record: RuntimeSubagentSessionArchiveEntry,
  childRuntime: ManagedSubagentChildRuntime<State, ToolRequest>,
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

export async function continuePendingSubagentApproval<Config, State, ToolRequest>(
  runtime: SubagentRunnerRuntime<Config, State, ToolRequest>,
  decision: RuntimeApprovalDecision,
  requestId?: string,
): Promise<void> {
  const pending = findPendingSubagentWithApproval(runtime.managedSubagents, requestId);
  if (!pending) {
    throw new Error(
      requestId !== undefined
        ? "This approval is no longer pending. Refresh the pending request."
        : "There is no pending tool call to confirm.",
    );
  }

  runtime.completedTurnResultStore = undefined;
  await pending.childRuntime.continuePendingApproval(decision, requestId);
  refreshChildSessionRecord(pending.childRecord, pending.childRuntime);
  pending.childRecord.summary.status = pending.childRuntime.currentPendingApproval()
    ? "blocked"
    : "running";
  if (pending.childRuntime.currentPendingApproval()) {
    pending.childRecord.summary.latestMessage = `Awaiting foreground approval: ${pending.childRuntime.currentPendingApproval()?.toolName}`;
  }
}

export async function executeManagedSubagent<Config, State, ToolRequest>(
  runtime: SubagentRunnerRuntime<Config, State, ToolRequest>,
  request: SubagentRequest,
  parentToolCallId: string,
  context: SessionTaskContext,
): Promise<SessionTaskResult> {
  if (runtime.runtimeDepthStore >= 1 && !request.sessionId) {
    throw new Error("Nested subagents are not supported.");
  }
  if (runtime.options.subagentSessionDelegate) {
    return runtime.options.subagentSessionDelegate.execute({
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
  const tasks = runtime.options.backgroundTasks;
  if (!tasks) throw new Error("Background task support is not configured.");
  const sessionId = runtime.nextChildSessionId();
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
  runtime.childSessionsStore.push(record);
  let childRuntime: ManagedSubagentChildRuntime<State, ToolRequest> | undefined;
  let workspaceRoot: string | undefined;
  let childExecutor = runtime.baseToolExecutor;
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
    const bootstrap = runtime.options.bootstrapSubagentWorkspace;
    if (request.worktree && !bootstrap)
      throw new Error("Worktree subagents are not supported on this host.");
    if (bootstrap) {
      const boot = await bootstrap({
        subagentSessionId: sessionId,
        task: request.prompt,
        worktree: request.worktree === true,
        parentWorkspaceRoot: resolveHookSessionContext(runtime.options).workspaceRoot ?? "",
        signal: context.signal,
      });
      if ("error" in boot) throw new Error(boot.error);
      rollbackBootstrap = boot.rollback;
      markWorkspaceStarted = boot.markStarted;
      disposeWorkspace = boot.dispose;
      workspaceRuntimeOptions = boot.runtimeOptions;
      workspaceRoot = boot.workspaceRoot;
      childExecutor = boot.toolExecutor ?? runtime.baseToolExecutor;
      if (boot.worktreePath) record.summary.worktreePath = boot.worktreePath;
      if (boot.branchName) record.summary.worktreeBranch = boot.branchName;
    }
    context.signal.throwIfAborted();
    const denied = await subagentStartHook(runtime, sessionId, request, workspaceRoot);
    if (denied) throw new Error(denied);
    childRuntime = createChildRuntime(
      runtime,
      sessionId,
      record.summary.title,
      childExecutor,
      workspaceRoot,
      { context, record, onInputRequested: () => updatePhase("blocked") },
      workspaceRuntimeOptions,
    );
    runtime.managedSubagents.set(sessionId, {
      parentToolCallId,
      childRuntime,
      childRecord: record,
    });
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
      refreshChildSessionRecord(record, childRuntime);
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
    if (childRuntime) refreshChildSessionRecord(record, childRuntime);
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
    runtime.managedSubagents.delete(sessionId);
  }
  record.summary.latestMessage = truncateTextForSubagentSummary(output.text, 180);
  if (output.failed) record.summary.error = output.text;
  else record.summary.finalOutput = output.text;
  record.summary.status = output.failed ? "failed" : "completed";
  record.summary.completedAtUnixMs = Date.now();
  record.summary.updatedAtUnixMs = record.summary.completedAtUnixMs;
  await context.writeOutput(`\n\nFinal response:\n${output.text}\n`);
  if (runtime.options.syncSubagentTranscript) {
    await runtime.options.syncSubagentTranscript({
      messages: buildSessionTranscriptMessages(record.llmHistory),
      subagentSessionId: sessionId,
      ...(resolveHookSessionContext(runtime.options).sessionId
        ? { sessionId: resolveHookSessionContext(runtime.options).sessionId! }
        : {}),
    });
  }
  await dispatchSubagentEndHook(runtime, request, record, output, workspaceRoot);
  const text = prependSubagentWorktreeMeta(
    buildParentSubagentToolResultText(
      output.text,
      output.failed,
      sessionId,
      runtime.resolveSubagentTranscriptPath(sessionId),
    ),
    record.summary.worktreePath,
    record.summary.worktreeBranch,
  );
  return { output: createToolExecutionTextOutput(text), failed: output.failed };
}

function createChildRuntime<Config, State, ToolRequest>(
  runtime: SubagentRunnerRuntime<Config, State, ToolRequest>,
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
): ManagedSubagentChildRuntime<State, ToolRequest> {
  const baseExecutor = childToolExecutor ?? runtime.baseToolExecutor;
  const scopedOptions =
    workspaceRuntimeOptions ??
    (childWorkspaceRoot?.trim()
      ? scopeAgentRuntimeOptionsForSubagentWorkspace(runtime.options, childWorkspaceRoot)
      : runtime.options);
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
    managed && runtime.options.backgroundTasks
      ? {
          ...runtime.options.backgroundTasks,
          scope: { runtimeId: subagentSessionId, parentTaskId: managed.context.taskId },
          persistHistory: async () => {
            refreshChildSessionRecord(managed.record, childRuntime);
            await runtime.options.backgroundTasks!.persistHistory();
          },
        }
      : undefined;
  const childRuntime = runtime.createChildRuntimeInstance(
    {
      ...childRuntimeOptions,
      llmTransport: workspaceRuntimeOptions?.llmTransport ?? runtime.baseLlmTransport,
      toolExecutor: createSubagentToolExecutor(baseExecutor, subagentSessionId, subagentTitle),
      ...(backgroundTasks ? { backgroundTasks } : {}),
      ...(managed
        ? {
            onEvent: (event: RuntimeEvent<ToolRequest>) => {
              // A streaming tool poll can await input before returning to the child pump.
              if (event.kind === "approval-requested" || event.kind === "questions-requested") {
                void managed.onInputRequested().catch((error: unknown) =>
                  runtime.emitEvent({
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
                  runtime.emitEvent({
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
    runtime.runtimeDepthStore + 1,
  );
  return childRuntime;
}

async function subagentStartHook<Config, State, ToolRequest>(
  runtime: SubagentRunnerRuntime<Config, State, ToolRequest>,
  subagentSessionId: string,
  request: SubagentRequest,
  hookWorkspaceRoot?: string,
): Promise<string | undefined> {
  const hookRunner = resolveHookRunner(runtime.options);
  if (!hookRunner) {
    return undefined;
  }

  const context = resolveHookSessionContext(runtime.options);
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
    (role, content) => runtime.recordContextMessage(role, content),
    result.additionalContexts,
  );

  if (!result.denied) {
    return undefined;
  }
  return result.userMessage ?? result.agentMessage ?? "Subagent start denied by hook.";
}

async function dispatchSubagentEndHook<Config, State, ToolRequest>(
  runtime: SubagentRunnerRuntime<Config, State, ToolRequest>,
  request: SubagentRequest,
  record: RuntimeSubagentSessionArchiveEntry,
  output: { text: string; failed: boolean },
  hookWorkspaceRoot?: string,
): Promise<void> {
  const hookRunner = resolveHookRunner(runtime.options);
  if (!hookRunner) {
    return;
  }

  const context = resolveHookSessionContext(runtime.options);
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
    (role, content) => runtime.recordContextMessage(role, content),
    result.additionalContexts,
  );

  if (!output.failed && result.followupMessage?.trim()) {
    runtime.recordContextMessage(
      "user",
      formatUserMessageContentForLlm(result.followupMessage.trim()),
    );
  }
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
  codeModeDescriptors?: readonly CodeModeToolDescriptor[],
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

export function serializeRuntimeLlmMessageForArchive(
  message: LlmMessage,
): StoredLlmMessageArchiveEntry {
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
