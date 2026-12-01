import {
  executeCodeMode,
  type CodeModeHostToolResult,
  type CodeModeImageAttachment,
  type CodeModeToolDescriptor,
  type CodeModeToolInvocationContext,
} from "@spiritagent/code-mode";

import type { SessionApprovalLevel, ToolAutoReviewer } from "../auto-approval/index.js";
import { parseDelayRequest } from "../background-tasks.js";
import type { ExecuteToolRequest } from "../code-mode.js";
import { HookDeniedError } from "../hooks/errors.js";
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
  type ToolExecutionOutput,
  type ToolExecutor,
  type VideoGenerationRequest,
} from "../ports.js";
import { parseShellToolResult } from "../shell-tool-result.js";
import { applyAutoReviewToApprovalGate } from "./auto-approval-integration.js";
import { renderError } from "./helpers.js";
import type {
  SessionTaskContext,
  SessionTaskManager,
  SessionTaskResult,
  TaskScope,
} from "./session-tasks.js";
import type { AgentRuntimeOptions, RuntimeApprovalDecision } from "./types.js";

export interface CodeModeRuntimeHost<ToolRequest> {
  toolExecutor: ToolExecutor<ToolRequest>;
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
  const argumentsJson = JSON.stringify(call.args ?? {});
  const callStartedAt = Date.now();

  const parseInnerRequest = (argsJson: string): Promise<ToolRequest> =>
    host.toolExecutor.requestFromCodeModeInnerCall
      ? host.toolExecutor.requestFromCodeModeInnerCall(call.canonicalName, argsJson)
      : host.toolExecutor.requestFromFunctionCall(call.canonicalName, argsJson);

  let request: ToolRequest;
  try {
    request = await parseInnerRequest(argumentsJson);
  } catch (error) {
    return { ok: false, error: renderError(error) };
  }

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
        activeRequest = await parseInnerRequest(JSON.stringify(preHook.updatedInput));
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
        return { ok: false, error: hookDeniedToolOutput(error) };
      }
      return { ok: false, error: renderError(error) };
    }
  }

  // Authorize inner tool through host permissions / MCP hints / approval level.
  let decision;
  try {
    decision = await host.toolExecutor.authorize(activeRequest);
  } catch (error) {
    return { ok: false, error: renderError(error) };
  }

  if (decision.kind === "denied") {
    return { ok: false, error: decision.reason };
  }

  // Handle interactive ask_questions inside serialized interaction mutex.
  if (decision.kind === "need-questions") {
    const answers = await interactionMutex.run(async () => {
      setPaused(true);
      await taskContext?.update({}, "blocked").catch(() => {});
      try {
        return await host.requestInteractiveQuestions({
          toolCallId: innerToolCallId,
          toolName: call.canonicalName,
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

    if (host.toolExecutor.continueAfterQuestions) {
      const resumedRequest = await host.toolExecutor.continueAfterQuestions(activeRequest, answers);
      if (resumedRequest !== undefined) {
        activeRequest = resumedRequest;
      } else {
        const formatted = host.formatAskQuestionsToolOutput(answers);
        return { ok: true, value: parseValueOrText(formatted) };
      }
    } else {
      const formatted = host.formatAskQuestionsToolOutput(answers);
      return { ok: true, value: parseValueOrText(formatted) };
    }
  } else {
    const describedApproval =
      preGate.kind === "needs-approval" && decision.kind === "allowed"
        ? await host.toolExecutor.describeApproval?.(activeRequest)
        : undefined;
    const resolution = resolveApprovalGateAfterAuthorize(preGate, decision, describedApproval);

    if (resolution?.kind === "denied") {
      return { ok: false, error: resolution.reason };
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
              toolName: call.canonicalName,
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
          return { ok: false, error: denyText };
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

  if (failed && shellResult === undefined) {
    return { ok: false, error: output.summaryText };
  }

  const images: CodeModeImageAttachment[] = [];
  for (const part of output.content) {
    if (part.type === "image" && part.path) {
      images.push({ kind: "local-path", path: part.path });
    }
  }

  if (call.canonicalName.startsWith("mcp:")) {
    return unwrapMcpToolResultForCodeMode(output.summaryText, images);
  }

  return {
    ok: true,
    value: parseValueOrText(output.summaryText),
    ...(images.length > 0 ? { images } : {}),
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
    const parsedArgs =
      typeof call.args === "object" && call.args !== null && !Array.isArray(call.args)
        ? (call.args as JsonObject)
        : {};
    const delayReq = parseDelayRequest(parsedArgs);
    const delayResult = await host.backgroundTasks.manager.delay(
      delayReq,
      host.backgroundTasks.scope,
      call.signal,
    );
    return createToolExecutionTextOutput(
      JSON.stringify({
        elapsed_seconds: delayResult.elapsedSeconds,
        ...(delayResult.task
          ? {
              task_id: delayResult.task.id,
              status: delayResult.task.status,
              output_path: delayResult.task.outputPath,
            }
          : {}),
      }),
    );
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
      ...(taskContext
        ? {
            onOutputChunk: async (chunk: string) => {
              await taskContext.writeOutput(chunk);
            },
          }
        : {}),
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
