import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { LSP_SUPPORTED_EXTENSIONS } from "@spiritagent/agent-core";

import { languageIdForExtension } from "./paths.js";
import { discoverLspProvider, LSP_PROVIDERS } from "./providers.js";
import { buildDesktopLspSnapshot } from "./snapshot.js";

async function writeFakePyrightLangserver(
  binDir: string,
  platform: NodeJS.Platform,
): Promise<void> {
  if (platform === "win32") {
    await writeFile(path.join(binDir, "pyright-langserver.cmd"), "@echo off\r\n");
    return;
  }

  const executable = path.join(binDir, "pyright-langserver");
  await writeFile(executable, "#!/bin/sh\n");
  await chmod(executable, 0o755);
}

test("discoverLspProvider returns ready when a PATH candidate is executable", async () => {
  const binDir = await mkdtemp(path.join(tmpdir(), "spirit-lsp-provider-"));
  const platform = process.platform;

  try {
    await writeFakePyrightLangserver(binDir, platform);
    const env =
      platform === "win32" ? { Path: binDir, PATHEXT: ".COM;.EXE;.BAT;.CMD" } : { PATH: binDir };

    const result = await discoverLspProvider("pyright", env, platform);
    assert.equal(result.status, "ready");
    assert.ok(result.command);
    assert.deepEqual(result.args, ["--stdio"]);
  } finally {
    await rm(binDir, { recursive: true, force: true });
  }
});

test("providers match the agent's supported extensions and distinguish C from C++", () => {
  const providerExtensions = new Set(LSP_PROVIDERS.flatMap((provider) => provider.extensions));
  assert.deepEqual(providerExtensions, LSP_SUPPORTED_EXTENSIONS);
  assert.equal(languageIdForExtension("src/header.hpp"), "cpp");
  assert.equal(languageIdForExtension("src/main.c"), "c");
});

test("disabling LSP marks every provider as disabled", async () => {
  const snapshot = await buildDesktopLspSnapshot({ agents: { lsp: { enabled: false } } });
  assert.equal(snapshot.active, false);
  assert.equal(snapshot.providers.length, LSP_PROVIDERS.length);
  assert.ok(snapshot.providers.every((provider) => provider.status === "disabled"));
});
