import assert from "node:assert/strict";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import {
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
