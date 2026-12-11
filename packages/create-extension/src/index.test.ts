import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "vitest";

import { parseExtensionDumpText } from "@spiritagent/extension-toolkit";

import {
  CAPABILITY_DEFINITIONS,
  INIT_CAPABILITY_IDS,
  initExtension,
  isInitCapabilityId,
  runCreateExtensionCli,
  titleFromName,
} from "./index.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test("re-exports the toolkit scaffold API and creates a valid extension", async () => {
  assert.ok(CAPABILITY_DEFINITIONS.length > 0);
  assert.ok(INIT_CAPABILITY_IDS.includes("skills"));
  assert.equal(isInitCapabilityId("skills"), true);
  assert.equal(isInitCapabilityId("unknown"), false);
  assert.equal(titleFromName("demo-ext"), "Demo Ext");
  assert.equal(typeof runCreateExtensionCli, "function");

  const parent = await mkdtemp(path.join(tmpdir(), "create-extension-alias-test-"));
  tempDirs.push(parent);
  const targetDir = path.join(parent, "demo-ext");

  const result = await initExtension({
    name: "demo-ext",
    capabilities: ["skills", "rules"],
    targetDir,
  });

  const rawDump = await readFile(path.join(result.targetDir, ".spirit", "extension.json"), "utf8");
  const dump = parseExtensionDumpText(rawDump);
  assert.equal(dump.name, "demo-ext");
  assert.deepEqual(dump.manifest.requestedCapabilities, ["skills", "rules"]);
});
