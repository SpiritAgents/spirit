import { spawn } from "node:child_process";
import { access, constants } from "node:fs/promises";

import {
  DEFAULT_HOOK_TIMEOUT_SECONDS,
  resolveHookCommandPath,
  type HookCommandOutput,
  type HookExecutionRecord,
  type ResolvedHookDefinition,
} from "@spiritagent/agent-core";
import { terminateProcessTree } from "@spiritagent/process/process-tree";

import { buildHookEnvironment } from "./hook-env.js";

export const HOOK_MAX_STDOUT_BYTES = 1024 * 1024;
export const HOOK_MAX_STDERR_BYTES = 1024 * 1024;

const DENY_EXIT_CODE = 2;
const STDOUT_OVERFLOW_MESSAGE = "Hook stdout exceeded maximum allowed size.";
const STDERR_TRUNCATION_MARKER = "\n[hook stderr truncated]";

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
      void terminateProcessTree(child).finally(() => {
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
