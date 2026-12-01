import {
  executeCodeMode,
  type CodeModeHostToolResult,
  type CodeModeImageAttachment,
  type CodeModeToolDescriptor,
  type CodeModeToolInvocationContext,
} from "@spiritagent/code-mode";

import type { SessionApprovalLevel, ToolAutoReviewer } from "../auto-approval/index.js";
import { parseCodeModeLazyCanonicalName, type ExecuteToolRequest } from "../code-mode.js";
import { HookDeniedError } from "../hooks/errors.js";
import { FINISH_TASK_TOOL_NAME } from "../host-tools.js";
import {
  resolveHookSessionContext,
  runPostToolUseHook,
  runPreToolUseHook,
  toolInputFromArgumentsJson,
} from "../hooks/integration.js";
import {
  hookDeniedToolOutput,
  resolveApprovalGateAfterAuthorize,
  type PreToolUseGateResult,
} from "../hooks/tool-hooks.js";
import type { HookRunner, HookSessionContext } from "../hooks/types.js";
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
  type ToolExecutionHostUi,
  type ToolExecutionOutput,
  type ToolExecutor,
  type VideoGenerationRequest,
} from "../ports.js";
import { parseShellToolResult } from "../shell-tool-result.js";
import { TOOL_CALL_TOOL_NAME } from "../tool-gateway/definitions.js";
import { applyAutoReviewToApprovalGate } from "./auto-approval-integration.js";
import { renderError } from "./helpers.js";
import type {
  SessionTaskContext,
  SessionTaskManager,
  SessionTaskResult,
  TaskScope,
} from "./session-tasks.js";
import { executeManagedDelay } from "./session-task-executor.js";
import type { AgentRuntimeOptions, RuntimeApprovalDecision, RuntimeEvent } from "./types.js";

export interface CodeModeRuntimeHost<ToolRequest> {
  toolExecutor: ToolExecutor<ToolRequest>;
  /** Publishes inner tool call lifecycle events so hosts can render them under the outer `execute` card. */
  emitEvent(event: RuntimeEvent<ToolRequest>): void;
  runtimeOptions: AgentRuntimeOptions<unknown, unknown, unknown>;
  hookRunner?: HookRunner;
  hookSessionContext?: HookSessionContext;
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
  markFinishTaskCalled(outerToolCallId: string, summary: string): void;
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

/** Host tool name an inner call reports under: lazy MCP / built-in tools run through the `tool_call` gateway request. */
function codeModeInnerHostToolName(canonicalName: string): string {
  return parseCodeModeLazyCanonicalName(canonicalName) ? TOOL_CALL_TOOL_NAME : canonicalName;
}

interface InnerToolOutcome<ToolRequest> {
  /** Value handed back to the sandbox script. */
  result: CodeModeHostToolResult;
  /** Effective request after hooks and question continuations. */
  request: ToolRequest;
  /** Tool card record; mirrors what a top-level call of the same tool would report. */
  outputText: string;
  failed: boolean;
  hostUi?: ToolExecutionHostUi;
}

function failedInnerToolOutcome<ToolRequest>(
  request: ToolRequest,
  error: string,
): InnerToolOutcome<ToolRequest> {
  return { result: { ok: false, error }, request, outputText: error, failed: true };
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
  // finish_task owns no tool card; its notice is materialized when the turn completes.
  const reportsToolCard = toolName !== FINISH_TASK_TOOL_NAME;

  const emitStarted = (request: ToolRequest): void => {
    if (!reportsToolCard) return;
    host.emitEvent({
      kind: "tool-call-started",
      toolCallId: innerToolCallId,
      toolName,
      request,
      parentToolCallId: outerToolCallId,
    });
  };
  const emitFinished = (outcome: Omit<InnerToolOutcome<ToolRequest>, "result">): void => {
    if (!reportsToolCard) return;
    host.emitEvent({
      kind: "tool-execution-finished",
      execution: {
        toolCallId: innerToolCallId,
        toolName,
        request: outcome.request,
        output: outcome.outputText,
        failed: outcome.failed,
        ...(outcome.hostUi ? { hostUi: outcome.hostUi } : {}),
      },
    });
  };

  let request: ToolRequest;
  try {
    request = await parseInnerRequest(host, call.canonicalName, argumentsJson);
  } catch (error) {
    const message = renderError(error);
    const stubRequest = innerToolRequestStub(toolName, call.args) as ToolRequest;
    emitStarted(stubRequest);
    emitFinished({ request: stubRequest, outputText: message, failed: true });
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
    emitFinished({ request, outputText: renderError(error), failed: true });
    throw error;
  }
  emitFinished(outcome);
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

  // Run PreToolUse hook gate when configured.
  let activeRequest = request;
  let effectiveToolInput = toolInputFromArgumentsJson(argumentsJson);
  let preGate: PreToolUseGateResult<ToolRequest> = {
    kind: "ready",
    request: activeRequest,
    effectiveToolInput,
  };

  if (host.hookRunner && host.hookSessionContext) {
    try {
      const preHook = await runPreToolUseHook(
        host.runtimeOptions,
        { id: innerToolCallId, name: call.canonicalName, argumentsJson },
        effectiveToolInput,
      );
      if (preHook.updatedInput) {
        effectiveToolInput = preHook.updatedInput;
        activeRequest = await parseInnerRequest(
          host,
          call.canonicalName,
          JSON.stringify(preHook.updatedInput),
        );
      }
      preGate =
        preHook.permission === "ask"
          ? {
              kind: "needs-approval",
              request: activeRequest,
              prompt: { kind: "hook", message: preHook.userMessage?.trim() || undefined },
              effectiveToolInput,
            }
          : {
              kind: "ready",
              request: activeRequest,
              effectiveToolInput,
            };
    } catch (error) {
      if (error instanceof HookDeniedError) {
        return failedInnerToolOutcome(activeRequest, hookDeniedToolOutput(error));
      }
      return failedInnerToolOutcome(activeRequest, renderError(error));
    }
  }

  // Authorize inner tool through host permissions / MCP hints / approval level.
  let decision;
  try {
    decision = await host.toolExecutor.authorize(activeRequest);
  } catch (error) {
    return failedInnerToolOutcome(activeRequest, renderError(error));
  }

  if (decision.kind === "denied") {
    return failedInnerToolOutcome(activeRequest, decision.reason);
  }

  // Handle interactive ask_questions inside serialized interaction mutex.
  if (decision.kind === "need-questions") {
    const answers = await interactionMutex.run(async () => {
      setPaused(true);
      await taskContext?.update({}, "blocked").catch(() => {});
      try {
        return await host.requestInteractiveQuestions({
          toolCallId: innerToolCallId,
          toolName,
          argumentsJson,
          request: activeRequest,
          questions: decision.questions,
          signal: call.signal,
        });
      } finally {
        await taskContext?.update({}, "running").catch(() => {});
        setPaused(false);
      }
    });

    const resumedRequest = await host.toolExecutor.continueAfterQuestions?.(activeRequest, answers);
    if (resumedRequest !== undefined) {
      activeRequest = resumedRequest;
    } else {
      const formatted = host.formatAskQuestionsToolOutput(answers);
      return {
        result: { ok: true, value: parseValueOrText(formatted) },
        request: activeRequest,
        outputText: formatted,
        failed: false,
      };
    }
  } else {
    const describedApproval =
      preGate.kind === "needs-approval" && decision.kind === "allowed"
        ? await host.toolExecutor.describeApproval?.(activeRequest)
        : undefined;
    const resolution = resolveApprovalGateAfterAuthorize(preGate, decision, describedApproval);

    if (resolution?.kind === "denied") {
      return failedInnerToolOutcome(activeRequest, resolution.reason);
    }

    if (resolution?.kind === "needs-approval") {
      const reviewed = await applyAutoReviewToApprovalGate(
        host.approvalLevel,
        host.reviewToolApproval,
        reviewToolDefinitions,
        { name: call.canonicalName, argumentsJson },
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
          const denyText =
            approvalDecision.kind === "guidance"
              ? (approvalDecision.resultText ??
                `User declined tool call and provided guidance: ${approvalDecision.userMessage}`)
              : (approvalDecision.resultText ?? "Tool call denied by user.");
          return failedInnerToolOutcome(activeRequest, denyText);
        }
      }
    }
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
      outerToolCallId,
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

  if (host.hookRunner && host.hookSessionContext) {
    await runPostToolUseHook(host.runtimeOptions, {
      toolName: call.canonicalName,
      toolCallId: innerToolCallId,
      toolInput: effectiveToolInput,
      toolOutput: output.summaryText,
      durationMs: Date.now() - callStartedAt,
      failed,
    }).catch(() => {});
  }

  // `tools.shell` resolves structured `{ exitCode, output, ... }` even for non-zero exit codes,
  // matching its return schema and `web_fetch` HTTP status semantics; only spawn/abort/policy
  // errors reject.
  const shellResult =
    !threw && !call.signal.aborted && call.canonicalName === "shell"
      ? parseShellToolResult(output.summaryText)
      : undefined;

  const card = {
    request: activeRequest,
    outputText: output.summaryText,
    failed,
    ...(output.hostUi ? { hostUi: output.hostUi } : {}),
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
  outerToolCallId: string,
  innerToolCallId: string,
  toolName: string,
  taskContext: SessionTaskContext | undefined,
  setPaused: (paused: boolean) => void,
): Promise<ToolExecutionOutput> {
  const finishSummary = host.extractFinishTaskSummary(request);
  if (finishSummary !== undefined) {
    host.markFinishTaskCalled(outerToolCallId, finishSummary);
    return createToolExecutionTextOutput(
      finishSummary ? `Task marked finished: ${finishSummary}` : "Task marked finished.",
    );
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
    const childContext: SessionTaskContext = {
      taskId: taskContext?.taskId ?? innerToolCallId,
      signal: call.signal,
      writeOutput: async (chunk) => {
        await taskContext?.writeOutput(chunk);
      },
      update: async (metadata, status) => {
        if (status === "blocked" && !blockedPaused) {
          blockedPaused = true;
          setPaused(true);
        } else if (status !== undefined && status !== "blocked" && blockedPaused) {
          blockedPaused = false;
          setPaused(false);
        }
        await taskContext?.update(metadata, status);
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
    const taskId =
      typeof call.args === "object" &&
      call.args !== null &&
      !Array.isArray(call.args) &&
      typeof (call.args as Record<string, unknown>).task_id === "string"
        ? ((call.args as Record<string, unknown>).task_id as string)
        : "";
    if (!taskId) {
      throw new Error("task_id is required.");
    }
    const stopped = await host.backgroundTasks.manager.stop(taskId, host.backgroundTasks.scope);
    return createToolExecutionTextOutput(
      JSON.stringify({
        task_id: stopped.id,
        status: stopped.status,
        elapsed_seconds: stopped.elapsedMs / 1000,
        output_path: stopped.outputPath,
      }),
    );
  }

  const attachedRequest =
    host.toolExecutor.attachRequestMetadata?.(request, {
      toolCallId: innerToolCallId,
      toolName: call.canonicalName,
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
