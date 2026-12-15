import {
  executeCodeMode,
  type CodeModeHostToolResult,
  type CodeModeImageAttachment,
  type CodeModeToolDescriptor,
  type CodeModeToolInvocationContext,
} from "@spiritagent/code-mode";

import { parseCodeModeLazyCanonicalName, type ExecuteToolRequest } from "../code-mode.js";
import { describeError } from "../errors.js";
import { resolveHookSessionContext } from "../hooks/integration.js";
import { runPostToolUseSideEffects, type ToolHookRuntime } from "../hooks/tool-hooks.js";
import { isRecord } from "../json-guards.js";
import type { NestedAgentsNotification } from "../nested-agents.js";
import {
  createLlmMessageContentFromText,
  createToolExecutionTextOutput,
  type AskQuestionsRequest,
  type AskQuestionsResult,
  type ImageGenerationRequest,
  type JsonObject,
  type LlmContentPart,
  type PermissionMemoryTarget,
  type SubagentRequest,
  type ToolApprovalPrompt,
  type ToolExecutionOutput,
  type ToolExecutor,
  type VideoGenerationRequest,
} from "../ports.js";
import { parseRuntimeOwnedToolRequest } from "../runtime-tool-requests.js";
import { parseShellToolResult } from "../shell-tool-result.js";
import { TOOL_CALL_TOOL_NAME } from "../tool-gateway/definitions.js";
import { createTurnContext, formatApprovalRejectionText } from "./helpers.js";
import type {
  SessionTaskContext,
  SessionTaskManager,
  SessionTaskResult,
  TaskScope,
} from "./session-tasks.js";
import { executeManagedDelay, executeManagedStopTask } from "./session-task-executor.js";
import type { ApprovalQueueController } from "./state/approval-queue.js";
import type { CodeModeRuntimeState } from "./state/code-mode-state.js";
import { gateToolCall } from "./tool-gate.js";
import { buildRuntimeToolExecution } from "./turn-machine.js";
import type {
  AgentRuntimeOptions,
  RuntimeApprovalDecision,
  RuntimeEvent,
  RuntimeToolExecution,
} from "./types.js";
import { formatUserMessageContentForLlm } from "./user-turn-timestamp.js";

const FINISH_TASK_DEFAULT_OUTPUT = "Task marked complete.";

const NESTED_AGENTS_INNER_TOOLS = new Set([
  "read_file",
  "create_file",
  "edit_file",
  "delete_file",
  "apply_patch",
  "ls",
  "glob",
  "grep",
  "shell",
  "get_diagnostics",
]);

export interface CodeModeRuntimeHost<ToolRequest> {
  toolExecutor: ToolExecutor<ToolRequest>;
  /** Publishes inner tool call lifecycle events so hosts can render them under the outer `execute` card. */
  emitEvent(event: RuntimeEvent<ToolRequest>): void;
  runtimeOptions: ToolHookRuntime<ToolRequest>["options"] &
    Pick<
      AgentRuntimeOptions<unknown, unknown, ToolRequest>,
      "persistToolOutputArchive" | "nestedAgentsTracker"
    >;
  recordContextMessage(role: "system" | "user" | "assistant", content: string): void;
  enqueueUserGuidance(userMessage: string): void;
  recordNestedAgentsNotifications(
    outerToolCallId: string,
    notifications: readonly NestedAgentsNotification[],
  ): void;
  backgroundTasks?:
    | {
        manager: SessionTaskManager;
        scope: TaskScope;
      }
    | undefined;
  requestInteractiveApproval(input: {
    toolCallId: string;
    toolName: string;
    argumentsJson: string;
    request: ToolRequest;
    prompt: ToolApprovalPrompt;
    rememberTarget?: PermissionMemoryTarget;
    signal?: AbortSignal;
  }): Promise<RuntimeApprovalDecision>;
  requestInteractiveQuestions(input: {
    toolCallId: string;
    toolName: string;
    argumentsJson: string;
    request: ToolRequest;
    questions: AskQuestionsRequest;
    signal?: AbortSignal;
  }): Promise<AskQuestionsResult>;
  executeSubagent(
    request: SubagentRequest,
    toolCallId: string,
    context: SessionTaskContext,
  ): Promise<SessionTaskResult>;
  executeGenerateImage?:
    | ((request: ImageGenerationRequest) => Promise<ToolExecutionOutput>)
    | undefined;
  executeGenerateVideo?:
    | ((request: VideoGenerationRequest) => Promise<ToolExecutionOutput>)
    | undefined;
  markFinishTaskCalled(outerToolCallId: string, execution: RuntimeToolExecution<ToolRequest>): void;
  formatAskQuestionsToolOutput(result: AskQuestionsResult): string;
  onTaskStateUpdateError?(status: "blocked" | "running", error: unknown): void;
}

export interface CodeModeHostAdapterRuntime<Config, State, ToolRequest> {
  readonly options: AgentRuntimeOptions<Config, State, ToolRequest>;
  readonly baseToolExecutor: AgentRuntimeOptions<Config, State, ToolRequest>["toolExecutor"];
  readonly approvals: ApprovalQueueController<State, ToolRequest>;
  readonly codeMode: CodeModeRuntimeState<ToolRequest>;
  readonly lastSubmittedUserInputStore: string;
  readonly shuttingDown: boolean;
  emitEvent(event: RuntimeEvent<ToolRequest>): void;
  recordContextMessage(role: "system" | "user" | "assistant", content: string): void;
  recordNestedAgentsNotifications(
    outerToolCallId: string,
    notifications: readonly NestedAgentsNotification[],
  ): void;
  pumpApprovalQueues(): void;
  executeManagedSubagent(
    request: SubagentRequest,
    parentToolCallId: string,
    context: SessionTaskContext,
  ): Promise<SessionTaskResult>;
}

export function createCodeModeRuntimeHost<Config, State, ToolRequest>(
  runtime: CodeModeHostAdapterRuntime<Config, State, ToolRequest>,
): CodeModeRuntimeHost<ToolRequest> {
  return {
    get toolExecutor() {
      return runtime.baseToolExecutor;
    },
    emitEvent: (event) => runtime.emitEvent(event),
    get runtimeOptions() {
      return runtime.options;
    },
    recordContextMessage: (role, content) => runtime.recordContextMessage(role, content),
    enqueueUserGuidance: (userMessage) => {
      const trimmed = userMessage.trim();
      if (!trimmed) {
        return;
      }
      runtime.codeMode.deferredUserGuidances.push({
        userMessage: trimmed,
        contentForLlm: formatUserMessageContentForLlm(trimmed),
      });
    },
    recordNestedAgentsNotifications: (outerToolCallId, notifications) =>
      runtime.recordNestedAgentsNotifications(outerToolCallId, notifications),
    get backgroundTasks() {
      const bt = runtime.options.backgroundTasks;
      return bt ? { manager: bt.manager, scope: bt.scope } : undefined;
    },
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
          runtime.approvals.removeCodeModeApprovalById(
            requestId,
            (event) => runtime.emitEvent(event),
            () => runtime.pumpApprovalQueues(),
          );
          finishDecision({ kind: "deny", resultText: "Tool call aborted." });
        };
        input.signal?.addEventListener("abort", onAbort, { once: true });
        runtime.approvals.enqueueCodeModeApproval((event) => runtime.emitEvent(event), {
          requestId,
          pendingUserInput: runtime.lastSubmittedUserInputStore,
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
          runtime.approvals.removeCodeModeQuestionsById(requestId, (event) =>
            runtime.emitEvent(event),
          );
          finishQuestions({ status: "skipped" });
        };
        input.signal?.addEventListener("abort", onAbort, { once: true });
        runtime.approvals.enqueueCodeModeQuestions((event) => runtime.emitEvent(event), {
          requestId,
          request: input.request,
          questions: input.questions,
          toolCallId: input.toolCallId,
          toolName: input.toolName,
          resolveCodeModeQuestions: finishQuestions,
        });
      }),
    executeSubagent: (request, toolCallId, context) =>
      runtime.executeManagedSubagent(request, toolCallId, context),
    get executeGenerateImage() {
      const fn = runtime.options.generateImage;
      return fn ? (request: ImageGenerationRequest) => fn(request) : undefined;
    },
    get executeGenerateVideo() {
      const fn = runtime.options.generateVideo;
      return fn ? (request: VideoGenerationRequest) => fn(request) : undefined;
    },
    markFinishTaskCalled: (outerToolCallId, execution) => {
      runtime.codeMode.recordFinishTask(outerToolCallId, execution, runtime.shuttingDown);
    },
    formatAskQuestionsToolOutput: (result) => JSON.stringify(result),
  };
}

class AsyncMutex {
  private chain: Promise<void> = Promise.resolve();

  async run<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.chain;
    let release!: () => void;
    this.chain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

async function updateTaskStatusSafely<ToolRequest>(
  host: CodeModeRuntimeHost<ToolRequest>,
  taskContext: SessionTaskContext | undefined,
  status: "blocked" | "running",
): Promise<void> {
  if (!taskContext) {
    return;
  }
  try {
    await taskContext.update({}, status);
  } catch (error) {
    if (host.onTaskStateUpdateError) {
      host.onTaskStateUpdateError(status, error);
      return;
    }
    console.warn(
      `[agent-core] Failed to update Code Mode task status to "${status}": ${describeError(error)}`,
    );
  }
}

export async function runCodeModeExecuteTool<ToolRequest>(
  host: CodeModeRuntimeHost<ToolRequest>,
  executeRequest: ExecuteToolRequest,
  outerToolCallId: string,
  taskContext?: SessionTaskContext,
): Promise<SessionTaskResult> {
  const descriptors: readonly CodeModeToolDescriptor[] =
    host.toolExecutor.codeModeToolDescriptors?.() ?? [];
  const interactionMutex = new AsyncMutex();

  const pauseTimers = (sandboxSetPaused: (paused: boolean) => void, paused: boolean): void => {
    sandboxSetPaused(paused);
    taskContext?.setHandoffTimerPaused?.(paused);
  };

  const sessionId = resolveHookSessionContext(host.runtimeOptions).sessionId;
  const persistToolOutputArchive = host.runtimeOptions.persistToolOutputArchive;

  const sandboxResult = await executeCodeMode({
    code: executeRequest.code,
    tools: descriptors,
    ...(taskContext ? { signal: taskContext.signal } : {}),
    ...(persistToolOutputArchive
      ? {
          persistOutputArchive: (fullText: string) =>
            persistToolOutputArchive({
              content: fullText,
              toolCallId: outerToolCallId,
              ...(sessionId !== undefined ? { sessionId } : {}),
            }),
        }
      : {}),
    onLog: (entry) => {
      const prefix = entry.level === "log" ? "" : `[${entry.level}] `;
      void taskContext?.writeOutput(`${prefix}${entry.text}\n`);
    },
    invokeTool: async (call: CodeModeToolInvocationContext): Promise<CodeModeHostToolResult> => {
      return invokeInnerTool(host, call, outerToolCallId, interactionMutex, taskContext, (paused) =>
        pauseTimers(call.setTimerPaused, paused),
      );
    },
  });

  const contentParts: LlmContentPart[] = createLlmMessageContentFromText(
    sandboxResult.formattedText,
  );
  for (const image of sandboxResult.images) {
    if (image.kind === "local-path") {
      contentParts.push({ type: "image", path: image.path });
    } else if (image.kind === "base64") {
      contentParts.push({
        type: "image",
        path: `data:${image.mimeType};base64,${image.data}`,
      });
    }
  }

  return {
    output: {
      content: contentParts,
      summaryText: sandboxResult.formattedText,
      ...(sandboxResult.truncated ? { fullSummaryText: sandboxResult.fullFormattedText } : {}),
      execution: {
        failed: !sandboxResult.ok,
        outputBudgetManaged: true,
      },
    },
    failed: !sandboxResult.ok,
  };
}

/** Host tool name an inner call reports under: lazy MCP tools use `tool_call`; built-in lazy tools report under their own name. */
export function codeModeInnerHostToolName(canonicalName: string): string {
  const lazy = parseCodeModeLazyCanonicalName(canonicalName);
  if (!lazy) {
    return canonicalName;
  }
  return lazy.provider === "mcp" ? TOOL_CALL_TOOL_NAME : lazy.tool;
}

interface InnerToolOutcome<ToolRequest> {
  /** Value handed back to the sandbox script. */
  result: CodeModeHostToolResult;
  /** Effective request after hooks and question continuations. */
  request: ToolRequest;
  /** Full tool output; turned into the tool card via `buildRuntimeToolExecution`. */
  output: ToolExecutionOutput;
  failed: boolean;
}

function failedInnerToolOutcome<ToolRequest>(
  request: ToolRequest,
  error: string,
): InnerToolOutcome<ToolRequest> {
  return {
    result: { ok: false, error },
    request,
    output: createToolExecutionTextOutput(error),
    failed: true,
  };
}

async function invokeInnerTool<ToolRequest>(
  host: CodeModeRuntimeHost<ToolRequest>,
  call: CodeModeToolInvocationContext,
  outerToolCallId: string,
  interactionMutex: AsyncMutex,
  taskContext: SessionTaskContext | undefined,
  setPaused: (paused: boolean) => void,
): Promise<CodeModeHostToolResult> {
  const innerToolCallId = `${outerToolCallId}#cm${call.callId}`;
  const toolName = codeModeInnerHostToolName(call.canonicalName);
  const argumentsJson = JSON.stringify(call.args ?? {});

  const emitStarted = (request: ToolRequest): void => {
    host.emitEvent({
      kind: "tool-call-started",
      toolCallId: innerToolCallId,
      toolName,
      request,
      parentToolCallId: outerToolCallId,
    });
  };
  const emitFinished = (
    outcome: Omit<InnerToolOutcome<ToolRequest>, "result">,
  ): RuntimeToolExecution<ToolRequest> => {
    const execution = buildRuntimeToolExecution({
      toolCallId: innerToolCallId,
      toolName,
      request: outcome.request,
      output: outcome.output,
      failed: outcome.failed,
    });
    host.emitEvent({
      kind: "tool-execution-finished",
      execution,
    });
    return execution;
  };

  let request: ToolRequest;
  try {
    request = await parseInnerRequest(host, call.canonicalName, argumentsJson);
  } catch (error) {
    const message = describeError(error);
    const stubRequest = innerToolRequestStub(toolName, call.args) as ToolRequest;
    emitStarted(stubRequest);
    emitFinished({
      request: stubRequest,
      output: createToolExecutionTextOutput(message),
      failed: true,
    });
    return { ok: false, error: message };
  }

  emitStarted(request);
  let outcome: InnerToolOutcome<ToolRequest>;
  try {
    outcome = await runInnerTool(
      host,
      call,
      request,
      argumentsJson,
      outerToolCallId,
      innerToolCallId,
      toolName,
      interactionMutex,
      taskContext,
      setPaused,
    );
  } catch (error) {
    emitFinished({
      request,
      output: createToolExecutionTextOutput(describeError(error)),
      failed: true,
    });
    throw error;
  }
  const finishedExecution = emitFinished(outcome);
  const runtimeOwned = parseRuntimeOwnedToolRequest(outcome.request);
  if (!outcome.failed && runtimeOwned?.kind === "finish_task") {
    host.markFinishTaskCalled(outerToolCallId, finishedExecution);
  }
  return outcome.result;
}

function parseInnerRequest<ToolRequest>(
  host: CodeModeRuntimeHost<ToolRequest>,
  canonicalName: string,
  argumentsJson: string,
): Promise<ToolRequest> {
  return host.toolExecutor.requestFromCodeModeInnerCall
    ? host.toolExecutor.requestFromCodeModeInnerCall(canonicalName, argumentsJson)
    : host.toolExecutor.requestFromFunctionCall(canonicalName, argumentsJson);
}

function innerToolRequestStub(toolName: string, args: unknown): Record<string, unknown> {
  return isRecord(args) ? { name: toolName, ...args } : { name: toolName };
}

async function discoverNestedAgentsForInnerCall<ToolRequest>(
  host: CodeModeRuntimeHost<ToolRequest>,
  outerToolCallId: string,
  canonicalName: string,
  request: ToolRequest,
  rawOutput: string,
  failed: boolean,
): Promise<void> {
  const tracker = host.runtimeOptions.nestedAgentsTracker;
  if (!tracker || !NESTED_AGENTS_INNER_TOOLS.has(canonicalName)) {
    return;
  }
  const notifications = await tracker.discoverForToolCall({
    toolName: canonicalName,
    request,
    rawOutput,
    failed,
  });
  if (notifications.length > 0) {
    host.recordNestedAgentsNotifications(outerToolCallId, notifications);
  }
}

async function runInnerTool<ToolRequest>(
  host: CodeModeRuntimeHost<ToolRequest>,
  call: CodeModeToolInvocationContext,
  request: ToolRequest,
  argumentsJson: string,
  outerToolCallId: string,
  innerToolCallId: string,
  toolName: string,
  interactionMutex: AsyncMutex,
  taskContext: SessionTaskContext | undefined,
  setPaused: (paused: boolean) => void,
): Promise<InnerToolOutcome<ToolRequest>> {
  const callStartedAt = Date.now();
  const hookRuntime: ToolHookRuntime<ToolRequest> = {
    get options() {
      return host.runtimeOptions;
    },
    recordContextMessage: (role, content) => host.recordContextMessage(role, content),
  };
  const hookCall = { id: innerToolCallId, name: toolName, argumentsJson };

  const gate = await gateToolCall({
    toolExecutor: host.toolExecutor,
    hookRuntime,
    call: hookCall,
    preParsedRequest: request,
    parseRequest: (updatedArgsJson) => parseInnerRequest(host, call.canonicalName, updatedArgsJson),
    attachMetadata: false,
    allowQuestions: true,
  });

  if (gate.kind === "schema-error") {
    return failedInnerToolOutcome(request, describeError(gate.error));
  }
  if (gate.kind === "denied") {
    return failedInnerToolOutcome(gate.request, gate.outputText);
  }

  const activeRequest = gate.request;
  const effectiveToolInput = gate.effectiveToolInput;

  if (gate.kind === "needs-questions") {
    const answers = await interactionMutex.run(async () => {
      setPaused(true);
      await updateTaskStatusSafely(host, taskContext, "blocked");
      try {
        return await host.requestInteractiveQuestions({
          toolCallId: innerToolCallId,
          toolName,
          argumentsJson,
          request: activeRequest,
          questions: gate.questions,
          signal: call.signal,
        });
      } finally {
        await updateTaskStatusSafely(host, taskContext, "running");
        setPaused(false);
      }
    });

    const formatted = host.formatAskQuestionsToolOutput(answers);
    return {
      result: { ok: true, value: parseValueOrText(formatted) },
      request: activeRequest,
      output: createToolExecutionTextOutput(formatted),
      failed: false,
    };
  }

  if (gate.kind === "needs-approval") {
    const approvalDecision = await interactionMutex.run(async () => {
      setPaused(true);
      await updateTaskStatusSafely(host, taskContext, "blocked");
      try {
        return await host.requestInteractiveApproval({
          toolCallId: innerToolCallId,
          toolName,
          argumentsJson,
          request: activeRequest,
          prompt: gate.prompt,
          ...(gate.rememberTarget !== undefined ? { rememberTarget: gate.rememberTarget } : {}),
          signal: call.signal,
        });
      } finally {
        await updateTaskStatusSafely(host, taskContext, "running");
        setPaused(false);
      }
    });

    if (approvalDecision.kind !== "allow") {
      if (approvalDecision.kind === "guidance" && approvalDecision.userMessage.trim()) {
        host.enqueueUserGuidance(approvalDecision.userMessage);
      }
      return failedInnerToolOutcome(activeRequest, formatApprovalRejectionText(approvalDecision));
    }
  }

  // Discover shell paths upfront so long-running shells that hand off to background still notify.
  if (call.canonicalName === "shell") {
    await discoverNestedAgentsForInnerCall(
      host,
      outerToolCallId,
      "shell",
      activeRequest,
      "",
      false,
    );
  }

  let output: ToolExecutionOutput;
  let failed = false;
  let threw = false;
  try {
    output = await dispatchInnerExecution(
      host,
      call,
      activeRequest,
      innerToolCallId,
      toolName,
      taskContext,
      setPaused,
    );
    failed = output.execution?.failed === true;
  } catch (error) {
    failed = true;
    threw = true;
    output = createToolExecutionTextOutput(describeError(error));
  }

  if (call.canonicalName !== "shell") {
    await discoverNestedAgentsForInnerCall(
      host,
      outerToolCallId,
      call.canonicalName,
      activeRequest,
      output.summaryText,
      failed,
    );
  }

  await runPostToolUseSideEffects(
    hookRuntime,
    hookCall,
    effectiveToolInput,
    output,
    Math.max(0, Date.now() - callStartedAt),
    failed,
  );

  // `tools.shell` resolves structured `{ exitCode, output, ... }` even for non-zero exit codes,
  // matching its return schema and `web_fetch` HTTP status semantics; only spawn/abort/policy
  // errors reject.
  const shellResult =
    !threw && !call.signal.aborted && call.canonicalName === "shell"
      ? parseShellToolResult(output.summaryText)
      : undefined;

  const card = {
    request: activeRequest,
    output,
    failed,
  };

  if (failed && shellResult === undefined) {
    return { ...card, result: { ok: false, error: output.summaryText } };
  }

  const images: CodeModeImageAttachment[] = [];
  for (const part of output.content) {
    if (part.type === "image" && part.path) {
      images.push({ kind: "local-path", path: part.path });
    }
  }

  if (call.canonicalName.startsWith("mcp:")) {
    return { ...card, result: unwrapMcpToolResultForCodeMode(output.summaryText, images) };
  }

  return {
    ...card,
    result: {
      ok: true,
      value: parseValueOrText(output.summaryText),
      ...(images.length > 0 ? { images } : {}),
    },
  };
}

function unwrapMcpToolResultForCodeMode(
  summaryText: string,
  existingImages: CodeModeImageAttachment[],
): CodeModeHostToolResult {
  const parsed = parseValueOrText(summaryText);
  if (!isRecord(parsed)) {
    return {
      ok: true,
      value: parsed,
      ...(existingImages.length > 0 ? { images: existingImages } : {}),
    };
  }
  const images = [...existingImages];
  const textSegments: string[] = [];

  if (Array.isArray(parsed.content)) {
    for (const item of parsed.content) {
      if (!isRecord(item)) continue;
      if (item.type === "text" && typeof item.text === "string") {
        textSegments.push(item.text);
      } else if (
        item.type === "image" &&
        typeof item.data === "string" &&
        typeof item.mimeType === "string"
      ) {
        images.push({ kind: "base64", data: item.data, mimeType: item.mimeType });
      }
    }
  }

  if (parsed.isError === true) {
    const errorText = textSegments.join("\n").trim() || summaryText;
    return { ok: false, error: errorText };
  }

  if (parsed.structuredContent !== undefined) {
    return {
      ok: true,
      value: parsed.structuredContent,
      ...(images.length > 0 ? { images } : {}),
    };
  }

  if (textSegments.length === 1) {
    return {
      ok: true,
      value: parseValueOrText(textSegments[0]!),
      ...(images.length > 0 ? { images } : {}),
    };
  }

  if (textSegments.length > 1) {
    return {
      ok: true,
      value: textSegments.join("\n"),
      ...(images.length > 0 ? { images } : {}),
    };
  }

  return {
    ok: true,
    value: parsed,
    ...(images.length > 0 ? { images } : {}),
  };
}

async function dispatchInnerExecution<ToolRequest>(
  host: CodeModeRuntimeHost<ToolRequest>,
  call: CodeModeToolInvocationContext,
  request: ToolRequest,
  innerToolCallId: string,
  toolName: string,
  taskContext: SessionTaskContext | undefined,
  setPaused: (paused: boolean) => void,
): Promise<ToolExecutionOutput> {
  const runtimeOwned = parseRuntimeOwnedToolRequest(request);
  if (runtimeOwned?.kind === "finish_task") {
    const output = runtimeOwned.summary.trim() || FINISH_TASK_DEFAULT_OUTPUT;
    return createToolExecutionTextOutput(output);
  }

  if (runtimeOwned?.kind === "generate_image") {
    if (!host.executeGenerateImage) {
      throw new Error("No image generation executor is configured.");
    }
    return host.executeGenerateImage(runtimeOwned.request);
  }

  if (runtimeOwned?.kind === "generate_video") {
    if (!host.executeGenerateVideo) {
      throw new Error("No video generation executor is configured.");
    }
    return host.executeGenerateVideo(runtimeOwned.request);
  }

  if (runtimeOwned?.kind === "subagent") {
    let blockedPaused = false;
    // Forward only status transitions to the outer execute task; never overwrite execute's metadata with child session fields.
    const childContext: SessionTaskContext = {
      taskId: taskContext?.taskId ?? innerToolCallId,
      signal: call.signal,
      writeOutput: async (chunk) => {
        await taskContext?.writeOutput(chunk);
      },
      update: async (_metadata, status) => {
        if (status === "blocked" && !blockedPaused) {
          blockedPaused = true;
          setPaused(true);
        } else if (status !== undefined && status !== "blocked" && blockedPaused) {
          blockedPaused = false;
          setPaused(false);
        }
        if (status !== undefined) {
          await taskContext?.update({}, status);
        }
      },
    };
    try {
      const subagentResult = await host.executeSubagent(
        runtimeOwned.request,
        innerToolCallId,
        childContext,
      );
      return {
        ...subagentResult.output,
        execution: { failed: subagentResult.failed === true },
      };
    } finally {
      if (blockedPaused) {
        blockedPaused = false;
        setPaused(false);
      }
    }
  }

  if (call.canonicalName === "delay" && host.backgroundTasks) {
    const argumentsJson = JSON.stringify(call.args ?? {});
    return executeManagedDelay({
      manager: host.backgroundTasks.manager,
      scope: host.backgroundTasks.scope,
      arguments: isRecord(call.args) ? (call.args as JsonObject) : {},
      signal: call.signal,
      reportHostUi: (hostUi) =>
        host.emitEvent({
          kind: "tool-execution-ui-updated",
          toolCallId: innerToolCallId,
          toolName,
          argumentsJson,
          hostUi,
        }),
    });
  }

  if (call.canonicalName === "stop_task" && host.backgroundTasks) {
    return executeManagedStopTask({
      manager: host.backgroundTasks.manager,
      scope: host.backgroundTasks.scope,
      arguments: isRecord(call.args) ? (call.args as JsonObject) : {},
    });
  }

  const attachedRequest =
    host.toolExecutor.attachRequestMetadata?.(request, {
      toolCallId: innerToolCallId,
      toolName,
      signal: call.signal,
      onOutputChunk: async (chunk: string) => {
        host.emitEvent({
          kind: "tool-execution-output-chunk",
          toolCallId: innerToolCallId,
          toolName,
          request,
          chunk,
        });
        await taskContext?.writeOutput(chunk);
      },
    }) ?? request;

  return host.toolExecutor.execute(attachedRequest);
}

function parseValueOrText(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) {
    return "";
  }
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return text;
    }
  }
  return text;
}
