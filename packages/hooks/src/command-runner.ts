import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { access, constants } from "node:fs/promises";
import path from "node:path";

import {
  DEFAULT_HOOK_TIMEOUT_SECONDS,
  resolveHookCommandPath,
  type HookCommandOutput,
  type HookExecutionRecord,
  type ResolvedHookDefinition,
} from "@spiritagent/agent-core";

import { buildHookEnvironment } from "./hook-env.js";

export const HOOK_MAX_STDOUT_BYTES = 1024 * 1024;
export const HOOK_MAX_STDERR_BYTES = 1024 * 1024;

const DENY_EXIT_CODE = 2;
const STDOUT_OVERFLOW_MESSAGE = "Hook stdout exceeded maximum allowed size.";
const STDERR_TRUNCATION_MARKER = "\n[hook stderr truncated]";
const POSIX_SIGKILL_GRACE_MS = 150;
const POSIX_REAP_POLL_MS = 15;
const POSIX_REAP_MAX_WAIT_MS = 250;
const WINDOWS_TASKKILL_TIMEOUT_MS = 3000;

export interface RunCommandHookOptions {
  definition: ResolvedHookDefinition;
  inputJson: string;
  logger?: (message: string) => void;
}

export interface RunCommandHookResult {
  record: HookExecutionRecord;
  effectiveOutput: HookCommandOutput | null;
  denied: boolean;
}

interface BoundedOutputCollector {
  append(chunk: Buffer): void;
  readonly truncated: boolean;
  toString(): string;
}

function trimTrailingIncompleteUtf8(buffer: Buffer): Buffer {
  const end = buffer.length;
  if (end === 0) {
    return buffer;
  }

  let leadIndex = end - 1;
  while (leadIndex >= 0 && leadIndex >= end - 4) {
    const byte = buffer[leadIndex];
    if (byte === undefined || (byte & 0xc0) !== 0x80) {
      break;
    }
    leadIndex -= 1;
  }

  if (leadIndex < 0) {
    return buffer.subarray(0, 0);
  }

  const leadByte = buffer[leadIndex];
  if (leadByte === undefined) {
    return buffer;
  }

  let expectedLength = 1;
  if ((leadByte & 0xe0) === 0xc0) {
    expectedLength = 2;
  } else if ((leadByte & 0xf0) === 0xe0) {
    expectedLength = 3;
  } else if ((leadByte & 0xf8) === 0xf0) {
    expectedLength = 4;
  }

  if (leadIndex + expectedLength > end) {
    return buffer.subarray(0, leadIndex);
  }

  return buffer;
}

function createBoundedCollector(
  maxBytes: number,
  options: { discardOnOverflow?: boolean; truncationMarker?: string } = {},
): BoundedOutputCollector {
  const chunks: Buffer[] = [];
  let bufferedBytes = 0;
  let truncated = false;
  const marker = options.truncationMarker ?? "";
  const markerBytes = Buffer.byteLength(marker, "utf8");
  const contentLimitOnTruncation = Math.max(0, maxBytes - markerBytes);

  return {
    append(chunk: Buffer) {
      if (truncated || chunk.length === 0) {
        return;
      }
      const remaining = maxBytes - bufferedBytes;
      if (chunk.length <= remaining) {
        chunks.push(chunk);
        bufferedBytes += chunk.length;
        return;
      }
      truncated = true;
      if (options.discardOnOverflow) {
        chunks.length = 0;
        bufferedBytes = 0;
        return;
      }
      if (remaining > 0) {
        chunks.push(chunk.subarray(0, remaining));
        bufferedBytes = maxBytes;
      }
    },
    get truncated() {
      return truncated;
    },
    toString() {
      if (truncated && options.discardOnOverflow) {
        return "";
      }
      const raw = Buffer.concat(chunks, bufferedBytes);
      if (!truncated) {
        return raw.toString("utf8");
      }
      const sliced =
        raw.length > contentLimitOnTruncation ? raw.subarray(0, contentLimitOnTruncation) : raw;
      const safePrefix = trimTrailingIncompleteUtf8(sliced).toString("utf8");
      return `${safePrefix}${marker}`;
    },
  };
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

export type PosixSignalResult = "signaled" | "esrch" | "error";

export interface PosixChildProcessLike {
  readonly pid?: number | undefined;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  once(event: "exit", listener: () => void): unknown;
  off(event: "exit", listener: () => void): unknown;
}

export interface TerminatePosixProcessGroupDeps {
  killProcess?: (pid: number, signal: NodeJS.Signals | 0) => void;
  graceMs?: number;
  reapPollMs?: number;
  reapMaxWaitMs?: number;
}

export interface WindowsKillerProcessLike {
  kill(signal?: NodeJS.Signals | number): boolean;
  once(event: "error", listener: (error: Error) => void): unknown;
  once(
    event: "close",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
}

export interface WindowsChildProcessLike {
  readonly pid?: number | undefined;
  kill(signal?: NodeJS.Signals | number): boolean;
}

export interface TerminateWindowsProcessTreeDeps {
  spawnKiller?: (
    command: string,
    args: readonly string[],
    options: { stdio: "ignore"; windowsHide: true },
  ) => WindowsKillerProcessLike;
  env?: NodeJS.ProcessEnv;
  fileExists?: (filePath: string) => boolean;
  timeoutMs?: number;
}

function sendPosixSignal(
  targetPid: number,
  signal: NodeJS.Signals | 0,
  killProcess: (pid: number, signal: NodeJS.Signals | 0) => void = process.kill,
): PosixSignalResult {
  try {
    killProcess(targetPid, signal);
    return "signaled";
  } catch (error) {
    if (isErrnoException(error) && error.code === "ESRCH") {
      return "esrch";
    }
    return "error";
  }
}

export function sendPosixGroupSignal(
  pid: number,
  signal: NodeJS.Signals | 0,
  killProcess: (pid: number, signal: NodeJS.Signals | 0) => void = process.kill,
): PosixSignalResult {
  return sendPosixSignal(-pid, signal, killProcess);
}

export function terminatePosixProcessGroup(
  child: PosixChildProcessLike,
  deps: TerminatePosixProcessGroupDeps = {},
): Promise<void> {
  const killProcess = deps.killProcess ?? process.kill;
  const graceMs = deps.graceMs ?? POSIX_SIGKILL_GRACE_MS;
  const reapPollMs = deps.reapPollMs ?? POSIX_REAP_POLL_MS;
  const reapMaxWaitMs = deps.reapMaxWaitMs ?? POSIX_REAP_MAX_WAIT_MS;

  const killDirectChild = (signal: NodeJS.Signals) => {
    try {
      child.kill(signal);
    } catch {
      // Child already exited.
    }
  };

  const pid = child.pid;
  if (pid === undefined) {
    killDirectChild("SIGKILL");
    return Promise.resolve();
  }

  const termResult = sendPosixGroupSignal(pid, "SIGTERM", killProcess);
  if (termResult === "esrch") {
    return Promise.resolve();
  }

  let useDirectFallback = termResult === "error";
  if (useDirectFallback) {
    killDirectChild("SIGTERM");
  }

  return new Promise((resolve) => {
    let finished = false;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    let reapInterval: ReturnType<typeof setInterval> | undefined;
    let reapDeadline: ReturnType<typeof setTimeout> | undefined;

    const isDirectChildAlive = (): boolean => {
      if (child.exitCode !== null || child.signalCode !== null) {
        return false;
      }
      return sendPosixSignal(pid, 0, killProcess) !== "esrch";
    };

    const isTargetAlive = (): boolean => {
      if (useDirectFallback) {
        return isDirectChildAlive();
      }
      return sendPosixGroupSignal(pid, 0, killProcess) !== "esrch";
    };

    const cleanup = () => {
      if (graceTimer !== undefined) {
        clearTimeout(graceTimer);
        graceTimer = undefined;
      }
      if (reapInterval !== undefined) {
        clearInterval(reapInterval);
        reapInterval = undefined;
      }
      if (reapDeadline !== undefined) {
        clearTimeout(reapDeadline);
        reapDeadline = undefined;
      }
      child.off("exit", onChildExit);
    };

    const finish = () => {
      if (finished) {
        return;
      }
      finished = true;
      cleanup();
      resolve();
    };

    const forceKillGroup = () => {
      if (graceTimer !== undefined) {
        clearTimeout(graceTimer);
        graceTimer = undefined;
      }
      const killResult = sendPosixGroupSignal(pid, "SIGKILL", killProcess);
      if (killResult === "esrch") {
        finish();
        return;
      }
      if (killResult === "error") {
        useDirectFallback = true;
        killDirectChild("SIGKILL");
      } else {
        useDirectFallback = false;
      }
      if (!isTargetAlive()) {
        finish();
        return;
      }
      reapInterval = setInterval(() => {
        if (!isTargetAlive()) {
          finish();
        }
      }, reapPollMs);
      reapDeadline = setTimeout(finish, reapMaxWaitMs);
    };

    const onChildExit = () => {
      if (!isTargetAlive()) {
        finish();
      }
    };

    child.once("exit", onChildExit);

    if (child.exitCode !== null || child.signalCode !== null) {
      if (!isTargetAlive()) {
        finish();
        return;
      }
    }

    graceTimer = setTimeout(forceKillGroup, graceMs);
  });
}

export function resolveWindowsTaskkillPath(
  env: NodeJS.ProcessEnv = process.env,
  fileExists: (filePath: string) => boolean = existsSync,
): string {
  const systemRoot = env.SystemRoot || env.WINDIR || "C:\\Windows";
  const candidate = path.join(systemRoot, "System32", "taskkill.exe");
  return fileExists(candidate) ? candidate : "taskkill";
}

export function terminateWindowsProcessTree(
  child: WindowsChildProcessLike,
  deps: TerminateWindowsProcessTreeDeps = {},
): Promise<void> {
  const spawnKiller = deps.spawnKiller ?? spawn;
  const env = deps.env ?? process.env;
  const fileExists = deps.fileExists ?? existsSync;
  const timeoutMs = deps.timeoutMs ?? WINDOWS_TASKKILL_TIMEOUT_MS;

  const pid = child.pid;
  if (pid === undefined) {
    try {
      child.kill();
    } catch {
      // Child already exited.
    }
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    let finished = false;
    let killer: WindowsKillerProcessLike | undefined;

    const finish = () => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(killerTimer);
      resolve();
    };

    const fallbackKill = () => {
      if (finished) {
        return;
      }
      try {
        child.kill();
      } catch {
        // Child already exited.
      }
      finish();
    };

    const killerTimer = setTimeout(() => {
      try {
        killer?.kill();
      } catch {
        // Ignore taskkill cleanup errors.
      }
      fallbackKill();
    }, timeoutMs);

    try {
      const taskkillPath = resolveWindowsTaskkillPath(env, fileExists);
      killer = spawnKiller(taskkillPath, ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.once("error", fallbackKill);
      killer.once("close", (code) => {
        if (code !== 0) {
          fallbackKill();
          return;
        }
        finish();
      });
    } catch {
      fallbackKill();
    }
  });
}

function terminateHookProcess(child: ChildProcess): Promise<void> {
  if (process.platform === "win32") {
    return terminateWindowsProcessTree(child);
  }
  return terminatePosixProcessGroup(child);
}

function parseHookStdout(stdout: string): HookCommandOutput | null {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as HookCommandOutput;
  } catch {
    return null;
  }
}

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.F_OK | constants.R_OK);
    if (process.platform !== "win32") {
      await access(filePath, constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export async function runCommandHook(
  options: RunCommandHookOptions,
): Promise<RunCommandHookResult> {
  const { definition, inputJson, logger } = options;
  let commandPath: string;
  try {
    commandPath = resolveHookCommandPath(definition);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Hook command path is invalid.";
    logger?.(message);
    const baseRecord: HookExecutionRecord = {
      definition,
      exitCode: null,
      stdout: null,
      stderr: message,
      timedOut: false,
      failed: true,
    };
    if (definition.failClosed) {
      return {
        record: baseRecord,
        effectiveOutput: { permission: "deny", userMessage: message },
        denied: true,
      };
    }
    return { record: baseRecord, effectiveOutput: null, denied: false };
  }
  const timeoutSeconds =
    definition.timeout !== undefined && definition.timeout > 0
      ? definition.timeout
      : DEFAULT_HOOK_TIMEOUT_SECONDS;
  const timeoutMs = timeoutSeconds * 1000;

  const baseRecord: HookExecutionRecord = {
    definition,
    exitCode: null,
    stdout: null,
    stderr: "",
    timedOut: false,
    failed: false,
  };

  if (!(await isExecutable(commandPath))) {
    logger?.(`Hook command not found or not accessible: ${commandPath}`);
    baseRecord.failed = true;
    baseRecord.stderr = `Hook command not found: ${commandPath}`;
    if (definition.failClosed) {
      return {
        record: baseRecord,
        effectiveOutput: { permission: "deny", userMessage: baseRecord.stderr },
        denied: true,
      };
    }
    return { record: baseRecord, effectiveOutput: null, denied: false };
  }

  return new Promise((resolve) => {
    const isWindows = process.platform === "win32";
    const child = spawn(commandPath, [], {
      cwd: definition.configDir,
      stdio: ["pipe", "pipe", "pipe"],
      env: buildHookEnvironment(),
      ...(isWindows ? { windowsHide: true } : { detached: true }),
    });

    const stdoutCollector = createBoundedCollector(HOOK_MAX_STDOUT_BYTES, {
      discardOnOverflow: true,
    });
    const stderrCollector = createBoundedCollector(HOOK_MAX_STDERR_BYTES, {
      truncationMarker: STDERR_TRUNCATION_MARKER,
    });
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      void terminateHookProcess(child).finally(() => {
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        const stderrText = stderrCollector.toString().trim();
        const record: HookExecutionRecord = {
          ...baseRecord,
          exitCode: null,
          stderr: stderrText || "Hook timed out.",
          timedOut: true,
          failed: true,
        };
        if (definition.failClosed) {
          resolve({
            record,
            effectiveOutput: { permission: "deny", userMessage: "Hook timed out." },
            denied: true,
          });
          return;
        }
        resolve({ record, effectiveOutput: null, denied: false });
      });
    }, timeoutMs);
    timer.unref();

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutCollector.append(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrCollector.append(chunk);
    });

    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      const record: HookExecutionRecord = {
        ...baseRecord,
        exitCode: null,
        stderr: error.message,
        failed: true,
      };
      if (definition.failClosed) {
        resolve({
          record,
          effectiveOutput: { permission: "deny", userMessage: error.message },
          denied: true,
        });
        return;
      }
      resolve({ record, effectiveOutput: null, denied: false });
    });

    child.on("close", (code) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);

      const stdoutTruncated = stdoutCollector.truncated;
      const stdoutText = stdoutTruncated ? "" : stdoutCollector.toString();
      const stderrText = stderrCollector.toString().trim();

      const parsed = stdoutTruncated ? null : parseHookStdout(stdoutText);
      const invalidJson = !stdoutTruncated && stdoutText.trim().length > 0 && parsed === null;
      const failed = code !== 0 && code !== DENY_EXIT_CODE;
      const deniedByExit = code === DENY_EXIT_CODE;
      const deniedByOutput = parsed?.permission === "deny";
      const denied = deniedByExit || deniedByOutput;

      const record: HookExecutionRecord = {
        definition,
        exitCode: code,
        stdout: parsed,
        stderr: stdoutTruncated ? stderrText || STDOUT_OVERFLOW_MESSAGE : stderrText,
        timedOut: false,
        failed: failed || invalidJson || stdoutTruncated,
      };

      if (stdoutTruncated) {
        logger?.(STDOUT_OVERFLOW_MESSAGE);
        if (definition.failClosed) {
          resolve({
            record,
            effectiveOutput: { permission: "deny", userMessage: STDOUT_OVERFLOW_MESSAGE },
            denied: true,
          });
          return;
        }
        resolve({
          record,
          effectiveOutput: deniedByExit ? { permission: "deny" } : null,
          denied: deniedByExit,
        });
        return;
      }

      if (invalidJson && definition.failClosed) {
        resolve({
          record,
          effectiveOutput: { permission: "deny", userMessage: "Hook returned invalid JSON." },
          denied: true,
        });
        return;
      }

      if (failed && definition.failClosed) {
        resolve({
          record,
          effectiveOutput: {
            permission: "deny",
            userMessage: stderrText || `Hook exited with code ${String(code)}.`,
          },
          denied: true,
        });
        return;
      }

      resolve({
        record,
        effectiveOutput: deniedByExit ? { permission: "deny", ...parsed } : parsed,
        denied,
      });
    });

    child.stdin.on("error", () => {
      // Ignore EPIPE/closed-pipe errors when a hook exits without reading stdin.
    });
    child.stdin.write(inputJson);
    child.stdin.end();
  });
}
