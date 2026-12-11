import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const DEFAULT_POSIX_SIGKILL_GRACE_MS = 150;
const DEFAULT_POSIX_REAP_POLL_MS = 15;
const DEFAULT_POSIX_REAP_MAX_WAIT_MS = 250;
const DEFAULT_WINDOWS_TASKKILL_TIMEOUT_MS = 3000;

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

export type ProcessTreeChildLike = PosixChildProcessLike & WindowsChildProcessLike;

export interface TerminateProcessTreeDeps
  extends TerminatePosixProcessGroupDeps, TerminateWindowsProcessTreeDeps {
  platform?: NodeJS.Platform;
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
  const graceMs = deps.graceMs ?? DEFAULT_POSIX_SIGKILL_GRACE_MS;
  const reapPollMs = deps.reapPollMs ?? DEFAULT_POSIX_REAP_POLL_MS;
  const reapMaxWaitMs = deps.reapMaxWaitMs ?? DEFAULT_POSIX_REAP_MAX_WAIT_MS;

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
  const timeoutMs = deps.timeoutMs ?? DEFAULT_WINDOWS_TASKKILL_TIMEOUT_MS;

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

/**
 * Terminates a child process and its descendant process tree across platforms:
 * uses `taskkill /PID <pid> /T /F` on Windows and process-group SIGTERM -> SIGKILL
 * escalation on POSIX (falling back to direct child signals on EPERM).
 */
export function terminateProcessTree(
  child: ProcessTreeChildLike,
  deps: TerminateProcessTreeDeps = {},
): Promise<void> {
  const platform = deps.platform ?? process.platform;
  if (platform === "win32") {
    return terminateWindowsProcessTree(child, deps);
  }
  return terminatePosixProcessGroup(child, deps);
}
