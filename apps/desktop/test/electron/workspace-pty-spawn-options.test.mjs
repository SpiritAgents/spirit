import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";

import {
  DEFAULT_PTY_COLS,
  DEFAULT_PTY_ROWS,
  WorkspacePtyManager,
  clampPtyCols,
  clampPtyRows,
} from "../../dist-electron/electron/workspace-pty.js";

function createFakeWebContents() {
  const sent = [];
  return {
    id: Math.floor(Math.random() * 1_000_000_000),
    sent,
    isDestroyed: () => false,
    send: (channel, payload) => {
      sent.push({ channel, payload });
    },
  };
}

function waitForExitPayload(webContents, id, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const poll = () => {
      const hit = webContents.sent.find(
        (entry) => entry.channel === "desktop:pty-exit" && entry.payload.id === id,
      );
      if (hit) {
        resolve(hit.payload);
        return;
      }
      if (Date.now() > deadline) {
        reject(new Error(`timed out waiting for pty exit of ${id}`));
        return;
      }
      setTimeout(poll, 25);
    };
    poll();
  });
}

async function withTempCwd(run) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "spirit-pty-spawn-"));
  try {
    await run(cwd);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

test("createSession passes file/args through to spawn and reports the exit code", async () => {
  await withTempCwd(async (cwd) => {
    const manager = new WorkspacePtyManager();
    const webContents = createFakeWebContents();
    const created = manager.createSession(webContents, {
      cwd,
      cols: 80,
      rows: 24,
      file: process.execPath,
      args: ["-e", "process.exit(7)"],
    });
    assert.equal(created.ok, true);
    const exit = await waitForExitPayload(webContents, created.id);
    assert.equal(exit.exitCode, 7);
  });
});

test("createSession merges env without mutating process.env", async () => {
  await withTempCwd(async (cwd) => {
    const manager = new WorkspacePtyManager();
    const webContents = createFakeWebContents();
    delete process.env.SPIRIT_PTY_SPAWN_OPTIONS_TEST;
    const created = manager.createSession(webContents, {
      cwd,
      cols: 80,
      rows: 24,
      file: process.execPath,
      args: ["-e", "process.stdout.write(process.env.SPIRIT_PTY_SPAWN_OPTIONS_TEST ?? 'missing')"],
      env: { SPIRIT_PTY_SPAWN_OPTIONS_TEST: "present" },
    });
    assert.equal(created.ok, true);
    await waitForExitPayload(webContents, created.id);
    const data = webContents.sent
      .filter((entry) => entry.channel === "desktop:pty-data" && entry.payload.id === created.id)
      .map((entry) => entry.payload.data)
      .join("");
    assert.ok(data.includes("present"), `expected pty output to include merged env, got: ${data}`);
    assert.equal(process.env.SPIRIT_PTY_SPAWN_OPTIONS_TEST, undefined);
  });
});

test("createSession without spawn options keeps the default interactive shell behavior", async () => {
  await withTempCwd(async (cwd) => {
    const manager = new WorkspacePtyManager();
    const webContents = createFakeWebContents();
    const created = manager.createSession(webContents, { cwd, cols: 80, rows: 24 });
    assert.equal(created.ok, true);
    assert.ok(created.shellDisplayName.length > 0);
    await manager.kill(webContents, created.id);
    await waitForExitPayload(webContents, created.id);
  });
});

test("createSession rejects an empty file", async () => {
  await withTempCwd(async (cwd) => {
    const manager = new WorkspacePtyManager();
    const webContents = createFakeWebContents();
    for (const file of ["", "   "]) {
      const created = manager.createSession(webContents, { cwd, cols: 80, rows: 24, file });
      assert.equal(created.ok, false);
      assert.match(created.error, /file/);
    }
  });
});

test("createSession returns an error result for missing, non-directory, or blank cwd", async () => {
  await withTempCwd(async (cwd) => {
    const manager = new WorkspacePtyManager();
    const webContents = createFakeWebContents();
    const filePath = path.join(cwd, "not-a-directory.txt");
    await writeFile(filePath, "hello");
    const missingPath = path.join(cwd, "does-not-exist");

    for (const badCwd of [missingPath, filePath, "", "   "]) {
      const created = manager.createSession(webContents, {
        cwd: badCwd,
        cols: 80,
        rows: 24,
      });
      assert.deepEqual(created, { ok: false, error: "cwd is not a valid directory" });
    }
  });
});

test("createSession defaults non-finite cols/rows to 80x24, sets COLORTERM=truecolor, and ignores non-finite resize", async () => {
  assert.equal(clampPtyCols(Number.NaN), DEFAULT_PTY_COLS);
  assert.equal(clampPtyCols(Number.POSITIVE_INFINITY), DEFAULT_PTY_COLS);
  assert.equal(clampPtyCols(undefined), DEFAULT_PTY_COLS);
  assert.equal(clampPtyCols(1), 2);
  assert.equal(clampPtyCols(999), 512);
  assert.equal(clampPtyRows(Number.NaN), DEFAULT_PTY_ROWS);
  assert.equal(clampPtyRows(Number.NEGATIVE_INFINITY), DEFAULT_PTY_ROWS);
  assert.equal(clampPtyRows(0), 1);
  assert.equal(clampPtyRows(999), 256);

  await withTempCwd(async (cwd) => {
    const prevColorTerm = process.env.COLORTERM;
    delete process.env.COLORTERM;
    const spawnCalls = [];
    const resizeCalls = [];
    const fakePty = {
      process: "zsh",
      onData: () => ({ dispose() {} }),
      onExit: () => ({ dispose() {} }),
      pause: () => {},
      resume: () => {},
      write: () => {},
      resize: (cols, rows) => {
        resizeCalls.push({ cols, rows });
      },
      kill: () => {},
    };
    const manager = new WorkspacePtyManager({
      loadPty: () => ({
        spawn(file, args, options) {
          spawnCalls.push({ file, args, options });
          return fakePty;
        },
      }),
    });

    try {
      const webContents = createFakeWebContents();
      const created = manager.createSession(webContents, {
        cwd,
        cols: Number.NaN,
        rows: Number.POSITIVE_INFINITY,
      });
      assert.equal(created.ok, true);
      assert.equal(spawnCalls.length, 1);
      assert.equal(spawnCalls[0].options.cols, DEFAULT_PTY_COLS);
      assert.equal(spawnCalls[0].options.rows, DEFAULT_PTY_ROWS);
      assert.equal(spawnCalls[0].options.env.COLORTERM, "truecolor");
      if (process.platform === "darwin") {
        assert.deepEqual(spawnCalls[0].args, ["-l"]);
      }

      // Non-finite resize calls are ignored; finite ones are clamped cleanly.
      manager.resize(webContents, created.id, Number.NaN, 30);
      manager.resize(webContents, created.id, 100, Number.POSITIVE_INFINITY);
      assert.equal(resizeCalls.length, 0);

      manager.resize(webContents, created.id, 120.8, 40.2);
      assert.deepEqual(resizeCalls, [{ cols: 120, rows: 40 }]);
    } finally {
      if (prevColorTerm === undefined) {
        delete process.env.COLORTERM;
      } else {
        process.env.COLORTERM = prevColorTerm;
      }
    }
  });
});
