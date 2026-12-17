import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, test, vi } from "vitest";
import { createTempDir } from "./fixtures/temp-dir.mjs";

import {
  DEFAULT_PTY_COLS,
  DEFAULT_PTY_ROWS,
  WorkspacePtyManager,
} from "../../dist-electron/electron/workspace-pty.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

function openSession(options) {
  const manager = new WorkspacePtyManager();
  const exit = Promise.withResolvers();
  const output = [];
  const webContents = {
    id: 1,
    isDestroyed: () => false,
    send(channel, payload) {
      if (channel === "desktop:pty-data") output.push(payload);
      if (channel === "desktop:pty-exit") exit.resolve(payload);
    },
  };
  const created = manager.createSession(webContents, {
    cwd: createTempDir(),
    cols: 80,
    rows: 24,
    ...options,
  });
  assert.equal(created.ok, true);
  return { manager, webContents, created, output, exit: exit.promise };
}

test("a real PTY passes arguments and an isolated environment to the child and returns its exit code", async () => {
  vi.stubEnv("SPIRIT_PTY_SPAWN_OPTIONS_TEST", "host");
  const { created, output, exit } = openSession({
    file: process.execPath,
    args: ["-e", "console.log(process.env.SPIRIT_PTY_SPAWN_OPTIONS_TEST); process.exitCode = 7;"],
    env: { SPIRIT_PTY_SPAWN_OPTIONS_TEST: "child" },
  });
  const result = await exit;
  assert.equal(result.id, created.id);
  assert.equal(result.exitCode, 7);
  for (const frame of output) assert.equal(frame.id, created.id);
  const text = output.map((frame) => frame.data).join("");
  assert.ok(text.includes("child"));
  assert.equal(process.env.SPIRIT_PTY_SPAWN_OPTIONS_TEST, "host");
});

test("the default interactive shell exits when its session is killed", async () => {
  const { manager, webContents, created, exit } = openSession();
  assert.ok(created.shellDisplayName.length > 0);
  manager.kill(webContents, created.id);
  assert.equal((await exit).id, created.id);
});

test("invalid commands and missing, non-directory or blank working directories never spawn a PTY", () => {
  const spawn = vi.fn();
  const manager = new WorkspacePtyManager({ loadPty: () => ({ spawn }) });
  const cwd = createTempDir();
  for (const invalid of [
    { cwd, file: "   " },
    { cwd: path.join(cwd, "missing") },
    { cwd: import.meta.filename },
    { cwd: "   " },
  ]) {
    const result = manager.createSession({ id: 1 }, { cols: 80, rows: 24, ...invalid });
    assert.equal(result.ok, false);
  }
  assert.equal(spawn.mock.calls.length, 0);
});

test("non-finite sizes default at startup and are ignored on resize while finite dimensions are clamped", () => {
  vi.stubEnv("COLORTERM", undefined);
  if (process.platform === "darwin") vi.stubEnv("SPIRIT_TERMINAL_SHELL", "/bin/sh");
  const resize = vi.fn();
  const spawn = vi.fn(() => ({ process: "sh", onData() {}, onExit() {}, resize }));
  const manager = new WorkspacePtyManager({ loadPty: () => ({ spawn }) });
  const webContents = { id: 1 };
  const created = manager.createSession(webContents, {
    cwd: import.meta.dirname,
    cols: Number.NaN,
    rows: Number.POSITIVE_INFINITY,
  });
  assert.equal(created.ok, true);
  const [, args, options] = spawn.mock.calls[0];
  assert.equal(options.cols, DEFAULT_PTY_COLS);
  assert.equal(options.rows, DEFAULT_PTY_ROWS);
  assert.equal(options.env.COLORTERM, "truecolor");
  if (process.platform === "darwin") assert.deepEqual(args, ["-l"]);

  manager.resize(webContents, created.id, Number.NaN, 30);
  manager.resize(webContents, created.id, 100, Number.POSITIVE_INFINITY);
  manager.resize(webContents, created.id, 120.8, 40.2);
  manager.resize(webContents, created.id, 1, 999);
  manager.resize(webContents, created.id, 999, 0);
  assert.deepEqual(resize.mock.calls, [
    [120, 40],
    [2, 256],
    [512, 1],
  ]);
});
