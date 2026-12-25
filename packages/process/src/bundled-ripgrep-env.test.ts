import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { test } from "vitest";

import { rgPath } from "@vscode/ripgrep";

import {
  SPIRIT_RG_BIN_DIR_ENV,
  SPIRIT_RG_PATH_ENV,
  SPIRIT_SHELL_USE_BUNDLED_RG_ENV,
  buildAgentShellEnvironment,
} from "./bundled-ripgrep-env.js";
import { runShell } from "./shell-execution.js";
import { applyPreviewPaths, buildUserShellEnvironment } from "./shell-environment.js";

function pathSeparator(): string {
  return process.platform === "win32" ? ";" : ":";
}

function resolvePathEnvKey(env: NodeJS.ProcessEnv): string {
  if (process.platform !== "win32") {
    return "PATH";
  }
  return Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "Path";
}

test("preview terminals and daemon commands inherit only the user's original paths", () => {
  const original = {
    PATH: "/usr/bin",
    SPIRIT_SHELL_USE_BUNDLED_RG: "0",
    SPIRIT_DATA_DIR: "/custom/data",
    SPIRIT_WORKSPACE_ROOT: "/custom/checkout",
  };
  const host = {
    ...original,
    SPIRIT_PREVIEW_ID: "abcdef0123456789",
    SPIRIT_PREVIEW_WORKSPACE_ROOT: "/preview/checkout",
    SPIRIT_PREVIEW_NAME: "Preview",
    SPIRIT_PREVIEW_PROVIDERS: "primary",
  };
  applyPreviewPaths(host, {
    SPIRIT_DATA_DIR: "/preview/data",
    SPIRIT_SERVER_DATA_DIR: "/preview/data",
    SPIRIT_WORKSPACE_ROOT: host.SPIRIT_PREVIEW_WORKSPACE_ROOT,
  });
  const daemon = { ...host };
  assert.deepEqual(buildUserShellEnvironment(host), original);
  assert.deepEqual(buildAgentShellEnvironment(daemon), original);
  assert.deepEqual(host, daemon);
  assert.equal(host.SPIRIT_DATA_DIR, "/preview/data");
  assert.equal(host.SPIRIT_WORKSPACE_ROOT, "/preview/checkout");
  assert.equal(host.SPIRIT_PREVIEW_PROVIDERS, "primary");
});

test("ordinary shells keep explicit host path overrides", () => {
  const env = {
    SPIRIT_DATA_DIR: "/custom/data",
    SPIRIT_SERVER_DATA_DIR: "/custom/server",
    SPIRIT_WORKSPACE_ROOT: "/custom/checkout",
  };
  assert.deepEqual(buildUserShellEnvironment(env), env);
});

test("buildAgentShellEnvironment skips injection when SPIRIT_SHELL_USE_BUNDLED_RG=0", () => {
  const baseEnv = {
    PATH: "/usr/bin:/bin",
    [SPIRIT_SHELL_USE_BUNDLED_RG_ENV]: "0",
  };
  const env = buildAgentShellEnvironment(baseEnv);
  const pathKey = resolvePathEnvKey(env);

  assert.equal(env[pathKey], "/usr/bin:/bin");
  assert.equal(env[SPIRIT_RG_PATH_ENV], undefined);
  assert.equal(env[SPIRIT_RG_BIN_DIR_ENV], undefined);
});

test("buildAgentShellEnvironment respects external SPIRIT_RG_PATH override", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "spirit-rg-override-"));
  const fakeRg = join(tempDir, process.platform === "win32" ? "rg.exe" : "rg");

  try {
    await writeFile(fakeRg, "#!/bin/sh\n", "utf8");
    const baseEnv = {
      PATH: "/usr/bin",
      [SPIRIT_RG_PATH_ENV]: fakeRg,
    };
    const env = buildAgentShellEnvironment(baseEnv);

    assert.equal(env[SPIRIT_RG_PATH_ENV], fakeRg);
    assert.equal(env[SPIRIT_RG_BIN_DIR_ENV], tempDir);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("building the shell environment prepends the bundled binary directory only once", () => {
  const binDir = dirname(rgPath);
  const baseEnv = buildAgentShellEnvironment({ PATH: "/usr/bin" });
  const env = buildAgentShellEnvironment(baseEnv);
  const pathKey = resolvePathEnvKey(env);

  assert.equal(env[pathKey], binDir + pathSeparator() + "/usr/bin");
  assert.equal(env[SPIRIT_RG_PATH_ENV], rgPath);
  assert.equal(env[SPIRIT_RG_BIN_DIR_ENV], binDir);
});

test("runShell resolves rg from bundled PATH", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-shell-rg-"));
  const locateCommand = process.platform === "win32" ? "where rg" : "command -v rg";

  try {
    const { result: locateResult } = runShell({
      workspaceRoot,
      command: locateCommand,
    });
    const located = await locateResult;

    assert.equal(located.exitCode, 0);
    const resolvedPath = located.stdout.trim().split(/\r?\n/)[0]?.trim();
    assert.equal(resolvedPath, rgPath);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});
