import assert from "node:assert/strict";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { LSP_SUPPORTED_EXTENSIONS } from "@spiritagent/agent-core";

import { isLspSupportedPath, languageIdForExtension } from "./paths.js";
import { discoverLspProvider, LSP_PROVIDERS } from "./providers.js";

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
    await import("node:fs/promises").then(({ rm }) => rm(binDir, { recursive: true, force: true }));
  }
});

test("LSP provider descriptors own canonical extensions, language IDs, and probe hooks", () => {
  const providerExtensions = new Set(LSP_PROVIDERS.flatMap((provider) => provider.extensions));
  assert.deepEqual(providerExtensions, LSP_SUPPORTED_EXTENSIONS);

  assert.equal(isLspSupportedPath("/repo/main.py"), true);
  assert.equal(isLspSupportedPath("/repo/lib.rs"), true);
  assert.equal(isLspSupportedPath("/repo/app.ts"), false);
  assert.equal(isLspSupportedPath("/repo/app.tsx"), false);

  assert.equal(languageIdForExtension("src/main.py"), "python");
  assert.equal(languageIdForExtension("src/header.hpp"), "cpp");
  assert.equal(languageIdForExtension("src/main.c"), "c");
  assert.equal(languageIdForExtension("src/Main.java"), "java");
  assert.equal(languageIdForExtension("src/Program.cs"), "csharp");
  // Unhandled JS/TS extensions no longer carry dead mappings.
  assert.equal(languageIdForExtension("src/index.ts"), "plaintext");
  assert.equal(languageIdForExtension("src/app.tsx"), "plaintext");
  assert.equal(languageIdForExtension("src/app.js"), "plaintext");

  const jdtls = LSP_PROVIDERS.find((provider) => provider.id === "jdtls");
  assert.equal(typeof jdtls?.resolveForWorkspace, "function");

  const rustAnalyzer = LSP_PROVIDERS.find((provider) => provider.id === "rust-analyzer");
  assert.equal(typeof rustAnalyzer?.resolveLightweight, "function");
  assert.match(rustAnalyzer?.unavailableMessage ?? "", /rustup component add rust-analyzer/u);
});
