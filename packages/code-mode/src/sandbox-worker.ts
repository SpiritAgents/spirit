import { parentPort, receiveMessageOnPort, workerData } from "node:worker_threads";

import {
  EvalFlags,
  Intrinsics,
  MAX_STACK_SIZE,
  QuickJS,
  type Deferred,
  type JSValueHandle,
} from "quickjs-wasi";

import type { CodeModeErrorCode, CodeModeExecutionError, CodeModeLogEntry } from "./types.js";
import {
  DESCRIBE_STATE_CANCELLED,
  DESCRIBE_STATE_READY,
  DESCRIBE_STATE_WAITING,
  MAX_DESCRIBE_REQUEST_BYTES,
  WORKER_CONTROL_DESCRIBE_SLOT,
  WORKER_CONTROL_INTERRUPT_SLOT,
  type DescribeResponseMessage,
  type HostToWorkerMessage,
  type SandboxWorkerBootstrapData,
  type WorkerToHostMessage,
} from "./worker-protocol.js";

const DESCRIBE_WAIT_SLICE_MS = 50;

function post(message: WorkerToHostMessage): void {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node worker_threads MessagePort.postMessage takes no targetOrigin.
  parentPort?.postMessage(message);
}

function parseErrorLocation(stack: string | undefined): { line?: number; column?: number } {
  if (!stack) return {};
  const match = /<execute>:(\d+)(?::(\d+))?/u.exec(stack);
  if (!match) return {};
  const line = Number.parseInt(match[1] ?? "", 10);
  const column = match[2] ? Number.parseInt(match[2], 10) : undefined;
  return {
    ...(Number.isFinite(line) ? { line } : {}),
    ...(column !== undefined && Number.isFinite(column) ? { column } : {}),
  };
}

function classifyError(name: string, message: string, interrupted: boolean): CodeModeErrorCode {
  const lower = `${name} ${message}`.toLowerCase();
  if (lower.includes("out of memory")) {
    return "OutOfMemory";
  }
  if (interrupted || lower.includes("interrupted")) {
    return "Timeout";
  }
  if (name === "SyntaxError") {
    return "SyntaxError";
  }
  if (lower.includes("unknown tool")) {
    return "UnknownTool";
  }
  if (lower.includes("maximum tool call limit")) {
    return "ToolCallLimitExceeded";
  }
  if (lower.includes("boundary") || lower.includes("nesting exceeds maximum depth")) {
    return "BoundaryViolation";
  }
  return "RuntimeError";
}

function extractErrorFromHandle(
  vm: QuickJS,
  handle: JSValueHandle,
  interrupted: boolean,
): CodeModeExecutionError {
  try {
    const dumped = vm.dump(handle);
    if (dumped instanceof Error) {
      const name = dumped.name || "Error";
      const message = dumped.message || String(dumped);
      return {
        name,
        message,
        code: classifyError(name, message, interrupted),
        ...parseErrorLocation(dumped.stack),
      };
    }
    if (typeof dumped === "object" && dumped !== null) {
      const record = dumped as Record<string, unknown>;
      const name = typeof record.name === "string" && record.name ? record.name : "Error";
      const message =
        typeof record.message === "string" && record.message
          ? record.message
          : safeStringify(record);
      const stack = typeof record.stack === "string" ? record.stack : undefined;
      return {
        name,
        message,
        code: classifyError(name, message, interrupted),
        ...parseErrorLocation(stack),
      };
    }
    const text = typeof dumped === "string" ? dumped : String(dumped);
    return {
      name: "Error",
      message: text,
      code: classifyError("Error", text, interrupted),
    };
  } catch {
    return {
      name: "Error",
      message: interrupted ? "Execution interrupted." : "Unhandled guest exception.",
      code: interrupted ? "Timeout" : "RuntimeError",
    };
  }
}

function extractErrorFromHostException(
  error: unknown,
  interrupted: boolean,
): CodeModeExecutionError {
  if (error instanceof Error) {
    const name = error.name || "Error";
    const message = error.message || String(error);
    return {
      name,
      message,
      code: classifyError(name, message, interrupted),
      ...parseErrorLocation(error.stack),
    };
  }
  const message = String(error);
  return {
    name: "Error",
    message,
    code: classifyError("Error", message, interrupted),
  };
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function wrapGuestCode(vm: QuickJS, code: string): string {
  const trimmed = code.trim();
  if (!trimmed) {
    return "(async () => { return undefined; })()";
  }

  // Single expressions return their value implicitly.
  const exprCandidate = `(async () => (${code}\n))`;
  try {
    const compiled = vm.evalCode(
      exprCandidate,
      "<execute>",
      EvalFlags.STRICT | EvalFlags.COMPILE_ONLY,
    );
    compiled.dispose();
    return `${exprCandidate}()`;
  } catch {
    // Keep the opening brace on line one so stack traces match guest source lines.
    return `(async () => {${code}\n})()`;
  }
}

function serializeGuestValue(
  vm: QuickJS,
  handle: JSValueHandle,
  maxBytes: number,
): { hasValue: boolean; valueJson?: string; error?: CodeModeExecutionError } {
  if (handle.isUndefined) {
    return { hasValue: false };
  }

  try {
    const dumped = vm.dump(handle);
    if (dumped === undefined) {
      return { hasValue: false };
    }
    const serialized = JSON.stringify(dumped);
    if (serialized === undefined) {
      return { hasValue: false };
    }
    const bytes = Buffer.byteLength(serialized, "utf8");
    if (bytes > maxBytes) {
      return {
        hasValue: true,
        valueJson: JSON.stringify(
          `${serialized.slice(0, Math.max(1024, Math.floor(maxBytes / 2)))}… [return value truncated from ${bytes} bytes]`,
        ),
      };
    }
    return { hasValue: true, valueJson: serialized };
  } catch (error) {
    return {
      hasValue: false,
      error: {
        name: "TypeError",
        message: `Return value could not be serialized across sandbox boundary: ${
          error instanceof Error ? error.message : String(error)
        }`,
        code: "BoundaryViolation",
      },
    };
  }
}

type RunRequestMessage = Extract<HostToWorkerMessage, { type: "run" }>;
type ToolResultMessage = Extract<HostToWorkerMessage, { type: "tool-result" }>;

interface ActiveRunDispatcher {
  readonly runId: number;
  handleToolResult: (msg: ToolResultMessage) => void;
}

function startWorkerLoop(): void {
  if (!parentPort) {
    throw new Error("sandbox-worker must be executed inside a Worker thread.");
  }

  const bootstrap = workerData as SandboxWorkerBootstrapData;
  const control = new Int32Array(bootstrap.controlBuffer);
  const describePort = bootstrap.describePort;
  let activeRun: ActiveRunDispatcher | undefined;

  const isInterrupted = (): boolean => Atomics.load(control, WORKER_CONTROL_INTERRUPT_SLOT) !== 0;

  const executeRun = async (run: RunRequestMessage): Promise<void> => {
    const runId = run.runId;
    const logs: CodeModeLogEntry[] = [];
    const warnings: string[] = [];
    const unhandledRejections = new Map<number, string>();
    const pendingCalls = new Map<number, Deferred>();
    let logTruncatedWarned = false;
    let nextCallId = 1;
    let nextDescribeRequestId = 1;
    let totalToolCalls = 0;
    let finished = false;
    let describeCancelled = false;
    let vm: QuickJS | undefined;

    // Drain any stray describe reply before starting a fresh execution.
    while (receiveMessageOnPort(describePort) !== undefined) {
      // discard
    }

    const finalize = (
      payload: Omit<Extract<WorkerToHostMessage, { type: "done" }>, "type" | "runId" | "reusable">,
      canReuse: boolean,
    ) => {
      if (finished) return;
      finished = true;

      if (activeRun?.runId === runId) {
        activeRun = undefined;
      }

      for (const message of unhandledRejections.values()) {
        warnings.push(message);
      }
      unhandledRejections.clear();

      if (pendingCalls.size > 0) {
        const orphanedEntries = [...pendingCalls.entries()];
        const orphanedIds = orphanedEntries.map(([callId]) => callId);
        pendingCalls.clear();
        if (vm) {
          for (const [, deferred] of orphanedEntries) {
            if (!isInterrupted()) {
              try {
                deferred.resolve(vm.undefined);
              } catch {
                // VM may already be unwinding or out of memory; dispose() will release it.
              }
            }
            try {
              deferred.handle.dispose();
            } catch {
              // Ignore handle disposal failures during teardown.
            }
          }
        }
        warnings.push(
          `Cancelled ${orphanedIds.length} unawaited tool call(s) when the script exited.`,
        );
        post({ type: "cancel-pending-calls", runId, callIds: orphanedIds });
      }

      let disposedCleanly = true;
      if (vm) {
        const toDispose = vm;
        vm = undefined;
        try {
          toDispose.dispose();
        } catch {
          disposedCleanly = false;
        }
      }

      const fatalErrorCode =
        payload.error?.code === "OutOfMemory" ||
        payload.error?.code === "Timeout" ||
        payload.error?.code === "Aborted";
      const reusable =
        canReuse && disposedCleanly && !describeCancelled && !isInterrupted() && !fatalErrorCode;

      post({
        type: "done",
        runId,
        ...payload,
        logs,
        warnings,
        reusable,
      });
    };

    try {
      if (isInterrupted()) {
        finalize(
          {
            ok: false,
            hasValue: false,
            error: {
              name: "AbortError",
              message: "Execution interrupted before starting.",
              code: "Aborted",
            },
            logs,
            warnings,
          },
          false,
        );
        return;
      }

      const instance = await QuickJS.create({
        wasm: bootstrap.quickjsModule,
        extensions: [
          { name: "url", wasm: bootstrap.urlExtensionModule },
          { name: "encoding", wasm: bootstrap.encodingExtensionModule },
        ],
        memoryLimit: run.memoryLimitBytes,
        maxStackSize: MAX_STACK_SIZE,
        intrinsics: Intrinsics.ALL & ~Intrinsics.WEAK_REF,
        interruptHandler: isInterrupted,
        onUnhandledRejection: (
          promise: JSValueHandle,
          reason: JSValueHandle,
          isHandled: boolean,
        ) => {
          if (isHandled) {
            unhandledRejections.delete(promise.identity);
            return;
          }
          const err = extractErrorFromHandle(instance, reason, isInterrupted());
          unhandledRejections.set(
            promise.identity,
            `Unhandled promise rejection: ${err.name}: ${err.message}`,
          );
        },
      });
      vm = instance;

      // Register internal host callbacks (captured and removed by prelude immediately).
      const hostLogFn = instance.newFunction("__spiritHostLog", (levelHandle, textHandle) => {
        const rawLevel = levelHandle ? instance.dump(levelHandle) : "log";
        const level: CodeModeLogEntry["level"] =
          rawLevel === "info" || rawLevel === "warn" || rawLevel === "error" ? rawLevel : "log";
        const text = textHandle ? String(instance.dump(textHandle) ?? "") : "";
        if (logs.length < run.maxLogEntries) {
          const entry: CodeModeLogEntry = {
            level,
            text,
            timestampMs: Date.now(),
          };
          logs.push(entry);
          post({ type: "log", runId, entry });
        } else if (!logTruncatedWarned) {
          logTruncatedWarned = true;
          warnings.push(`Console output capped at ${run.maxLogEntries} entries.`);
        }
        return instance.undefined;
      });

      const hostDescribeFn = instance.newFunction("__spiritHostDescribe", (targetJsonHandle) => {
        const rawJson = targetJsonHandle ? String(instance.dump(targetJsonHandle) ?? '""') : '""';
        const maxDescribeBytes = Math.min(run.maxBoundaryPayloadBytes, MAX_DESCRIBE_REQUEST_BYTES);
        if (
          rawJson.length * 3 > maxDescribeBytes &&
          Buffer.byteLength(rawJson, "utf8") > maxDescribeBytes
        ) {
          throw new RangeError(
            `describe() argument exceeded maximum boundary size of ${maxDescribeBytes} bytes.`,
          );
        }
        if (isInterrupted()) {
          describeCancelled = true;
          throw new Error("Execution interrupted.");
        }

        const requestId = nextDescribeRequestId++;
        Atomics.store(control, WORKER_CONTROL_DESCRIBE_SLOT, DESCRIBE_STATE_WAITING);
        post({
          type: "describe-request",
          runId,
          requestId,
          targetJson: rawJson,
        });

        while (true) {
          const state = Atomics.load(control, WORKER_CONTROL_DESCRIBE_SLOT);
          if (state === DESCRIBE_STATE_READY) {
            break;
          }
          if (state === DESCRIBE_STATE_CANCELLED || isInterrupted()) {
            describeCancelled = true;
            throw new Error("Execution interrupted.");
          }
          Atomics.wait(
            control,
            WORKER_CONTROL_DESCRIBE_SLOT,
            DESCRIBE_STATE_WAITING,
            DESCRIBE_WAIT_SLICE_MS,
          );
        }

        const reply = receiveMessageOnPort(describePort)?.message as
          | DescribeResponseMessage
          | undefined;
        if (!reply || reply.runId !== runId || reply.requestId !== requestId) {
          describeCancelled = true;
          throw new Error("describe() host bridge returned an invalid response.");
        }
        if (!reply.ok) {
          throw new RangeError(reply.error ?? "describe() request failed.");
        }
        return instance.newString(reply.output ?? "");
      });

      const hostInvokeFn = instance.newFunction(
        "__spiritHostInvoke",
        (canonicalNameHandle, jsPathHandle, argsJsonHandle) => {
          if (totalToolCalls >= run.maxToolCalls) {
            throw new RangeError(
              `Exceeded maximum tool call limit of ${run.maxToolCalls} calls per execute invocation.`,
            );
          }
          const canonicalName = canonicalNameHandle
            ? String(instance.dump(canonicalNameHandle) ?? "")
            : "";
          const jsPath = jsPathHandle ? String(instance.dump(jsPathHandle) ?? "") : canonicalName;
          const argsJson = argsJsonHandle ? String(instance.dump(argsJsonHandle) ?? "{}") : "{}";
          if (
            argsJson.length * 3 > run.maxBoundaryPayloadBytes &&
            Buffer.byteLength(argsJson, "utf8") > run.maxBoundaryPayloadBytes
          ) {
            throw new RangeError(
              `Tool arguments exceeded maximum boundary size of ${run.maxBoundaryPayloadBytes} bytes.`,
            );
          }

          totalToolCalls += 1;
          const callId = nextCallId++;
          const deferred = instance.newPromise();
          pendingCalls.set(callId, deferred);

          post({
            type: "tool-call",
            runId,
            callId,
            canonicalName,
            jsPath,
            argsJson,
          });

          return deferred.handle;
        },
      );

      instance.setProp(instance.global, "__spiritHostLog", hostLogFn);
      instance.setProp(instance.global, "__spiritHostDescribe", hostDescribeFn);
      instance.setProp(instance.global, "__spiritHostInvoke", hostInvokeFn);
      hostLogFn.dispose();
      hostDescribeFn.dispose();
      hostInvokeFn.dispose();

      const preludeResult = instance.evalCode(run.preludeScript, "<prelude>", EvalFlags.STRICT);
      preludeResult.dispose();

      activeRun = {
        runId,
        handleToolResult: (msg: ToolResultMessage) => {
          if (finished) return;
          const deferred = pendingCalls.get(msg.callId);
          if (!deferred) return;
          pendingCalls.delete(msg.callId);

          try {
            if (msg.ok) {
              const valHandle =
                msg.valueJson !== undefined
                  ? instance.newString(msg.valueJson)
                  : instance.undefined;
              try {
                deferred.resolve(valHandle);
              } finally {
                if (valHandle !== instance.undefined) {
                  valHandle.dispose();
                }
              }
            } else {
              const errHandle = instance.newError(msg.error ?? "Tool execution failed.");
              try {
                deferred.reject(errHandle);
              } finally {
                errHandle.dispose();
              }
            }
            instance.executePendingJobs();
          } catch (error) {
            finalize(
              {
                ok: false,
                hasValue: false,
                error: extractErrorFromHostException(error, isInterrupted()),
                logs,
                warnings,
              },
              false,
            );
          } finally {
            try {
              deferred.handle.dispose();
            } catch {
              // Ignore handle disposal failures if VM was disposed by finalize().
            }
          }
        },
      };

      const wrapped = wrapGuestCode(instance, run.code);
      const promiseHandle = instance.evalCode(wrapped, "<execute>", EvalFlags.STRICT);
      instance.markPromiseHandled(promiseHandle);

      const resolutionPromise = instance.resolvePromise(promiseHandle);
      instance.executePendingJobs();

      const settled = await resolutionPromise;
      promiseHandle.dispose();

      if ("error" in settled) {
        const errorInfo = extractErrorFromHandle(instance, settled.error, isInterrupted());
        settled.error.dispose();
        finalize(
          {
            ok: false,
            hasValue: false,
            error: errorInfo,
            logs,
            warnings,
          },
          true,
        );
        return;
      }

      const serialized = serializeGuestValue(instance, settled.value, run.maxBoundaryPayloadBytes);
      settled.value.dispose();

      if (isInterrupted()) {
        finalize(
          {
            ok: false,
            hasValue: false,
            error: {
              name: "Error",
              message: "Execution interrupted.",
              code: "Timeout",
            },
            logs,
            warnings,
          },
          false,
        );
        return;
      }

      if (serialized.error) {
        finalize(
          {
            ok: false,
            hasValue: false,
            error: serialized.error,
            logs,
            warnings,
          },
          true,
        );
        return;
      }

      finalize(
        {
          ok: true,
          hasValue: serialized.hasValue,
          ...(serialized.valueJson !== undefined ? { valueJson: serialized.valueJson } : {}),
          logs,
          warnings,
        },
        true,
      );
    } catch (error) {
      finalize(
        {
          ok: false,
          hasValue: false,
          error: extractErrorFromHostException(error, isInterrupted()),
          logs,
          warnings,
        },
        false,
      );
    }
  };

  parentPort.on("message", (msg: HostToWorkerMessage) => {
    if (msg.type === "run") {
      if (activeRun) {
        post({
          type: "done",
          runId: msg.runId,
          ok: false,
          hasValue: false,
          error: {
            name: "RuntimeError",
            message: "Sandbox worker received overlapping run request.",
            code: "RuntimeError",
          },
          logs: [],
          warnings: [],
          reusable: false,
        });
        return;
      }
      // Mark the run slot reserved immediately so any overlapping message before QuickJS.create
      // finishes is rejected deterministically.
      activeRun = {
        runId: msg.runId,
        handleToolResult: () => {
          // Tool results cannot arrive before the run executes guest code.
        },
      };
      void executeRun(msg);
      return;
    }

    if (msg.type === "tool-result" && activeRun?.runId === msg.runId) {
      activeRun.handleToolResult(msg);
    }
  });
}

startWorkerLoop();
