import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import {
  clearLspCommandResolutionCache,
  isRustAnalyzerVersionOutputHealthy,
  preferWindowsSpawnableCommand,
  resolveCommandOnPath,
} from "./resolve-server.js";

test("isRustAnalyzerVersionOutputHealthy rejects rustup proxy infinite recursion", () => {
  assert.equal(
    isRustAnalyzerVersionOutputHealthy(
      'info: falling back to "/opt/homebrew/opt/rustup/bin/rust-analyzer"\nerror: infinite recursion detected',
    ),
    false,
  );
  assert.equal(
    isRustAnalyzerVersionOutputHealthy("rust-analyzer 1.96.0 (ac68faa2 2026-05-25)"),
    true,
  );
});

test("preferWindowsSpawnableCommand prefers .cmd over extensionless npm shim", async () => {
  const binDir = await mkdtemp(path.join(tmpdir(), "spirit-lsp-bin-"));
  const shim = path.join(binDir, "pyright-langserver");
  const cmd = `${shim}.cmd`;
  await writeFile(shim, "#!/bin/sh\n");
  await writeFile(cmd, "@echo off\r\n");
  const resolved = await preferWindowsSpawnableCommand(shim, "win32");
  assert.equal(resolved, cmd);
});

test("resolveCommandOnPath prefers Windows .cmd sibling for extensionless command path", async () => {
  const binDir = await mkdtemp(path.join(tmpdir(), "spirit-lsp-path-"));
  const shim = path.join(binDir, "pyright-langserver");
  const cmd = `${shim}.cmd`;
  await writeFile(shim, "#!/bin/sh\n");
  await writeFile(cmd, "@echo off\r\n");
  // resolveCommandOnPath checks X_OK, which is a no-op on Windows but requires the execute bit on POSIX.
  await chmod(cmd, 0o755);
  const result = await resolveCommandOnPath(shim, {}, "win32", ["--stdio"]);
  assert.equal(result?.command, cmd);
  assert.deepEqual(result?.args, ["--stdio"]);
});

test("resolveCommandOnPath preserves PATH precedence and invalidates on cache clear", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "spirit-lsp-path-cache-"));
  const dir1 = path.join(root, "first");
  const dir2 = path.join(root, "second");
  const platform = process.platform;
  const binName = platform === "win32" ? "demo-ls.cmd" : "demo-ls";
  const env =
    platform === "win32"
      ? { Path: `${dir1};${dir2};${dir1}`, PATHEXT: ".CMD;.EXE" }
      : { PATH: `${dir1}:${dir2}:${dir1}` };

  try {
    await Promise.all([mkdir(dir1, { recursive: true }), mkdir(dir2, { recursive: true })]);
    const bin2 = path.join(dir2, binName);
    await writeFile(bin2, platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\n");
    if (platform !== "win32") {
      await chmod(bin2, 0o755);
    }

    clearLspCommandResolutionCache();
    const first = await resolveCommandOnPath("demo-ls", env, platform, ["--stdio"]);
    assert.equal(first?.command, bin2);

    // Add a higher-priority binary in dir1; cached lookup stays stable until cleared.
    const bin1 = path.join(dir1, binName);
    await writeFile(bin1, platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\n");
    if (platform !== "win32") {
      await chmod(bin1, 0o755);
    }
    const cached = await resolveCommandOnPath("demo-ls", env, platform, ["--stdio"]);
    assert.equal(cached?.command, bin2);

    clearLspCommandResolutionCache();
    const refreshed = await resolveCommandOnPath("demo-ls", env, platform, ["--stdio"]);
    assert.equal(refreshed?.command, bin1);
  } finally {
    clearLspCommandResolutionCache();
    await rm(root, { recursive: true, force: true });
  }
});

test("command lookup skips missing PATH directories and resolves the first executable later on PATH", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "spirit-lsp-precedence-"));
  const directories = Array.from({ length: 18 }, (_, i) => path.join(root, "bin-" + i));
  const win = process.platform === "win32";
  const command = win ? "demo-ls.cmd" : "demo-ls";
  const env = win
    ? { Path: directories.join(";"), PATHEXT: ".CMD;.EXE" }
    : { PATH: directories.join(":") };
  try {
    for (const index of [11, 12, 17]) {
      const directory = directories[index]!;
      await mkdir(directory);
      await writeFile(path.join(directory, command), "", { mode: 0o755 });
    }
    const [first, second] = await Promise.all([
      resolveCommandOnPath("demo-ls", env, process.platform, ["--stdio"]),
      resolveCommandOnPath("demo-ls", env, process.platform, []),
    ]);
    const expected = path.join(directories[11]!, command);
    assert.deepEqual(first, { command: expected, args: ["--stdio"] });
    assert.deepEqual(second, { command: expected, args: [] });
    assert.equal(await resolveCommandOnPath("missing", env), undefined);
  } finally {
    clearLspCommandResolutionCache();
    await rm(root, { recursive: true, force: true });
  }
});
