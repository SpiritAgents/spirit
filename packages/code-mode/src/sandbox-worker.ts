import { readFile } from "node:fs/promises";
import { parentPort, workerData } from "node:worker_threads";

import {
  EvalFlags,
  Intrinsics,
  MAX_STACK_SIZE,
  QuickJS,
  type Deferred,
  type JSValueHandle,
} from "quickjs-wasi";

import { buildPreludeToolRegistrations, buildSandboxPreludeScript } from "./prelude.js";
import { buildDescribePayload } from "./schema-to-ts.js";
import type { CodeModeErrorCode, CodeModeExecutionError, CodeModeLogEntry } from "./types.js";
import type {
  HostToWorkerMessage,
  SandboxWorkerInitData,
  WorkerToHostMessage,
} from "./worker-protocol.js";

interface LoadedWasmAssets {
  quickjsBytes: Uint8Array;
  urlExtensionBytes: Uint8Array;
  encodingExtensionBytes: Uint8Array;
}

let cachedAssetsPromise: Promise<LoadedWasmAssets> | undefined;

async function loadWasmAssets(): Promise<LoadedWasmAssets> {
  if (!cachedAssetsPromise) {
    cachedAssetsPromise = (async () => {
      const [quickjsBytes, urlBytes, encodingBytes] = await Promise.all([
        readFile(new URL(import.meta.resolve("quickjs-wasi/quickjs.wasm"))),
        readFile(new URL(import.meta.resolve("quickjs-wasi/url.so"))),
        readFile(new URL(import.meta.resolve("quickjs-wasi/encoding.so"))),
      ]);
      return {
        quickjsBytes: new Uint8Array(quickjsBytes),
        urlExtensionBytes: new Uint8Array(urlBytes),
        encodingExtensionBytes: new Uint8Array(encodingBytes),
      };
    })();
  }
  return cachedAssetsPromise;
}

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

  // Prefer single-expression wrapping when the snippet parses cleanly as an expression
  // so bare calls like `await tools.read_file({ path: "a.ts" })` or `describe("github")`
  // return their value automatically without requiring an explicit `return`.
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
    // Multi-statement body with explicit `return` — keep opening brace on line 1 so
    // stack trace line numbers align with the guest script.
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

  // Use QuickJS JSON.stringify on a pristine helper or dump directly.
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

async function runWorker(): Promise<void> {
  if (!parentPort) {
    throw new Error("sandbox-worker must be executed inside a Worker thread.");
  }
  const init = workerData as SandboxWorkerInitData;
  const interruptFlag = new Int32Array(init.interruptBuffer);
  const logs: CodeModeLogEntry[] = [];
  const warnings: string[] = [];
  const unhandledRejections = new Map<number, string>();
  let logTruncatedWarned = false;
  let nextCallId = 1;
  let totalToolCalls = 0;
  let finished = false;

  const pendingCalls = new Map<number, Deferred>();

  const assets = await loadWasmAssets();

  const vm = await QuickJS.create({
    wasm: assets.quickjsBytes,
    extensions: [
      { name: "url", wasm: assets.urlExtensionBytes },
      { name: "encoding", wasm: assets.encodingExtensionBytes },
    ],
    memoryLimit: init.memoryLimitBytes,
    maxStackSize: MAX_STACK_SIZE,
    intrinsics: Intrinsics.ALL & ~Intrinsics.WEAK_REF,
    interruptHandler: () => Atomics.load(interruptFlag, 0) !== 0,
    onUnhandledRejection: (promise: JSValueHandle, reason: JSValueHandle, isHandled: boolean) => {
      if (isHandled) {
        unhandledRejections.delete(promise.identity);
        return;
      }
      const err = extractErrorFromHandle(vm, reason, Atomics.load(interruptFlag, 0) !== 0);
      unhandledRejections.set(
        promise.identity,
        `Unhandled promise rejection: ${err.name}: ${err.message}`,
      );
    },
  });

  const finalize = (payload: Omit<Extract<WorkerToHostMessage, { type: "done" }>, "type">) => {
    if (finished) return;
    finished = true;

    for (const message of unhandledRejections.values()) {
      warnings.push(message);
    }
    unhandledRejections.clear();

    if (pendingCalls.size > 0) {
      const orphanedIds = [...pendingCalls.keys()];
      pendingCalls.clear();
      warnings.push(
        `Cancelled ${orphanedIds.length} unawaited tool call(s) when the script exited.`,
      );
      post({ type: "cancel-pending-calls", callIds: orphanedIds });
    }

    try {
      vm.dispose();
    } catch {
      // Best-effort disposal on interrupted/OOM VM.
    }

    post({
      type: "done",
      ...payload,
      logs,
      warnings,
    });
  };

  try {
    // Register internal host callbacks (captured and removed by prelude immediately).
    const hostLogFn = vm.newFunction("__spiritHostLog", (levelHandle, textHandle) => {
      const rawLevel = levelHandle ? vm.dump(levelHandle) : "log";
      const level: CodeModeLogEntry["level"] =
        rawLevel === "info" || rawLevel === "warn" || rawLevel === "error" ? rawLevel : "log";
      const text = textHandle ? String(vm.dump(textHandle) ?? "") : "";
      if (logs.length < init.maxLogEntries) {
        const entry: CodeModeLogEntry = {
          level,
          text,
          timestampMs: Date.now(),
        };
        logs.push(entry);
        post({ type: "log", entry });
      } else if (!logTruncatedWarned) {
        logTruncatedWarned = true;
        warnings.push(`Console output capped at ${init.maxLogEntries} entries.`);
      }
      return vm.undefined;
    });

    const hostDescribeFn = vm.newFunction("__spiritHostDescribe", (targetJsonHandle) => {
      const rawJson = targetJsonHandle ? String(vm.dump(targetJsonHandle) ?? '""') : '""';
      let target: string | string[];
      try {
        target = JSON.parse(rawJson) as string | string[];
      } catch {
        target = "";
      }
      const output = buildDescribePayload(init.tools, target);
      return vm.newString(output);
    });

    const hostInvokeFn = vm.newFunction(
      "__spiritHostInvoke",
      (canonicalNameHandle, jsPathHandle, argsJsonHandle) => {
        if (totalToolCalls >= init.maxToolCalls) {
          throw new RangeError(
            `Exceeded maximum tool call limit of ${init.maxToolCalls} calls per execute invocation.`,
          );
        }
        const canonicalName = canonicalNameHandle ? String(vm.dump(canonicalNameHandle) ?? "") : "";
        const jsPath = jsPathHandle ? String(vm.dump(jsPathHandle) ?? "") : canonicalName;
        const argsJson = argsJsonHandle ? String(vm.dump(argsJsonHandle) ?? "{}") : "{}";
        if (Buffer.byteLength(argsJson, "utf8") > init.maxBoundaryPayloadBytes) {
          throw new RangeError(
            `Tool arguments exceeded maximum boundary size of ${init.maxBoundaryPayloadBytes} bytes.`,
          );
        }

        totalToolCalls += 1;
        const callId = nextCallId++;
        const deferred = vm.newPromise();
        pendingCalls.set(callId, deferred);

        post({
          type: "tool-call",
          callId,
          canonicalName,
          jsPath,
          argsJson,
        });

        return deferred.handle;
      },
    );

    vm.setProp(vm.global, "__spiritHostLog", hostLogFn);
    vm.setProp(vm.global, "__spiritHostDescribe", hostDescribeFn);
    vm.setProp(vm.global, "__spiritHostInvoke", hostInvokeFn);
    hostLogFn.dispose();
    hostDescribeFn.dispose();
    hostInvokeFn.dispose();

    // Evaluate prelude.
    const prelude = buildSandboxPreludeScript(buildPreludeToolRegistrations(init.tools));
    const preludeResult = vm.evalCode(prelude, "<prelude>", EvalFlags.STRICT);
    preludeResult.dispose();

    // Listen for host tool results.
    parentPort.on("message", (msg: HostToWorkerMessage) => {
      if (finished || msg.type !== "tool-result") return;
      const deferred = pendingCalls.get(msg.callId);
      if (!deferred) return;
      pendingCalls.delete(msg.callId);

      try {
        if (msg.ok) {
          const valHandle =
            msg.valueJson !== undefined ? vm.newString(msg.valueJson) : vm.undefined;
          try {
            deferred.resolve(valHandle);
          } finally {
            if (valHandle !== vm.undefined) {
              valHandle.dispose();
            }
          }
        } else {
          const errHandle = vm.newError(msg.error ?? "Tool execution failed.");
          try {
            deferred.reject(errHandle);
          } finally {
            errHandle.dispose();
          }
        }
        vm.executePendingJobs();
      } catch (error) {
        finalize({
          ok: false,
          hasValue: false,
          error: extractErrorFromHostException(error, Atomics.load(interruptFlag, 0) !== 0),
          logs,
          warnings,
        });
      }
    });

    // Compile and invoke wrapped guest script.
    const wrapped = wrapGuestCode(vm, init.code);
    const promiseHandle = vm.evalCode(wrapped, "<execute>", EvalFlags.STRICT);
    vm.markPromiseHandled(promiseHandle);

    const resolutionPromise = vm.resolvePromise(promiseHandle);
    vm.executePendingJobs();

    const settled = await resolutionPromise;
    promiseHandle.dispose();

    if ("error" in settled) {
      const errorInfo = extractErrorFromHandle(
        vm,
        settled.error,
        Atomics.load(interruptFlag, 0) !== 0,
      );
      settled.error.dispose();
      finalize({
        ok: false,
        hasValue: false,
        error: errorInfo,
        logs,
        warnings,
      });
      return;
    }

    const serialized = serializeGuestValue(vm, settled.value, init.maxBoundaryPayloadBytes);
    settled.value.dispose();

    if (serialized.error) {
      finalize({
        ok: false,
        hasValue: false,
        error: serialized.error,
        logs,
        warnings,
      });
      return;
    }

    finalize({
      ok: true,
      hasValue: serialized.hasValue,
      ...(serialized.valueJson !== undefined ? { valueJson: serialized.valueJson } : {}),
      logs,
      warnings,
    });
  } catch (error) {
    finalize({
      ok: false,
      hasValue: false,
      error: extractErrorFromHostException(error, Atomics.load(interruptFlag, 0) !== 0),
      logs,
      warnings,
    });
  }
}

void runWorker().catch((error) => {
  post({
    type: "done",
    ok: false,
    hasValue: false,
    error: extractErrorFromHostException(error, false),
    logs: [],
    warnings: [],
  });
});
