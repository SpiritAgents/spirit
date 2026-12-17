import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { writeFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import path from "node:path";

import { describe, test, vi } from "vitest";
import { createTempDir } from "./fixtures/temp-dir.mjs";

vi.mock("electron", () => ({
  shell: {
    openPath: async () => "",
  },
}));

import {
  assertExistingDirectory,
  buildSystemTerminalCandidates,
  openSystemTerminalInDirectory,
} from "../../electron/open-system-terminal.ts";

function createFakeSpawn(available) {
  const calls = [];
  const children = [];
  const spawnFn = (command, args, options) => {
    calls.push({ command, args, options });
    const child = Object.assign(new EventEmitter(), {
      unrefCalled: false,
      unref() {
        this.unrefCalled = true;
      },
    });
    children.push({ command, child });
    if (command !== available) {
      queueMicrotask(() => {
        child.emit(
          "error",
          Object.assign(new Error(`spawn ${command} ENOENT`), { code: "ENOENT" }),
        );
      });
    }
    return child;
  };
  return { spawnFn, calls, children };
}

describe("openSystemTerminalInDirectory", () => {
  test("assertExistingDirectory rejects empty, missing, and non-directory paths", () => {
    const dir = createTempDir();
    const filePath = path.join(dir, "not-a-dir.txt");
    writeFileSync(filePath, "hello");

    assert.equal(assertExistingDirectory(dir), dir);
    assert.throws(() => assertExistingDirectory(""), /required/);
    assert.throws(() => assertExistingDirectory("   "), /required/);
    assert.throws(() => assertExistingDirectory(path.join(dir, "missing")), /does not exist/);
    assert.throws(() => assertExistingDirectory(filePath), /not a directory/);
  });

  test("Windows passes paths with shell metacharacters safely to wt.exe and cmd", () => {
    const wtPath = "C:\\Users\\Alice\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe";
    const weirdDir = "C:\\Users\\A & B ^ (100%)\\my project";
    const weirdShell = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";

    const candidates = buildSystemTerminalCandidates(weirdDir, {
      platform: "win32",
      env: {
        LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local",
        ProgramFiles: "C:\\Program Files",
        ComSpec: "C:\\Windows\\System32\\cmd.exe",
      },
      existsSync: (candidate) => candidate === wtPath,
      defaultShell: () => ({ file: weirdShell, args: [] }),
    });

    assert.equal(candidates.length, 2);
    assert.equal(candidates[0].command, wtPath);
    assert.deepEqual(candidates[0].args, ["-d", weirdDir, weirdShell]);

    // Fallback passes cwd directly to CreateProcessW and shellFile via env indirection.
    assert.equal(candidates[1].command, "C:\\Windows\\System32\\cmd.exe");
    assert.equal(candidates[1].options.cwd, weirdDir);
    assert.equal(candidates[1].options.windowsVerbatimArguments, true);
    assert.equal(candidates[1].options.env.SPIRIT_SYSTEM_TERMINAL_SHELL, weirdShell);
    assert.deepEqual(candidates[1].args, ["/d", "/c", 'start "" "%SPIRIT_SYSTEM_TERMINAL_SHELL%"']);
  });

  test("Linux falls through async ENOENT errors across modern terminals and falls back to shell.openPath without throwing", async () => {
    const dir = createTempDir();
    const partial = createFakeSpawn("kitty");
    const openedPaths1 = [];
    openSystemTerminalInDirectory(dir, {
      platform: "linux",
      env: { TERMINAL: "my-custom-term" },
      spawn: partial.spawnFn,
      openPath: (target) => {
        openedPaths1.push(target);
      },
    });
    await setImmediate();
    assert.equal(partial.calls[0].command, "my-custom-term");
    assert.equal(partial.calls.at(-1).command, "kitty");
    assert.deepEqual(partial.calls.at(-1).args, ["--directory", dir]);
    assert.equal(partial.calls.at(-1).options.cwd, dir);
    assert.equal(openedPaths1.length, 0);

    const allFail = createFakeSpawn();
    const openedPaths2 = [];
    openSystemTerminalInDirectory(dir, {
      platform: "linux",
      env: { TERMINAL: "my-custom-term" },
      spawn: allFail.spawnFn,
      openPath: (target) => {
        openedPaths2.push(target);
      },
    });
    await setImmediate();
    assert.deepEqual(openedPaths2, [dir]);
    assert.ok(allFail.children.every((entry) => entry.child.unrefCalled));
  });

  test("macOS attaches error fallback to open -a Terminal without crashing", async () => {
    const dir = createTempDir();
    const failing = createFakeSpawn();
    const opened = [];
    openSystemTerminalInDirectory(dir, {
      platform: "darwin",
      env: {},
      spawn: failing.spawnFn,
      openPath: (target) => {
        opened.push(target);
      },
    });
    await setImmediate();
    assert.equal(failing.calls.length, 1);
    assert.equal(failing.calls[0].command, "open");
    assert.deepEqual(failing.calls[0].args, ["-a", "Terminal", "."]);
    assert.equal(failing.calls[0].options.cwd, dir);
    assert.deepEqual(opened, [dir]);
  });
});
