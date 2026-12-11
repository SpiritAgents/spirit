import { EventEmitter } from "node:events";
import path from "node:path";

import { describe, expect, test } from "vitest";

import {
  resolveWindowsTaskkillPath,
  sendPosixGroupSignal,
  terminatePosixProcessGroup,
  terminateProcessTree,
  terminateWindowsProcessTree,
  type PosixChildProcessLike,
  type WindowsChildProcessLike,
  type WindowsKillerProcessLike,
} from "./process-tree.js";

class FakePosixChild extends EventEmitter implements PosixChildProcessLike {
  readonly pid: number | undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly kills: Array<NodeJS.Signals | number | undefined> = [];

  constructor(pid: number | undefined = 4242) {
    super();
    this.pid = pid;
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.kills.push(signal);
    return true;
  }
}

class FakeKillerProcess extends EventEmitter implements WindowsKillerProcessLike {
  killed = false;

  kill(): boolean {
    this.killed = true;
    return true;
  }
}

describe("sendPosixGroupSignal", () => {
  test("returns tri-state signaled, esrch, and error", () => {
    const calls: Array<{ pid: number; signal: NodeJS.Signals | 0 }> = [];
    expect(
      sendPosixGroupSignal(4242, "SIGTERM", (pid, signal) => {
        calls.push({ pid, signal });
      }),
    ).toBe("signaled");
    expect(calls).toEqual([{ pid: -4242, signal: "SIGTERM" }]);

    expect(
      sendPosixGroupSignal(4242, "SIGTERM", () => {
        const error = new Error("missing") as NodeJS.ErrnoException;
        error.code = "ESRCH";
        throw error;
      }),
    ).toBe("esrch");

    expect(
      sendPosixGroupSignal(4242, "SIGKILL", () => {
        const error = new Error("denied") as NodeJS.ErrnoException;
        error.code = "EPERM";
        throw error;
      }),
    ).toBe("error");
  });
});

describe("terminatePosixProcessGroup", () => {
  test("treats ESRCH on SIGTERM as already gone without fallback kill", async () => {
    const child = new FakePosixChild(4242);
    await terminatePosixProcessGroup(child, {
      killProcess: () => {
        const error = new Error("missing") as NodeJS.ErrnoException;
        error.code = "ESRCH";
        throw error;
      },
      graceMs: 10,
    });
    expect(child.kills).toEqual([]);
  });

  test("falls back to direct child signals on EPERM and polls direct PID liveness", async () => {
    const child = new FakePosixChild(4242);
    const signals: Array<{ pid: number; signal: NodeJS.Signals | 0 }> = [];
    await terminatePosixProcessGroup(child, {
      graceMs: 5,
      reapPollMs: 5,
      reapMaxWaitMs: 50,
      killProcess: (pid, signal) => {
        signals.push({ pid, signal });
        if (pid < 0) {
          const error = new Error("eperm") as NodeJS.ErrnoException;
          error.code = "EPERM";
          throw error;
        }
        const error = new Error("missing") as NodeJS.ErrnoException;
        error.code = "ESRCH";
        throw error;
      },
    });
    expect(child.kills).toEqual(["SIGTERM", "SIGKILL"]);
    expect(signals.some((entry) => entry.pid === 4242 && entry.signal === 0)).toBe(true);
  });

  test("escalates from SIGTERM to SIGKILL after grace period", async () => {
    const child = new FakePosixChild(5151);
    const signals: Array<{ pid: number; signal: NodeJS.Signals | 0 }> = [];
    let killed = false;
    await terminatePosixProcessGroup(child, {
      graceMs: 5,
      reapPollMs: 5,
      reapMaxWaitMs: 50,
      killProcess: (pid, signal) => {
        signals.push({ pid, signal });
        if (signal === "SIGKILL") {
          killed = true;
          return;
        }
        if (signal === 0 && killed) {
          const error = new Error("gone") as NodeJS.ErrnoException;
          error.code = "ESRCH";
          throw error;
        }
      },
    });
    expect(signals).toContainEqual({ pid: -5151, signal: "SIGTERM" });
    expect(signals).toContainEqual({ pid: -5151, signal: "SIGKILL" });
  });
});

describe("resolveWindowsTaskkillPath", () => {
  test("prefers SystemRoot System32 taskkill.exe and falls back to taskkill", () => {
    const expectedSystemRoot = path.join("C:\\Windows", "System32", "taskkill.exe");
    expect(
      resolveWindowsTaskkillPath(
        { SystemRoot: "C:\\Windows" },
        (candidate) => candidate === expectedSystemRoot,
      ),
    ).toBe(expectedSystemRoot);

    const expectedWindir = path.join("D:\\Win", "System32", "taskkill.exe");
    expect(
      resolveWindowsTaskkillPath(
        { WINDIR: "D:\\Win" },
        (candidate) => candidate === expectedWindir,
      ),
    ).toBe(expectedWindir);

    expect(resolveWindowsTaskkillPath({ SystemRoot: "D:\\Win" }, () => false)).toBe("taskkill");
  });
});

describe("terminateWindowsProcessTree", () => {
  test("skips fallback kill on exit 0 and falls back on non-zero exit", async () => {
    const successKills: number[] = [];
    const successChild: WindowsChildProcessLike = {
      pid: 7001,
      kill: () => {
        successKills.push(1);
        return true;
      },
    };
    await terminateWindowsProcessTree(successChild, {
      env: { SystemRoot: "C:\\Windows" },
      fileExists: () => false,
      spawnKiller: () => {
        const killer = new FakeKillerProcess();
        queueMicrotask(() => killer.emit("close", 0, null));
        return killer;
      },
    });
    expect(successKills).toEqual([]);

    const failureKills: number[] = [];
    const failureChild: WindowsChildProcessLike = {
      pid: 7002,
      kill: () => {
        failureKills.push(1);
        return true;
      },
    };
    await terminateWindowsProcessTree(failureChild, {
      env: { SystemRoot: "C:\\Windows" },
      fileExists: () => false,
      spawnKiller: () => {
        const killer = new FakeKillerProcess();
        queueMicrotask(() => killer.emit("close", 128, null));
        return killer;
      },
    });
    expect(failureKills).toEqual([1]);
  });
});

describe("terminateProcessTree", () => {
  test("routes to platform-specific strategy", async () => {
    const child = new FakePosixChild(8888);
    let spawnedWinKiller = false;
    await terminateProcessTree(child, {
      platform: "win32",
      fileExists: () => false,
      spawnKiller: () => {
        spawnedWinKiller = true;
        const killer = new FakeKillerProcess();
        queueMicrotask(() => killer.emit("close", 0, null));
        return killer;
      },
    });
    expect(spawnedWinKiller).toBe(true);

    let signaledPosix = false;
    await terminateProcessTree(child, {
      platform: "linux",
      killProcess: () => {
        signaledPosix = true;
        const error = new Error("gone") as NodeJS.ErrnoException;
        error.code = "ESRCH";
        throw error;
      },
    });
    expect(signaledPosix).toBe(true);
  });
});
