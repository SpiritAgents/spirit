import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import {
  computeCodeModeOutputBudgetBytes,
  formatCodeModeExecutionOutput,
} from "./format-result.js";
import { assertJsonBoundaryValue, DEFAULT_MAX_BOUNDARY_BYTES } from "./identifier.js";
import type {
  CodeModeExecuteOptions,
  CodeModeExecutionError,
  CodeModeExecutionResult,
  CodeModeImageAttachment,
  CodeModeLogEntry,
  CodeModeToolCallRecord,
} from "./types.js";
import type {
  HostToWorkerMessage,
  SandboxWorkerInitData,
  WorkerToHostMessage,
} from "./worker-protocol.js";

const DEFAULT_CODE_MODE_MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;
const DEFAULT_CODE_MODE_MAX_TOOL_CALLS = 200;
const DEFAULT_CODE_MODE_MAX_LOG_ENTRIES = 200;
const HARD_KILL_GRACE_MS = 300;

interface SettlementPayload {
  ok: boolean;
  hasValue: boolean;
  value?: unknown;
  error?: CodeModeExecutionError;
  finalLogs?: CodeModeLogEntry[];
  warnings?: string[];
}

function resolveSandboxWorkerUrl(): URL {
  const siblingJs = new URL("./sandbox-worker.js", import.meta.url);
  if (existsSync(fileURLToPath(siblingJs))) {
    return siblingJs;
  }
  // When tests run directly against TypeScript sources in `src/`, load the built dist worker
  // if available; otherwise Node 26 can execute the sibling `.ts` worker directly.
  const distJs = new URL("../dist/sandbox-worker.js", import.meta.url);
  if (existsSync(fileURLToPath(distJs))) {
    return distJs;
  }
  return new URL("./sandbox-worker.ts", import.meta.url);
}

function isSafeImageAttachment(attachment: CodeModeImageAttachment): boolean {
  if (attachment.kind === "base64") {
    return attachment.data.length > 0 && /^image\/[a-z0-9.+-]+$/iu.test(attachment.mimeType);
  }
  const trimmed = attachment.path.trim();
  if (!trimmed) return false;
  // Never allow remote http(s) URLs through image attachments.
  if (/^https?:\/\//iu.test(trimmed)) {
    return false;
  }
  return true;
}

class PauseableDeadlineTimer {
  private remainingMs: number;
  private startedAt: number | undefined;
  private timer: NodeJS.Timeout | undefined;
  private pauseCount = 0;
  private fired = false;
  private readonly onTimeout: () => void;

  constructor(budgetMs: number, onTimeout: () => void) {
    this.remainingMs = Math.max(budgetMs, 1);
    this.onTimeout = onTimeout;
    this.startTick();
  }

  pause(): void {
    this.pauseCount += 1;
    if (this.pauseCount === 1 && !this.fired) {
      this.stopTick();
    }
  }

  resume(): void {
    if (this.pauseCount === 0) return;
    this.pauseCount -= 1;
    if (this.pauseCount === 0 && !this.fired) {
      this.startTick();
    }
  }

  dispose(): void {
    this.fired = true;
    this.stopTick();
  }

  private startTick(): void {
    if (this.fired || this.timer) return;
    this.startedAt = Date.now();
    this.timer = setTimeout(() => {
      this.fired = true;
      this.timer = undefined;
      this.onTimeout();
    }, this.remainingMs);
  }

  private stopTick(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.startedAt !== undefined) {
      const elapsed = Date.now() - this.startedAt;
      this.remainingMs = Math.max(this.remainingMs - elapsed, 1);
      this.startedAt = undefined;
    }
  }
}

function buildAbortedBeforeStartResult(maxOutputBytes?: number): CodeModeExecutionResult {
  const error: CodeModeExecutionError = {
    name: "AbortError",
    message: "Execution aborted before starting.",
    code: "Aborted",
  };
  const formatted = formatCodeModeExecutionOutput({
    ok: false,
    hasValue: false,
    error,
    logs: [],
    warnings: [],
    toolCalls: [],
    maxOutputBytes: maxOutputBytes ?? computeCodeModeOutputBudgetBytes(0),
  });
  return {
    ok: false,
    error,
    logs: [],
    warnings: [],
    truncated: formatted.truncated,
    toolCalls: [],
    images: [],
    durationMs: 0,
    formattedText: formatted.formattedText,
    fullFormattedText: formatted.fullFormattedText,
  };
}

function resolveFinalError(
  payload: SettlementPayload,
  aborted: boolean,
  timedOut: boolean,
  timeoutMs: number | undefined,
): CodeModeExecutionError | undefined {
  if (payload.ok) {
    return payload.error;
  }
  if (aborted) {
    return {
      name: "AbortError",
      message: "Code Mode execution was aborted.",
      code: "Aborted",
    };
  }
  if (timedOut) {
    return {
      name: "TimeoutError",
      message: `Code Mode execution exceeded timeout of ${timeoutMs}ms.`,
      code: "Timeout",
    };
  }
  return payload.error;
}

function reportArchiveError(options: CodeModeExecuteOptions, error: unknown): void {
  if (options.onArchiveError) {
    options.onArchiveError(error);
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  console.warn(`[code-mode] Failed to persist truncated output archive: ${message}`);
}

class CodeModeWorkerSession {
  private readonly startedAt = Date.now();
  private readonly maxBoundaryPayloadBytes: number;
  private readonly allowedToolSet: Set<string>;
  private readonly interruptFlag: Int32Array;
  private readonly worker: Worker;
  private readonly logs: CodeModeLogEntry[] = [];
  private readonly toolCalls: CodeModeToolCallRecord[] = [];
  private readonly images: CodeModeImageAttachment[] = [];
  private readonly inFlightControllers = new Map<number, AbortController>();
  private readonly deadlineTimer: PauseableDeadlineTimer | undefined;

  private settled = false;
  private timedOut = false;
  private aborted = false;
  private hardKillTimer: NodeJS.Timeout | undefined;
  private resolveResult!: (result: CodeModeExecutionResult) => void;

  private readonly handleAbort = (): void => {
    this.triggerInterruptAndHardKill("abort");
  };

  constructor(private readonly options: CodeModeExecuteOptions) {
    const memoryLimitBytes = options.memoryLimitBytes ?? DEFAULT_CODE_MODE_MEMORY_LIMIT_BYTES;
    const maxToolCalls = options.maxToolCalls ?? DEFAULT_CODE_MODE_MAX_TOOL_CALLS;
    const maxLogEntries = options.maxLogEntries ?? DEFAULT_CODE_MODE_MAX_LOG_ENTRIES;
    this.maxBoundaryPayloadBytes = options.maxBoundaryPayloadBytes ?? DEFAULT_MAX_BOUNDARY_BYTES;

    const interruptBuffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
    this.interruptFlag = new Int32Array(interruptBuffer);
    const workerData: SandboxWorkerInitData = {
      code: options.code,
      tools: [...options.tools],
      memoryLimitBytes,
      maxToolCalls,
      maxLogEntries,
      maxBoundaryPayloadBytes: this.maxBoundaryPayloadBytes,
      interruptBuffer,
    };

    this.worker = new Worker(resolveSandboxWorkerUrl(), { workerData });
    this.allowedToolSet = new Set(
      options.tools
        .filter((tool) => tool.canonicalName !== "execute" && tool.jsPath !== "execute")
        .map((tool) => tool.canonicalName),
    );
    this.deadlineTimer =
      options.timeoutMs === undefined
        ? undefined
        : new PauseableDeadlineTimer(options.timeoutMs, () => {
            this.triggerInterruptAndHardKill("timeout");
          });
  }

  run(): Promise<CodeModeExecutionResult> {
    return new Promise<CodeModeExecutionResult>((resolve) => {
      this.resolveResult = resolve;
      this.options.signal?.addEventListener("abort", this.handleAbort, { once: true });
      this.worker.on("message", (msg: WorkerToHostMessage) => this.handleWorkerMessage(msg));
      this.worker.on("error", (error: unknown) => this.handleWorkerError(error));
      this.worker.on("exit", (exitCode) => this.handleWorkerExit(exitCode));
    });
  }

  private cancelAllInFlight(): void {
    for (const controller of this.inFlightControllers.values()) {
      controller.abort();
    }
    this.inFlightControllers.clear();
  }

  private triggerInterruptAndHardKill(reason: "timeout" | "abort"): void {
    if (this.settled) return;
    if (reason === "timeout") this.timedOut = true;
    if (reason === "abort") this.aborted = true;
    Atomics.store(this.interruptFlag, 0, 1);
    this.cancelAllInFlight();
    if (!this.hardKillTimer) {
      this.hardKillTimer = setTimeout(() => {
        this.finish({ ok: false, hasValue: false });
      }, HARD_KILL_GRACE_MS);
    }
  }

  private handleWorkerMessage(msg: WorkerToHostMessage): void {
    if (this.settled) return;

    if (msg.type === "log") {
      this.logs.push(msg.entry);
      this.options.onLog?.(msg.entry);
      return;
    }

    if (msg.type === "cancel-pending-calls") {
      for (const callId of msg.callIds) {
        const controller = this.inFlightControllers.get(callId);
        if (controller) {
          controller.abort();
          this.inFlightControllers.delete(callId);
        }
      }
      return;
    }

    if (msg.type === "done") {
      let parsedValue: unknown;
      if (msg.ok && msg.hasValue && msg.valueJson !== undefined) {
        try {
          parsedValue = JSON.parse(msg.valueJson);
        } catch {
          parsedValue = msg.valueJson;
        }
      }
      this.finish({
        ok: msg.ok,
        hasValue: msg.hasValue,
        ...(msg.hasValue ? { value: parsedValue } : {}),
        ...(msg.error ? { error: msg.error } : {}),
        finalLogs: msg.logs,
        warnings: msg.warnings,
      });
      return;
    }

    if (msg.type === "tool-call") {
      void this.handleWorkerToolCall(msg);
    }
  }

  private handleWorkerError(error: unknown): void {
    this.finish({
      ok: false,
      hasValue: false,
      error: {
        name: error instanceof Error && error.name ? error.name : "Error",
        message: error instanceof Error ? error.message : String(error),
        code: "RuntimeError",
      },
    });
  }

  private handleWorkerExit(exitCode: number): void {
    if (!this.settled) {
      this.finish({
        ok: false,
        hasValue: false,
        error: {
          name: "RuntimeError",
          message: `Sandbox worker exited unexpectedly with code ${exitCode}.`,
          code: "RuntimeError",
        },
      });
    }
  }

  private replyToWorker(response: HostToWorkerMessage): void {
    if (this.settled) return;
    try {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node worker_threads Worker.postMessage takes no targetOrigin.
      this.worker.postMessage(response);
    } catch {
      // Worker already closed.
    }
  }

  private recordToolCallOutcome(
    record: CodeModeToolCallRecord,
    response: HostToWorkerMessage,
  ): void {
    this.toolCalls.push(record);
    this.options.onToolCallEnd?.(record);
    this.replyToWorker(response);
  }

  private parseValidatedToolArgs(
    msg: Extract<WorkerToHostMessage, { type: "tool-call" }>,
  ): { ok: true; args: unknown } | { ok: false; errorMessage: string } {
    if (!this.allowedToolSet.has(msg.canonicalName)) {
      return {
        ok: false,
        errorMessage: `Unknown tool "${msg.jsPath}" (${msg.canonicalName}).`,
      };
    }
    try {
      const args = JSON.parse(msg.argsJson);
      assertJsonBoundaryValue(args, {
        maxBytes: this.maxBoundaryPayloadBytes,
        label: `arguments for ${msg.jsPath}`,
      });
      return { ok: true, args };
    } catch (error) {
      return {
        ok: false,
        errorMessage: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async handleWorkerToolCall(
    msg: Extract<WorkerToHostMessage, { type: "tool-call" }>,
  ): Promise<void> {
    const callStartedAt = Date.now();
    const parsedArgs = this.parseValidatedToolArgs(msg);
    if (!parsedArgs.ok) {
      this.recordToolCallOutcome(
        {
          callId: msg.callId,
          canonicalName: msg.canonicalName,
          jsPath: msg.jsPath,
          status: "error",
          durationMs: 0,
          errorMessage: parsedArgs.errorMessage,
        },
        { type: "tool-result", callId: msg.callId, ok: false, error: parsedArgs.errorMessage },
      );
      return;
    }

    const callController = new AbortController();
    this.inFlightControllers.set(msg.callId, callController);
    this.options.onToolCallStart?.({
      callId: msg.callId,
      canonicalName: msg.canonicalName,
      jsPath: msg.jsPath,
      args: parsedArgs.args,
    });

    let timerPausedByThisCall = false;
    const setTimerPaused = (paused: boolean) => {
      if (paused === timerPausedByThisCall) return;
      timerPausedByThisCall = paused;
      if (paused) {
        this.deadlineTimer?.pause();
      } else {
        this.deadlineTimer?.resume();
      }
    };

    try {
      const result = await this.options.invokeTool({
        callId: msg.callId,
        canonicalName: msg.canonicalName,
        jsPath: msg.jsPath,
        args: parsedArgs.args,
        signal: callController.signal,
        setTimerPaused,
      });
      this.completeWorkerToolCall(msg, callController, callStartedAt, result);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.recordToolCallOutcome(
        {
          callId: msg.callId,
          canonicalName: msg.canonicalName,
          jsPath: msg.jsPath,
          status: callController.signal.aborted ? "aborted" : "error",
          durationMs: Date.now() - callStartedAt,
          errorMessage,
        },
        { type: "tool-result", callId: msg.callId, ok: false, error: errorMessage },
      );
    } finally {
      setTimerPaused(false);
      this.inFlightControllers.delete(msg.callId);
    }
  }

  private completeWorkerToolCall(
    msg: Extract<WorkerToHostMessage, { type: "tool-call" }>,
    callController: AbortController,
    callStartedAt: number,
    result: Awaited<ReturnType<CodeModeExecuteOptions["invokeTool"]>>,
  ): void {
    const durationMs = Date.now() - callStartedAt;
    if (result.images) {
      for (const img of result.images) {
        if (isSafeImageAttachment(img)) {
          this.images.push(img);
        }
      }
    }

    if (callController.signal.aborted) {
      this.recordToolCallOutcome(
        {
          callId: msg.callId,
          canonicalName: msg.canonicalName,
          jsPath: msg.jsPath,
          status: "aborted",
          durationMs,
          errorMessage: "Aborted",
        },
        { type: "tool-result", callId: msg.callId, ok: false, error: "Tool call aborted." },
      );
      return;
    }

    if (!result.ok) {
      const errorMessage = result.error ?? `Tool ${msg.jsPath} failed.`;
      this.recordToolCallOutcome(
        {
          callId: msg.callId,
          canonicalName: msg.canonicalName,
          jsPath: msg.jsPath,
          status: "error",
          durationMs,
          errorMessage,
        },
        { type: "tool-result", callId: msg.callId, ok: false, error: errorMessage },
      );
      return;
    }

    const valueJson =
      result.value !== undefined
        ? assertJsonBoundaryValue(result.value, {
            maxBytes: this.maxBoundaryPayloadBytes,
            label: `result of ${msg.jsPath}`,
          })
        : undefined;

    this.recordToolCallOutcome(
      {
        callId: msg.callId,
        canonicalName: msg.canonicalName,
        jsPath: msg.jsPath,
        status: "ok",
        durationMs,
      },
      {
        type: "tool-result",
        callId: msg.callId,
        ok: true,
        ...(valueJson !== undefined ? { valueJson } : {}),
      },
    );
  }

  private finish(payload: SettlementPayload): void {
    if (this.settled) return;
    this.settled = true;

    this.deadlineTimer?.dispose();
    if (this.hardKillTimer) {
      clearTimeout(this.hardKillTimer);
      this.hardKillTimer = undefined;
    }
    this.options.signal?.removeEventListener("abort", this.handleAbort);
    this.cancelAllInFlight();
    void this.worker.terminate();

    const finalLogs = payload.finalLogs ?? this.logs;
    const warnings = payload.warnings ?? [];
    const finalError = resolveFinalError(
      payload,
      this.aborted,
      this.timedOut,
      this.options.timeoutMs,
    );

    const effectiveMaxOutputBytes =
      this.options.maxOutputBytes ?? computeCodeModeOutputBudgetBytes(this.toolCalls.length);
    const formatInput = {
      ok: payload.ok,
      hasValue: payload.hasValue,
      ...(payload.hasValue ? { value: payload.value } : {}),
      ...(finalError ? { error: finalError } : {}),
      logs: finalLogs,
      warnings,
      toolCalls: this.toolCalls,
      maxOutputBytes: effectiveMaxOutputBytes,
    };

    const resolveFormatted = (
      formatted: ReturnType<typeof formatCodeModeExecutionOutput>,
    ): void => {
      this.resolveResult({
        ok: payload.ok,
        ...(payload.ok && payload.hasValue ? { value: payload.value } : {}),
        ...(finalError ? { error: finalError } : {}),
        logs: finalLogs,
        warnings,
        truncated: formatted.truncated,
        toolCalls: this.toolCalls,
        images: this.images,
        durationMs: Date.now() - this.startedAt,
        formattedText: formatted.formattedText,
        fullFormattedText: formatted.fullFormattedText,
      });
    };

    const initialFormatted = formatCodeModeExecutionOutput(formatInput);
    if (initialFormatted.truncated && this.options.persistOutputArchive) {
      void this.options
        .persistOutputArchive(initialFormatted.fullFormattedText)
        .catch((error: unknown) => {
          reportArchiveError(this.options, error);
          return undefined;
        })
        .then((archivePath) => {
          if (!archivePath) {
            resolveFormatted(initialFormatted);
            return;
          }
          resolveFormatted(
            formatCodeModeExecutionOutput({
              ...formatInput,
              archivePath,
            }),
          );
        });
      return;
    }

    resolveFormatted(initialFormatted);
  }
}

export async function executeCodeMode(
  options: CodeModeExecuteOptions,
): Promise<CodeModeExecutionResult> {
  if (options.signal?.aborted) {
    return buildAbortedBeforeStartResult(options.maxOutputBytes);
  }
  return new CodeModeWorkerSession(options).run();
}
