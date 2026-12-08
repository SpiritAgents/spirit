import assert from "node:assert/strict";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { discoverLspProvider } from "./providers.js";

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
