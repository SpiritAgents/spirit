import {
  executeCodeMode,
  type CodeModeHostToolResult,
  type CodeModeImageAttachment,
  type CodeModeToolDescriptor,
  type CodeModeToolInvocationContext,
} from "@spiritagent/code-mode";

import type { SessionApprovalLevel, ToolAutoReviewer } from "../auto-approval/index.js";
import { parseCodeModeLazyCanonicalName, type ExecuteToolRequest } from "../code-mode.js";
import { resolveHookSessionContext } from "../hooks/integration.js";
import {
  hookDeniedToolOutput,
  postHookToolInputFromPreGate,
  resolveDescribedApprovalGate,
  runPostToolUseSideEffects,
  runPreToolUseGate,
  type ToolHookRuntime,
} from "../hooks/tool-hooks.js";
import type { NestedAgentsNotification } from "../nested-agents.js";
import {
  createLlmMessageContentFromText,
  createToolExecutionTextOutput,
  type AskQuestionsRequest,
  type AskQuestionsResult,
  type AuthorizationDecision,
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
import { parseShellToolResult } from "../shell-tool-result.js";
import { TOOL_CALL_TOOL_NAME } from "../tool-gateway/definitions.js";
import { applyAutoReviewToApprovalGate } from "./auto-approval-integration.js";
import {
  formatApprovalRejectionText,
  isCompatibleContinuedToolRequest,
  renderError,
} from "./helpers.js";
import type {
  SessionTaskContext,
  SessionTaskManager,
  SessionTaskResult,
  TaskScope,
} from "./session-tasks.js";
import { executeManagedDelay, executeManagedStopTask } from "./session-task-executor.js";
import { buildRuntimeToolExecution } from "./turn-machine.js";
import type {
  AgentRuntimeOptions,
  RuntimeApprovalDecision,
  RuntimeEvent,
  RuntimeToolExecution,
} from "./types.js";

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
  runtimeOptions: AgentRuntimeOptions<unknown, unknown, ToolRequest>;
  recordContextMessage(role: "system" | "user" | "assistant", content: string): void;
  enqueueUserGuidance(userMessage: string): void;
  recordNestedAgentsNotifications(
    outerToolCallId: string,
    notifications: readonly NestedAgentsNotification[],
  ): void;
  approvalLevel?: SessionApprovalLevel;
  reviewToolApproval?: ToolAutoReviewer;
  backgroundTasks?: {
    manager: SessionTaskManager;
    scope: TaskScope;
  };
  requestInteractiveApproval(input: {
    toolCallId: string;
    toolName: string;
    argumentsJson: string;
    request: ToolRequest;
    prompt: ToolApprovalPrompt;
    rememberTarget?: PermissionMemoryTarget;
    autoReviewBlockReason?: string;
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
  executeGenerateImage?(request: ImageGenerationRequest): Promise<ToolExecutionOutput>;
  executeGenerateVideo?(request: VideoGenerationRequest): Promise<ToolExecutionOutput>;
  markFinishTaskCalled(outerToolCallId: string, execution: RuntimeToolExecution<ToolRequest>): void;
  extractSubagentRequest(request: ToolRequest): SubagentRequest | undefined;
  extractGenerateImageRequest(request: ToolRequest): ImageGenerationRequest | undefined;
  extractGenerateVideoRequest(request: ToolRequest): VideoGenerationRequest | undefined;
  extractFinishTaskSummary(request: ToolRequest): string | undefined;
  formatAskQuestionsToolOutput(result: AskQuestionsResult): string;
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

export async function runCodeModeExecuteTool<ToolRequest>(
  host: CodeModeRuntimeHost<ToolRequest>,
  executeRequest: ExecuteToolRequest,
  outerToolCallId: string,
  taskContext?: SessionTaskContext,
): Promise<SessionTaskResult> {
  const descriptors: readonly CodeModeToolDescriptor[] =
    host.toolExecutor.codeModeToolDescriptors?.() ?? [];
  const reviewToolDefinitions: import("../ports.js").JsonValue = descriptors.map((descriptor) => ({
    type: "function",
    function: {
      name: descriptor.canonicalName,
      description: descriptor.description,
      parameters: descriptor.inputSchema as import("../ports.js").JsonObject,
    },
  }));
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
      return invokeInnerTool(
        host,
        call,
        outerToolCallId,
        reviewToolDefinitions,
        interactionMutex,
        taskContext,
        (paused) => pauseTimers(call.setTimerPaused, paused),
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
  reviewToolDefinitions: import("../ports.js").JsonValue,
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
    const message = renderError(error);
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
      reviewToolDefinitions,
      interactionMutex,
      taskContext,
      setPaused,
    );
  } catch (error) {
    emitFinished({
      request,
      output: createToolExecutionTextOutput(renderError(error)),
      failed: true,
    });
    throw error;
  }
  const finishedExecution = emitFinished(outcome);
  if (!outcome.failed && host.extractFinishTaskSummary(outcome.request) !== undefined) {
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
  return typeof args === "object" && args !== null && !Array.isArray(args)
    ? { name: toolName, ...(args as Record<string, unknown>) }
    : { name: toolName };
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
  reviewToolDefinitions: import("../ports.js").JsonValue,
  interactionMutex: AsyncMutex,
  taskContext: SessionTaskContext | undefined,
  setPaused: (paused: boolean) => void,
): Promise<InnerToolOutcome<ToolRequest>> {
  const callStartedAt = Date.now();
  const hookRuntime: ToolHookRuntime<ToolRequest> = {
    options: host.runtimeOptions,
    recordContextMessage: (role, content) => host.recordContextMessage(role, content),
  };
  const hookCall = { id: innerToolCallId, name: toolName, argumentsJson };

  // Run PreToolUse hook gate via the shared hook pipeline.
  let activeRequest = request;
  let preGate;
  try {
    preGate = await runPreToolUseGate(hookRuntime, hookCall, activeRequest, (updatedInput) =>
      parseInnerRequest(host, call.canonicalName, JSON.stringify(updatedInput)),
    );
  } catch (error) {
    return failedInnerToolOutcome(activeRequest, renderError(error));
  }
  if (preGate.kind === "denied") {
    return failedInnerToolOutcome(
      activeRequest,
      `[hook denied] ${hookDeniedToolOutput(preGate.error)}`,
    );
  }
  activeRequest = preGate.request;
  const effectiveToolInput = postHookToolInputFromPreGate(preGate, argumentsJson);

  // Authorize inner tool through host permissions / MCP hints / approval level.
  let decision: AuthorizationDecision;
  try {
    decision = await host.toolExecutor.authorize(activeRequest);
  } catch (error) {
    return failedInnerToolOutcome(activeRequest, `[authorization error] ${renderError(error)}`);
  }

  if (decision.kind === "denied") {
    return failedInnerToolOutcome(activeRequest, `[denied by permission rule] ${decision.reason}`);
  }

  // Handle interactive ask_questions inside serialized interaction mutex.
  if (decision.kind === "need-questions") {
    const pendingQuestions = decision.questions;
    const answers = await interactionMutex.run(async () => {
      setPaused(true);
      await taskContext?.update({}, "blocked").catch(() => {});
      try {
        return await host.requestInteractiveQuestions({
          toolCallId: innerToolCallId,
          toolName,
          argumentsJson,
          request: activeRequest,
          questions: pendingQuestions,
          signal: call.signal,
        });
      } finally {
        await taskContext?.update({}, "running").catch(() => {});
        setPaused(false);
      }
    });

    const resumedRequest = await host.toolExecutor.continueAfterQuestions?.(activeRequest, answers);
    if (resumedRequest === undefined) {
      const formatted = host.formatAskQuestionsToolOutput(answers);
      return {
        result: { ok: true, value: parseValueOrText(formatted) },
        request: activeRequest,
        output: createToolExecutionTextOutput(formatted),
        failed: false,
      };
    }

    if (!isCompatibleContinuedToolRequest(activeRequest, resumedRequest)) {
      return failedInnerToolOutcome(
        activeRequest,
        "[continueAfterQuestions error] continued request must stay on the same tool.",
      );
    }

    activeRequest = resumedRequest;
    try {
      decision = await host.toolExecutor.authorize(activeRequest);
    } catch (error) {
      return failedInnerToolOutcome(activeRequest, `[authorization error] ${renderError(error)}`);
    }
    if (decision.kind === "denied") {
      return failedInnerToolOutcome(
        activeRequest,
        `[denied by permission rule] ${decision.reason}`,
      );
    }
    if (decision.kind === "need-questions") {
      return failedInnerToolOutcome(
        activeRequest,
        "[continueAfterQuestions error] continued request cannot require questions again.",
      );
    }
  }

  const resolution = await resolveDescribedApprovalGate(host.toolExecutor, preGate, decision);
  if (resolution?.kind === "denied") {
    return failedInnerToolOutcome(
      activeRequest,
      `[denied by permission rule] ${resolution.reason}`,
    );
  }

  if (resolution?.kind === "needs-approval") {
    const reviewed = await applyAutoReviewToApprovalGate(
      host.approvalLevel,
      host.reviewToolApproval,
      reviewToolDefinitions,
      { name: toolName, argumentsJson },
      resolution.gate,
      preGate,
      innerToolCallId,
    );

    if (reviewed !== null) {
      const approvalDecision = await interactionMutex.run(async () => {
        setPaused(true);
        await taskContext?.update({}, "blocked").catch(() => {});
        try {
          return await host.requestInteractiveApproval({
            toolCallId: innerToolCallId,
            toolName,
            argumentsJson,
            request: activeRequest,
            prompt: reviewed.prompt,
            ...(reviewed.rememberTarget !== undefined
              ? { rememberTarget: reviewed.rememberTarget }
              : {}),
            ...(reviewed.autoReviewBlockReason !== undefined
              ? { autoReviewBlockReason: reviewed.autoReviewBlockReason }
              : {}),
            signal: call.signal,
          });
        } finally {
          await taskContext?.update({}, "running").catch(() => {});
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

  // Dispatch runtime-native tools or host tool executor.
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
    output = createToolExecutionTextOutput(renderError(error));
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
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      ok: true,
      value: parsed,
      ...(existingImages.length > 0 ? { images: existingImages } : {}),
    };
  }
  const record = parsed as Record<string, unknown>;
  const images = [...existingImages];
  const textSegments: string[] = [];

  if (Array.isArray(record.content)) {
    for (const item of record.content) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      if (entry.type === "text" && typeof entry.text === "string") {
        textSegments.push(entry.text);
      } else if (
        entry.type === "image" &&
        typeof entry.data === "string" &&
        typeof entry.mimeType === "string"
      ) {
        images.push({ kind: "base64", data: entry.data, mimeType: entry.mimeType });
      }
    }
  }

  if (record.isError === true) {
    const errorText = textSegments.join("\n").trim() || summaryText;
    return { ok: false, error: errorText };
  }

  if (record.structuredContent !== undefined) {
    return {
      ok: true,
      value: record.structuredContent,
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
  const finishSummary = host.extractFinishTaskSummary(request);
  if (finishSummary !== undefined) {
    const output = finishSummary.trim() || FINISH_TASK_DEFAULT_OUTPUT;
    return createToolExecutionTextOutput(output);
  }

  const imageRequest = host.extractGenerateImageRequest(request);
  if (imageRequest !== undefined) {
    if (!host.executeGenerateImage) {
      throw new Error("No image generation executor is configured.");
    }
    return host.executeGenerateImage(imageRequest);
  }

  const videoRequest = host.extractGenerateVideoRequest(request);
  if (videoRequest !== undefined) {
    if (!host.executeGenerateVideo) {
      throw new Error("No video generation executor is configured.");
    }
    return host.executeGenerateVideo(videoRequest);
  }

  const subagentRequest = host.extractSubagentRequest(request);
  if (subagentRequest !== undefined) {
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
        subagentRequest,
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
      arguments:
        typeof call.args === "object" && call.args !== null && !Array.isArray(call.args)
          ? (call.args as JsonObject)
          : {},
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
      arguments:
        typeof call.args === "object" && call.args !== null && !Array.isArray(call.args)
          ? (call.args as JsonObject)
          : {},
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
