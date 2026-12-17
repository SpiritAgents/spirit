import { EventEmitter } from "node:events";
import path from "node:path";

import { describe, expect, test } from "vitest";

import {
  resolveWindowsTaskkillPath,
  terminateProcessTree,
  type ProcessTreeChildLike,
  type WindowsKillerProcessLike,
} from "./process-tree.js";

class FakeChild extends EventEmitter implements ProcessTreeChildLike {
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
  kill(): boolean {
    return true;
  }
}

describe("terminateProcessTree on POSIX", () => {
  test("treats ESRCH on SIGTERM as already gone without fallback kill", async () => {
    const child = new FakeChild(4242);
    await terminateProcessTree(child, {
      platform: "linux",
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
    const child = new FakeChild(4242);
    const signals: Array<{ pid: number; signal: NodeJS.Signals | 0 }> = [];
    await terminateProcessTree(child, {
      platform: "linux",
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
    const child = new FakeChild(5151);
    const signals: Array<{ pid: number; signal: NodeJS.Signals | 0 }> = [];
    let killed = false;
    await terminateProcessTree(child, {
      platform: "linux",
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

describe("terminateProcessTree on Windows", () => {
  test("kills the child directly only if taskkill fails", async () => {
    for (const code of [0, 128]) {
      const child = new FakeChild(7001);
      const killer = new FakeKillerProcess();
      let taskkillArgs: readonly string[] | undefined;
      await terminateProcessTree(child, {
        platform: "win32",
        fileExists: () => false,
        spawnKiller: (_, args) => {
          taskkillArgs = args;
          queueMicrotask(() => killer.emit("close", code, null));
          return killer;
        },
      });
      expect(taskkillArgs).toEqual(["/PID", "7001", "/T", "/F"]);
      expect(child.kills).toHaveLength(code === 0 ? 0 : 1);
    }
  });
});
