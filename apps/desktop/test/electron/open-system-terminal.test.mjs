import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, test, vi } from "vitest";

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

const tempDirs = [];

function makeTempDir() {
  const dir = path.resolve(
    process.cwd(),
    `../../tmp/open-system-terminal-test-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
  );
  mkdirSync(dir, { recursive: true });
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

function createFakeSpawn(failCommands) {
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
    if (failCommands.has(command)) {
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
    const dir = makeTempDir();
    const filePath = path.join(dir, "not-a-dir.txt");
    writeFileSync(filePath, "hello");

    assert.equal(assertExistingDirectory(dir), dir);
    assert.throws(() => assertExistingDirectory(""), /required/);
    assert.throws(() => assertExistingDirectory("   "), /required/);
    assert.throws(() => assertExistingDirectory(path.join(dir, "missing")), /does not exist/);
    assert.throws(() => assertExistingDirectory(filePath), /not a directory/);
  });

  test("Windows resolves WindowsApps/wt.exe without space typo and avoids cmd metacharacter parsing", () => {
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
    // Raw dir must never be interpolated into cmd /c arguments.
    assert.equal(candidates[1].args.join(" ").includes(weirdDir), false);
  });

  test("Linux falls through async ENOENT errors across modern terminals and falls back to shell.openPath without throwing", async () => {
    const dir = makeTempDir();
    const allLinuxCommands = new Set([
      "my-custom-term",
      "x-terminal-emulator",
      "ptyxis",
      "kgx",
      "gnome-terminal",
      "konsole",
      "xfce4-terminal",
      "kitty",
      "alacritty",
      "wezterm",
      "ghostty",
      "tilix",
      "terminator",
      "xterm",
    ]);

    // Case 1: earlier terminals missing, kitty succeeds.
    const failBeforeKitty = new Set([
      "my-custom-term",
      "x-terminal-emulator",
      "ptyxis",
      "kgx",
      "gnome-terminal",
      "konsole",
      "xfce4-terminal",
    ]);
    const partial = createFakeSpawn(failBeforeKitty);
    const openedPaths1 = [];
    openSystemTerminalInDirectory(dir, {
      platform: "linux",
      env: { TERMINAL: "my-custom-term" },
      spawn: partial.spawnFn,
      openPath: (target) => {
        openedPaths1.push(target);
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(
      partial.calls.map((c) => c.command),
      [
        "my-custom-term",
        "x-terminal-emulator",
        "ptyxis",
        "kgx",
        "gnome-terminal",
        "konsole",
        "xfce4-terminal",
        "kitty",
      ],
    );
    assert.deepEqual(partial.calls.at(-1).args, ["--directory", dir]);
    assert.equal(partial.calls.at(-1).options.cwd, dir);
    assert.equal(openedPaths1.length, 0);

    // Case 2: every terminal fails with async ENOENT -> falls back to openPath without unhandled error.
    const allFail = createFakeSpawn(allLinuxCommands);
    const openedPaths2 = [];
    openSystemTerminalInDirectory(dir, {
      platform: "linux",
      env: { TERMINAL: "my-custom-term" },
      spawn: allFail.spawnFn,
      openPath: (target) => {
        openedPaths2.push(target);
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(openedPaths2, [dir]);
    assert.ok(allFail.children.every((entry) => entry.child.unrefCalled));
  });

  test("macOS attaches error fallback to open -a Terminal without crashing", async () => {
    const dir = makeTempDir();
    const failing = createFakeSpawn(new Set(["open"]));
    const opened = [];
    openSystemTerminalInDirectory(dir, {
      platform: "darwin",
      env: {},
      spawn: failing.spawnFn,
      openPath: (target) => {
        opened.push(target);
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(failing.calls.length, 1);
    assert.equal(failing.calls[0].command, "open");
    assert.deepEqual(failing.calls[0].args, ["-a", "Terminal", "."]);
    assert.equal(failing.calls[0].options.cwd, dir);
    assert.deepEqual(opened, [dir]);
  });
});
