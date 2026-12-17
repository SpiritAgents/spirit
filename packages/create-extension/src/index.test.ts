import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, vi } from "vitest";

import { parseExtensionDumpText } from "@spiritagent/extension-toolkit";

import { runCreateExtensionCli } from "./index.js";

test("noninteractive CLI scaffolds the requested capabilities in the target directory", async ({
  onTestFinished,
}) => {
  const parent = await mkdtemp(path.join(tmpdir(), "create-extension-test-"));
  onTestFinished(() => rm(parent, { recursive: true, force: true }));
  const targetDir = path.join(parent, "demo-ext");

  const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    const exitCode = await runCreateExtensionCli([
      targetDir,
      "--name",
      "demo-ext",
      "--capabilities",
      "skills,rules",
    ]);
    assert.equal(exitCode, 0);
  } finally {
    output.mockRestore();
  }
  const rawDump = await readFile(path.join(targetDir, ".spirit", "extension.json"), "utf8");
  const dump = parseExtensionDumpText(rawDump);
  assert.equal(dump.name, "demo-ext");
  assert.deepEqual(dump.manifest.requestedCapabilities, ["skills", "rules"]);
});
