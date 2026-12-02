import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import {
  computeCodeModeOutputBudgetBytes,
  DEFAULT_CODE_MODE_BASE_OUTPUT_BYTES,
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

export const DEFAULT_CODE_MODE_TIMEOUT_MS = 120_000;
export const DEFAULT_CODE_MODE_MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;
export const DEFAULT_CODE_MODE_MAX_OUTPUT_BYTES = DEFAULT_CODE_MODE_BASE_OUTPUT_BYTES;
export const DEFAULT_CODE_MODE_MAX_TOOL_CALLS = 200;
export const DEFAULT_CODE_MODE_MAX_LOG_ENTRIES = 200;
const HARD_KILL_GRACE_MS = 300;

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

export async function executeCodeMode(
  options: CodeModeExecuteOptions,
): Promise<CodeModeExecutionResult> {
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? DEFAULT_CODE_MODE_TIMEOUT_MS;
  const memoryLimitBytes = options.memoryLimitBytes ?? DEFAULT_CODE_MODE_MEMORY_LIMIT_BYTES;
  const maxOutputBytes = options.maxOutputBytes;
  const maxToolCalls = options.maxToolCalls ?? DEFAULT_CODE_MODE_MAX_TOOL_CALLS;
  const maxLogEntries = options.maxLogEntries ?? DEFAULT_CODE_MODE_MAX_LOG_ENTRIES;
  const maxBoundaryPayloadBytes = options.maxBoundaryPayloadBytes ?? DEFAULT_MAX_BOUNDARY_BYTES;

  if (options.signal?.aborted) {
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

  const interruptBuffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const interruptFlag = new Int32Array(interruptBuffer);
  const workerData: SandboxWorkerInitData = {
    code: options.code,
    tools: [...options.tools],
    memoryLimitBytes,
    maxToolCalls,
    maxLogEntries,
    maxBoundaryPayloadBytes,
    interruptBuffer,
  };

  const worker = new Worker(resolveSandboxWorkerUrl(), {
    workerData,
  });

  const allowedToolSet = new Set(
    options.tools
      .filter((tool) => tool.canonicalName !== "execute" && tool.jsPath !== "execute")
      .map((tool) => tool.canonicalName),
  );

  const logs: CodeModeLogEntry[] = [];
  const toolCalls: CodeModeToolCallRecord[] = [];
  const images: CodeModeImageAttachment[] = [];
  const inFlightControllers = new Map<number, AbortController>();

  return new Promise<CodeModeExecutionResult>((resolve) => {
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let hardKillTimer: NodeJS.Timeout | undefined;

    const cancelAllInFlight = () => {
      for (const controller of inFlightControllers.values()) {
        controller.abort();
      }
      inFlightControllers.clear();
    };

    const finish = (payload: {
      ok: boolean;
      hasValue: boolean;
      value?: unknown;
      error?: CodeModeExecutionError;
      finalLogs?: CodeModeLogEntry[];
      warnings?: string[];
    }) => {
      if (settled) return;
      settled = true;

      deadlineTimer.dispose();
      if (hardKillTimer) {
        clearTimeout(hardKillTimer);
        hardKillTimer = undefined;
      }
      options.signal?.removeEventListener("abort", handleAbort);
      cancelAllInFlight();
      void worker.terminate();

      const finalLogs = payload.finalLogs ?? logs;
      const warnings = payload.warnings ?? [];
      let finalError = payload.error;
      if (!payload.ok) {
        if (aborted) {
          finalError = {
            name: "AbortError",
            message: "Code Mode execution was aborted.",
            code: "Aborted",
          };
        } else if (timedOut) {
          finalError = {
            name: "TimeoutError",
            message: `Code Mode execution exceeded timeout of ${timeoutMs}ms.`,
            code: "Timeout",
          };
        }
      }

      const effectiveMaxOutputBytes =
        maxOutputBytes ?? computeCodeModeOutputBudgetBytes(toolCalls.length);
      const formatInput = {
        ok: payload.ok,
        hasValue: payload.hasValue,
        ...(payload.hasValue ? { value: payload.value } : {}),
        ...(finalError ? { error: finalError } : {}),
        logs: finalLogs,
        warnings,
        toolCalls,
        maxOutputBytes: effectiveMaxOutputBytes,
      };

      const finishWithFormatted = (
        formatted: ReturnType<typeof formatCodeModeExecutionOutput>,
      ): void => {
        resolve({
          ok: payload.ok,
          ...(payload.ok && payload.hasValue ? { value: payload.value } : {}),
          ...(finalError ? { error: finalError } : {}),
          logs: finalLogs,
          warnings,
          truncated: formatted.truncated,
          toolCalls,
          images,
          durationMs: Date.now() - startedAt,
          formattedText: formatted.formattedText,
          fullFormattedText: formatted.fullFormattedText,
        });
      };

      const initialFormatted = formatCodeModeExecutionOutput(formatInput);
      if (initialFormatted.truncated && options.persistOutputArchive) {
        void options
          .persistOutputArchive(initialFormatted.fullFormattedText)
          .catch(() => undefined)
          .then((archivePath) => {
            if (!archivePath) {
              finishWithFormatted(initialFormatted);
              return;
            }
            finishWithFormatted(
              formatCodeModeExecutionOutput({
                ...formatInput,
                archivePath,
              }),
            );
          });
        return;
      }

      finishWithFormatted(initialFormatted);
    };

    const triggerInterruptAndHardKill = (reason: "timeout" | "abort") => {
      if (settled) return;
      if (reason === "timeout") timedOut = true;
      if (reason === "abort") aborted = true;
      Atomics.store(interruptFlag, 0, 1);
      cancelAllInFlight();
      if (!hardKillTimer) {
        hardKillTimer = setTimeout(() => {
          finish({
            ok: false,
            hasValue: false,
          });
        }, HARD_KILL_GRACE_MS);
      }
    };

    const deadlineTimer = new PauseableDeadlineTimer(timeoutMs, () => {
      triggerInterruptAndHardKill("timeout");
    });

    const handleAbort = () => {
      triggerInterruptAndHardKill("abort");
    };
    options.signal?.addEventListener("abort", handleAbort, { once: true });

    worker.on("message", (msg: WorkerToHostMessage) => {
      if (settled) return;

      if (msg.type === "log") {
        logs.push(msg.entry);
        options.onLog?.(msg.entry);
        return;
      }

      if (msg.type === "cancel-pending-calls") {
        for (const callId of msg.callIds) {
          const controller = inFlightControllers.get(callId);
          if (controller) {
            controller.abort();
            inFlightControllers.delete(callId);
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
        finish({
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
        void handleWorkerToolCall(msg);
      }
    });

    worker.on("error", (error: unknown) => {
      finish({
        ok: false,
        hasValue: false,
        error: {
          name: error instanceof Error && error.name ? error.name : "Error",
          message: error instanceof Error ? error.message : String(error),
          code: "RuntimeError",
        },
      });
    });

    worker.on("exit", (exitCode) => {
      if (!settled) {
        finish({
          ok: false,
          hasValue: false,
          error: {
            name: "RuntimeError",
            message: `Sandbox worker exited unexpectedly with code ${exitCode}.`,
            code: "RuntimeError",
          },
        });
      }
    });

    async function handleWorkerToolCall(
      msg: Extract<WorkerToHostMessage, { type: "tool-call" }>,
    ): Promise<void> {
      const callStartedAt = Date.now();

      const reply = (response: HostToWorkerMessage) => {
        if (!settled) {
          try {
            // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node worker_threads Worker.postMessage takes no targetOrigin.
            worker.postMessage(response);
          } catch {
            // Worker already closed.
          }
        }
      };

      if (!allowedToolSet.has(msg.canonicalName)) {
        const errorMessage = `Unknown tool "${msg.jsPath}" (${msg.canonicalName}).`;
        const record: CodeModeToolCallRecord = {
          callId: msg.callId,
          canonicalName: msg.canonicalName,
          jsPath: msg.jsPath,
          status: "error",
          durationMs: 0,
          errorMessage,
        };
        toolCalls.push(record);
        options.onToolCallEnd?.(record);
        reply({ type: "tool-result", callId: msg.callId, ok: false, error: errorMessage });
        return;
      }

      let args: unknown;
      try {
        args = JSON.parse(msg.argsJson);
        assertJsonBoundaryValue(args, {
          maxBytes: maxBoundaryPayloadBytes,
          label: `arguments for ${msg.jsPath}`,
        });
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        const record: CodeModeToolCallRecord = {
          callId: msg.callId,
          canonicalName: msg.canonicalName,
          jsPath: msg.jsPath,
          status: "error",
          durationMs: 0,
          errorMessage,
        };
        toolCalls.push(record);
        options.onToolCallEnd?.(record);
        reply({ type: "tool-result", callId: msg.callId, ok: false, error: errorMessage });
        return;
      }

      const callController = new AbortController();
      inFlightControllers.set(msg.callId, callController);
      options.onToolCallStart?.({
        callId: msg.callId,
        canonicalName: msg.canonicalName,
        jsPath: msg.jsPath,
        args,
      });

      let timerPausedByThisCall = false;
      const setTimerPaused = (paused: boolean) => {
        if (paused === timerPausedByThisCall) return;
        timerPausedByThisCall = paused;
        if (paused) {
          deadlineTimer.pause();
        } else {
          deadlineTimer.resume();
        }
      };

      try {
        const result = await options.invokeTool({
          callId: msg.callId,
          canonicalName: msg.canonicalName,
          jsPath: msg.jsPath,
          args,
          signal: callController.signal,
          setTimerPaused,
        });

        const durationMs = Date.now() - callStartedAt;
        if (result.images) {
          for (const img of result.images) {
            if (isSafeImageAttachment(img)) {
              images.push(img);
            }
          }
        }

        if (callController.signal.aborted) {
          const record: CodeModeToolCallRecord = {
            callId: msg.callId,
            canonicalName: msg.canonicalName,
            jsPath: msg.jsPath,
            status: "aborted",
            durationMs,
            errorMessage: "Aborted",
          };
          toolCalls.push(record);
          options.onToolCallEnd?.(record);
          reply({
            type: "tool-result",
            callId: msg.callId,
            ok: false,
            error: "Tool call aborted.",
          });
          return;
        }

        if (!result.ok) {
          const errorMessage = result.error ?? `Tool ${msg.jsPath} failed.`;
          const record: CodeModeToolCallRecord = {
            callId: msg.callId,
            canonicalName: msg.canonicalName,
            jsPath: msg.jsPath,
            status: "error",
            durationMs,
            errorMessage,
          };
          toolCalls.push(record);
          options.onToolCallEnd?.(record);
          reply({ type: "tool-result", callId: msg.callId, ok: false, error: errorMessage });
          return;
        }

        let valueJson: string | undefined;
        if (result.value !== undefined) {
          valueJson = assertJsonBoundaryValue(result.value, {
            maxBytes: maxBoundaryPayloadBytes,
            label: `result of ${msg.jsPath}`,
          });
        }

        const record: CodeModeToolCallRecord = {
          callId: msg.callId,
          canonicalName: msg.canonicalName,
          jsPath: msg.jsPath,
          status: "ok",
          durationMs,
        };
        toolCalls.push(record);
        options.onToolCallEnd?.(record);
        reply({
          type: "tool-result",
          callId: msg.callId,
          ok: true,
          ...(valueJson !== undefined ? { valueJson } : {}),
        });
      } catch (error) {
        const durationMs = Date.now() - callStartedAt;
        const errorMessage = error instanceof Error ? error.message : String(error);
        const record: CodeModeToolCallRecord = {
          callId: msg.callId,
          canonicalName: msg.canonicalName,
          jsPath: msg.jsPath,
          status: callController.signal.aborted ? "aborted" : "error",
          durationMs,
          errorMessage,
        };
        toolCalls.push(record);
        options.onToolCallEnd?.(record);
        reply({ type: "tool-result", callId: msg.callId, ok: false, error: errorMessage });
      } finally {
        setTimerPaused(false);
        inFlightControllers.delete(msg.callId);
      }
    }
  });
}
