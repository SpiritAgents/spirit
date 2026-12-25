import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { MessageChannel, Worker, type MessagePort } from "node:worker_threads";

import {
  computeCodeModeOutputBudgetBytes,
  formatCodeModeExecutionOutput,
  prepareCodeModeExecutionOutput,
} from "./format-result.js";
import {
  assertJsonBoundaryByteLength,
  assertJsonBoundaryDepth,
  assertJsonBoundaryValue,
  DEFAULT_MAX_BOUNDARY_BYTES,
} from "./identifier.js";
import { buildPreludeToolRegistrations, buildSandboxPreludeScript } from "./prelude.js";
import { buildDescribePayload } from "./schema-to-ts.js";
import type {
  CodeModeExecuteOptions,
  CodeModeExecutionError,
  CodeModeExecutionResult,
  CodeModeImageAttachment,
  CodeModeLogEntry,
  CodeModeToolCallRecord,
} from "./types.js";
import {
  DESCRIBE_STATE_CANCELLED,
  DESCRIBE_STATE_READY,
  DESCRIBE_STATE_WAITING,
  MAX_DESCRIBE_REQUEST_BYTES,
  MAX_DESCRIBE_TARGETS,
  WORKER_CONTROL_DESCRIBE_SLOT,
  WORKER_CONTROL_INT32_SLOTS,
  WORKER_CONTROL_INTERRUPT_SLOT,
  type DescribeResponseMessage,
  type HostToWorkerMessage,
  type SandboxWorkerBootstrapData,
  type WorkerToHostMessage,
} from "./worker-protocol.js";

const DEFAULT_CODE_MODE_MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;
const DEFAULT_CODE_MODE_MAX_TOOL_CALLS = 200;
const DEFAULT_CODE_MODE_MAX_LOG_ENTRIES = 200;
const HARD_KILL_GRACE_MS = 300;
const MAX_IDLE_WORKERS = 4;
const MAX_RUNS_PER_WORKER = 250;
const IDLE_WORKER_TTL_MS = 60_000;

interface SettlementPayload {
  ok: boolean;
  hasValue: boolean;
  value?: unknown;
  error?: CodeModeExecutionError;
  finalLogs?: CodeModeLogEntry[];
  warnings?: string[];
  reusable?: boolean;
}

interface CompiledWasmModules {
  quickjsModule: WebAssembly.Module;
  urlExtensionModule: WebAssembly.Module;
  encodingExtensionModule: WebAssembly.Module;
}

interface PooledSandboxWorker {
  readonly id: number;
  readonly generation: number;
  readonly worker: Worker;
  readonly control: Int32Array;
  readonly hostDescribePort: MessagePort;
  runsCompleted: number;
  retired: boolean;
  idleTimer: NodeJS.Timeout | undefined;
  idleErrorHandler: (() => void) | undefined;
  idleExitHandler: (() => void) | undefined;
}

export interface CodeModeWorkerPoolStats {
  idleCount: number;
  activeCount: number;
  totalSpawned: number;
  totalReused: number;
  totalRetired: number;
}

let cachedSandboxWorkerUrl: URL | undefined;
let cachedWasmModulesPromise: Promise<CompiledWasmModules> | undefined;
let nextWorkerId = 1;
let nextRunId = 1;
let poolGeneration = 1;

const idleWorkers: PooledSandboxWorker[] = [];
const activeWorkers = new Set<PooledSandboxWorker>();

let totalWorkersSpawned = 0;
let totalWorkersReused = 0;
let totalWorkersRetired = 0;

function resolveSandboxWorkerUrl(): URL {
  if (cachedSandboxWorkerUrl) {
    return cachedSandboxWorkerUrl;
  }
  const siblingJs = new URL("./sandbox-worker.js", import.meta.url);
  if (existsSync(fileURLToPath(siblingJs))) {
    cachedSandboxWorkerUrl = siblingJs;
    return siblingJs;
  }
  // When tests run directly against TypeScript sources in `src/`, load the built dist worker
  // if available; otherwise Node 26 can execute the sibling `.ts` worker directly.
  const distJs = new URL("../dist/sandbox-worker.js", import.meta.url);
  if (existsSync(fileURLToPath(distJs))) {
    cachedSandboxWorkerUrl = distJs;
    return distJs;
  }
  const siblingTs = new URL("./sandbox-worker.ts", import.meta.url);
  cachedSandboxWorkerUrl = siblingTs;
  return siblingTs;
}

function loadCompiledWasmModules(): Promise<CompiledWasmModules> {
  if (!cachedWasmModulesPromise) {
    cachedWasmModulesPromise = (async () => {
      const [quickjsBytes, urlBytes, encodingBytes] = await Promise.all([
        readFile(new URL(import.meta.resolve("quickjs-wasi/quickjs.wasm"))),
        readFile(new URL(import.meta.resolve("quickjs-wasi/url.so"))),
        readFile(new URL(import.meta.resolve("quickjs-wasi/encoding.so"))),
      ]);
      const [quickjsModule, urlExtensionModule, encodingExtensionModule] = await Promise.all([
        WebAssembly.compile(quickjsBytes),
        WebAssembly.compile(urlBytes),
        WebAssembly.compile(encodingBytes),
      ]);
      return {
        quickjsModule,
        urlExtensionModule,
        encodingExtensionModule,
      };
    })().catch((error: unknown) => {
      cachedWasmModulesPromise = undefined;
      throw error;
    });
  }
  return cachedWasmModulesPromise;
}

function detachIdleHandlers(entry: PooledSandboxWorker): void {
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }
  if (entry.idleErrorHandler) {
    entry.worker.off("error", entry.idleErrorHandler);
    entry.idleErrorHandler = undefined;
  }
  if (entry.idleExitHandler) {
    entry.worker.off("exit", entry.idleExitHandler);
    entry.idleExitHandler = undefined;
  }
}

function removeFromIdlePool(entry: PooledSandboxWorker): void {
  const index = idleWorkers.indexOf(entry);
  if (index !== -1) {
    idleWorkers.splice(index, 1);
  }
}

const noopErrorListener = (): void => {};

function retirePooledWorker(entry: PooledSandboxWorker): Promise<void> {
  if (entry.retired) {
    return Promise.resolve();
  }
  entry.retired = true;
  detachIdleHandlers(entry);
  // Keep a no-op error listener attached across async termination so any late worker error
  // emitted while shutting down cannot surface as an unhandled EventEmitter error.
  entry.worker.on("error", noopErrorListener);
  removeFromIdlePool(entry);
  activeWorkers.delete(entry);
  totalWorkersRetired += 1;

  Atomics.store(entry.control, WORKER_CONTROL_INTERRUPT_SLOT, 1);
  Atomics.store(entry.control, WORKER_CONTROL_DESCRIBE_SLOT, DESCRIBE_STATE_CANCELLED);
  Atomics.notify(entry.control, WORKER_CONTROL_DESCRIBE_SLOT);

  try {
    entry.hostDescribePort.close();
  } catch {
    // Port may already be closed.
  }

  return entry.worker.terminate().then(
    () => undefined,
    () => undefined,
  );
}

function resolveWorkerExecArgv(): string[] {
  const filtered: string[] = [];
  for (let i = 0; i < process.execArgv.length; i += 1) {
    const arg = process.execArgv[i]!;
    if (arg === "--input-type") {
      i += 1;
      continue;
    }
    if (arg.startsWith("--input-type=")) {
      continue;
    }
    filtered.push(arg);
  }
  return filtered;
}

async function createPooledWorker(): Promise<PooledSandboxWorker> {
  const generation = poolGeneration;
  const modules = await loadCompiledWasmModules();
  const controlBuffer = new SharedArrayBuffer(
    WORKER_CONTROL_INT32_SLOTS * Int32Array.BYTES_PER_ELEMENT,
  );
  const control = new Int32Array(controlBuffer);
  const { port1: hostDescribePort, port2: workerDescribePort } = new MessageChannel();
  // Never let the host-side reply port keep the event loop alive while a worker is idle.
  hostDescribePort.unref();

  const workerData: SandboxWorkerBootstrapData = {
    quickjsModule: modules.quickjsModule,
    urlExtensionModule: modules.urlExtensionModule,
    encodingExtensionModule: modules.encodingExtensionModule,
    controlBuffer,
    describePort: workerDescribePort,
  };

  let worker: Worker;
  try {
    worker = new Worker(resolveSandboxWorkerUrl(), {
      workerData,
      transferList: [workerDescribePort],
      execArgv: resolveWorkerExecArgv(),
    });
  } catch (error) {
    try {
      hostDescribePort.close();
    } catch {
      // Ignore close failures during cleanup.
    }
    try {
      workerDescribePort.close();
    } catch {
      // Ignore close failures during cleanup.
    }
    throw error;
  }

  const entry: PooledSandboxWorker = {
    id: nextWorkerId++,
    generation,
    worker,
    control,
    hostDescribePort,
    runsCompleted: 0,
    retired: false,
    idleTimer: undefined,
    idleErrorHandler: undefined,
    idleExitHandler: undefined,
  };

  totalWorkersSpawned += 1;
  activeWorkers.add(entry);
  return entry;
}

async function acquirePooledWorker(): Promise<PooledSandboxWorker> {
  while (idleWorkers.length > 0) {
    const entry = idleWorkers.pop()!;
    detachIdleHandlers(entry);
    if (entry.retired || entry.generation !== poolGeneration) {
      void retirePooledWorker(entry);
      continue;
    }
    entry.worker.ref();
    activeWorkers.add(entry);
    totalWorkersReused += 1;
    return entry;
  }
  return createPooledWorker();
}

function releasePooledWorker(entry: PooledSandboxWorker, reusable: boolean, countRun = true): void {
  activeWorkers.delete(entry);
  if (entry.retired) {
    return;
  }
  if (countRun) {
    entry.runsCompleted += 1;
  }

  if (
    !reusable ||
    entry.generation !== poolGeneration ||
    entry.runsCompleted >= MAX_RUNS_PER_WORKER ||
    idleWorkers.length >= MAX_IDLE_WORKERS
  ) {
    void retirePooledWorker(entry);
    return;
  }

  Atomics.store(entry.control, WORKER_CONTROL_INTERRUPT_SLOT, 0);
  Atomics.store(entry.control, WORKER_CONTROL_DESCRIBE_SLOT, DESCRIBE_STATE_WAITING);

  const onIdleFailure = () => {
    void retirePooledWorker(entry);
  };
  entry.idleErrorHandler = onIdleFailure;
  entry.idleExitHandler = onIdleFailure;
  entry.worker.on("error", onIdleFailure);
  entry.worker.on("exit", onIdleFailure);

  // Unref idle workers and their eviction timer so CLI commands and test runners exit cleanly.
  entry.worker.unref();
  entry.idleTimer = setTimeout(() => {
    void retirePooledWorker(entry);
  }, IDLE_WORKER_TTL_MS);
  entry.idleTimer.unref();

  idleWorkers.push(entry);
}

export function getCodeModeWorkerPoolStats(): CodeModeWorkerPoolStats {
  return {
    idleCount: idleWorkers.length,
    activeCount: activeWorkers.size,
    totalSpawned: totalWorkersSpawned,
    totalReused: totalWorkersReused,
    totalRetired: totalWorkersRetired,
  };
}

export async function shutdownCodeModeWorkerPool(): Promise<void> {
  poolGeneration += 1;
  const toTerminate = idleWorkers.splice(0, idleWorkers.length);
  await Promise.all(toTerminate.map((entry) => retirePooledWorker(entry)));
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
  effectiveOk: boolean,
  aborted: boolean,
  timedOut: boolean,
  timeoutMs: number | undefined,
): CodeModeExecutionError | undefined {
  if (effectiveOk) {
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
  private readonly runId = nextRunId++;
  private readonly maxBoundaryPayloadBytes: number;
  private readonly memoryLimitBytes: number;
  private readonly maxToolCalls: number;
  private readonly maxLogEntries: number;
  private readonly preludeScript: string;
  private readonly allowedToolSet: Set<string>;
  private readonly logs: CodeModeLogEntry[] = [];
  private readonly toolCalls: CodeModeToolCallRecord[] = [];
  private readonly imagesByCallId: CodeModeImageAttachment[][] = [];
  private readonly inFlightControllers = new Map<number, AbortController>();
  private deadlineTimer: PauseableDeadlineTimer | undefined;

  private settled = false;
  private timedOut = false;
  private aborted = false;
  private describeFailed = false;
  private hardKillTimer: NodeJS.Timeout | undefined;
  private resolveResult!: (result: CodeModeExecutionResult) => void;

  private readonly handleAbort = (): void => {
    this.triggerInterruptAndHardKill("abort");
  };

  private readonly onWorkerMessage = (msg: WorkerToHostMessage): void => {
    this.handleWorkerMessage(msg);
  };

  private readonly onWorkerError = (error: unknown): void => {
    this.handleWorkerError(error);
  };

  private readonly onWorkerExit = (exitCode: number): void => {
    this.handleWorkerExit(exitCode);
  };

  constructor(
    private readonly options: CodeModeExecuteOptions,
    private readonly workerEntry: PooledSandboxWorker,
  ) {
    this.memoryLimitBytes = options.memoryLimitBytes ?? DEFAULT_CODE_MODE_MEMORY_LIMIT_BYTES;
    this.maxToolCalls = options.maxToolCalls ?? DEFAULT_CODE_MODE_MAX_TOOL_CALLS;
    this.maxLogEntries = options.maxLogEntries ?? DEFAULT_CODE_MODE_MAX_LOG_ENTRIES;
    this.maxBoundaryPayloadBytes = options.maxBoundaryPayloadBytes ?? DEFAULT_MAX_BOUNDARY_BYTES;

    const registrations = buildPreludeToolRegistrations(options.tools);
    this.preludeScript = buildSandboxPreludeScript(registrations);
    this.allowedToolSet = new Set(registrations.map((reg) => reg.canonicalName));

    Atomics.store(this.workerEntry.control, WORKER_CONTROL_INTERRUPT_SLOT, 0);
    Atomics.store(this.workerEntry.control, WORKER_CONTROL_DESCRIBE_SLOT, DESCRIBE_STATE_WAITING);
  }

  run(): Promise<CodeModeExecutionResult> {
    return new Promise<CodeModeExecutionResult>((resolve) => {
      this.resolveResult = resolve;
      this.deadlineTimer =
        this.options.timeoutMs === undefined
          ? undefined
          : new PauseableDeadlineTimer(this.options.timeoutMs, () => {
              this.triggerInterruptAndHardKill("timeout");
            });
      this.options.signal?.addEventListener("abort", this.handleAbort, { once: true });
      this.workerEntry.worker.on("message", this.onWorkerMessage);
      this.workerEntry.worker.on("error", this.onWorkerError);
      this.workerEntry.worker.on("exit", this.onWorkerExit);

      const startMessage: HostToWorkerMessage = {
        type: "run",
        runId: this.runId,
        code: this.options.code,
        preludeScript: this.preludeScript,
        memoryLimitBytes: this.memoryLimitBytes,
        maxToolCalls: this.maxToolCalls,
        maxLogEntries: this.maxLogEntries,
        maxBoundaryPayloadBytes: this.maxBoundaryPayloadBytes,
      };
      try {
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node worker_threads Worker.postMessage takes no targetOrigin.
        this.workerEntry.worker.postMessage(startMessage);
      } catch (error) {
        this.handleWorkerError(error);
      }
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
    Atomics.store(this.workerEntry.control, WORKER_CONTROL_INTERRUPT_SLOT, 1);
    Atomics.store(this.workerEntry.control, WORKER_CONTROL_DESCRIBE_SLOT, DESCRIBE_STATE_CANCELLED);
    Atomics.notify(this.workerEntry.control, WORKER_CONTROL_DESCRIBE_SLOT);
    this.cancelAllInFlight();
    if (!this.hardKillTimer) {
      this.hardKillTimer = setTimeout(() => {
        this.finish({ ok: false, hasValue: false, reusable: false });
      }, HARD_KILL_GRACE_MS);
    }
  }

  private handleWorkerMessage(msg: WorkerToHostMessage): void {
    if (this.settled || msg.runId !== this.runId) return;

    if (msg.type === "log") {
      this.logs.push(msg.entry);
      this.options.onLog?.(msg.entry);
      return;
    }

    if (msg.type === "describe-request") {
      this.handleDescribeRequest(msg);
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
        reusable: msg.reusable,
      });
      return;
    }

    if (msg.type === "tool-call") {
      void this.handleWorkerToolCall(msg);
    }
  }

  private handleDescribeRequest(
    msg: Extract<WorkerToHostMessage, { type: "describe-request" }>,
  ): void {
    if (this.timedOut || this.aborted) {
      Atomics.store(
        this.workerEntry.control,
        WORKER_CONTROL_DESCRIBE_SLOT,
        DESCRIBE_STATE_CANCELLED,
      );
      Atomics.notify(this.workerEntry.control, WORKER_CONTROL_DESCRIBE_SLOT);
      return;
    }

    try {
      const maxDescribeBytes = Math.min(this.maxBoundaryPayloadBytes, MAX_DESCRIBE_REQUEST_BYTES);
      let response: DescribeResponseMessage;

      if (
        msg.targetJson.length * 3 > maxDescribeBytes &&
        Buffer.byteLength(msg.targetJson, "utf8") > maxDescribeBytes
      ) {
        response = {
          runId: this.runId,
          requestId: msg.requestId,
          ok: false,
          error: `describe() argument exceeded maximum boundary size of ${maxDescribeBytes} bytes.`,
        };
      } else {
        let target: string | string[];
        try {
          target = JSON.parse(msg.targetJson) as string | string[];
        } catch {
          target = "";
        }
        if (Array.isArray(target) && target.length > MAX_DESCRIBE_TARGETS) {
          response = {
            runId: this.runId,
            requestId: msg.requestId,
            ok: false,
            error: `describe() accepts at most ${MAX_DESCRIBE_TARGETS} targets per call.`,
          };
        } else {
          const output = buildDescribePayload(this.options.tools, target);
          response = {
            runId: this.runId,
            requestId: msg.requestId,
            ok: true,
            output,
          };
        }
      }

      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node worker_threads MessagePort.postMessage takes no targetOrigin.
      this.workerEntry.hostDescribePort.postMessage(response);
      Atomics.store(this.workerEntry.control, WORKER_CONTROL_DESCRIBE_SLOT, DESCRIBE_STATE_READY);
      Atomics.notify(this.workerEntry.control, WORKER_CONTROL_DESCRIBE_SLOT);
    } catch (error) {
      this.describeFailed = true;
      Atomics.store(
        this.workerEntry.control,
        WORKER_CONTROL_DESCRIBE_SLOT,
        DESCRIBE_STATE_CANCELLED,
      );
      Atomics.notify(this.workerEntry.control, WORKER_CONTROL_DESCRIBE_SLOT);
      this.handleWorkerError(error);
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
      reusable: false,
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
        reusable: false,
      });
    }
  }

  private replyToWorker(response: HostToWorkerMessage): void {
    if (this.settled) return;
    try {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node worker_threads Worker.postMessage takes no targetOrigin.
      this.workerEntry.worker.postMessage(response);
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
      const label = `arguments for ${msg.jsPath}`;
      assertJsonBoundaryByteLength(msg.argsJson, {
        maxBytes: this.maxBoundaryPayloadBytes,
        label,
      });
      const args = JSON.parse(msg.argsJson);
      assertJsonBoundaryDepth(args, { label });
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
        {
          type: "tool-result",
          runId: this.runId,
          callId: msg.callId,
          ok: false,
          error: parsedArgs.errorMessage,
        },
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
        {
          type: "tool-result",
          runId: this.runId,
          callId: msg.callId,
          ok: false,
          error: errorMessage,
        },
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
    if (result.images?.length) {
      // The worker assigns consecutive IDs at invocation, before parallel calls can race.
      this.imagesByCallId[msg.callId] = result.images.filter(isSafeImageAttachment);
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
        {
          type: "tool-result",
          runId: this.runId,
          callId: msg.callId,
          ok: false,
          error: "Tool call aborted.",
        },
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
        {
          type: "tool-result",
          runId: this.runId,
          callId: msg.callId,
          ok: false,
          error: errorMessage,
        },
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
        runId: this.runId,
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

    this.workerEntry.worker.off("message", this.onWorkerMessage);
    this.workerEntry.worker.off("error", this.onWorkerError);
    this.workerEntry.worker.off("exit", this.onWorkerExit);

    const canReuse =
      payload.reusable === true && !this.aborted && !this.timedOut && !this.describeFailed;
    releasePooledWorker(this.workerEntry, canReuse);

    const effectiveOk = payload.ok && !this.aborted && !this.timedOut;
    const effectiveHasValue = effectiveOk && payload.hasValue;
    const finalLogs = payload.finalLogs ?? this.logs;
    const warnings = payload.warnings ?? [];
    const finalError = resolveFinalError(
      payload,
      effectiveOk,
      this.aborted,
      this.timedOut,
      this.options.timeoutMs,
    );

    const effectiveMaxOutputBytes =
      this.options.maxOutputBytes ?? computeCodeModeOutputBudgetBytes(this.toolCalls.length);
    const formatInput = {
      ok: effectiveOk,
      hasValue: effectiveHasValue,
      ...(effectiveHasValue ? { value: payload.value } : {}),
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
        ok: effectiveOk,
        ...(effectiveHasValue ? { value: payload.value } : {}),
        ...(finalError ? { error: finalError } : {}),
        logs: finalLogs,
        warnings,
        truncated: formatted.truncated,
        toolCalls: this.toolCalls,
        images: this.imagesByCallId.flat(),
        durationMs: Date.now() - this.startedAt,
        formattedText: formatted.formattedText,
        fullFormattedText: formatted.fullFormattedText,
      });
    };

    const prepared = prepareCodeModeExecutionOutput(formatInput);
    if (prepared.truncated && this.options.persistOutputArchive) {
      void this.options
        .persistOutputArchive(prepared.fullFormattedText)
        .catch((error: unknown) => {
          reportArchiveError(this.options, error);
          return undefined;
        })
        .then((archivePath) => {
          resolveFormatted(prepared.render(archivePath));
        });
      return;
    }

    resolveFormatted(prepared.render());
  }
}

export async function executeCodeMode(
  options: CodeModeExecuteOptions,
): Promise<CodeModeExecutionResult> {
  if (options.signal?.aborted) {
    return buildAbortedBeforeStartResult(options.maxOutputBytes);
  }
  const workerEntry = await acquirePooledWorker();
  if (options.signal?.aborted) {
    releasePooledWorker(workerEntry, true, false);
    return buildAbortedBeforeStartResult(options.maxOutputBytes);
  }
  let session: CodeModeWorkerSession;
  try {
    session = new CodeModeWorkerSession(options, workerEntry);
  } catch (error) {
    releasePooledWorker(workerEntry, true, false);
    throw error;
  }
  return session.run();
}
