import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, test } from "vitest";

import { hooksUserConfigPath } from "@spiritagent/config/data-paths";

import { loadHooksConfigFileAt, validateHooksConfig } from "./loader.js";

test("validateHooksConfig reports missing script paths", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-hooks-validate-"));
  onTestFinished(() => rm(spiritDataDir, { recursive: true, force: true }));
  const userConfigPath = hooksUserConfigPath(spiritDataDir);
  const hooksDir = join(spiritDataDir, "hooks");
  await mkdir(hooksDir, { recursive: true });
  const scriptPath = join(hooksDir, "exists.sh");
  await writeFile(
    userConfigPath,
    JSON.stringify({
      version: 1,
      hooks: {
        sessionStart: [{ command: "hooks/exists.sh" }],
        preToolUse: [{ command: "hooks/missing.sh" }],
      },
    }),
    "utf8",
  );
  await writeFile(
    scriptPath,
    `#!/bin/bash
cat > /dev/null
echo '{}'
`,
    "utf8",
  );
  await chmod(scriptPath, 0o755);

  const report = validateHooksConfig({
    spiritDataDir,
    workspaceRoot: undefined,
  });

  assert.equal(report.entries.length, 2);
  const existing = report.entries.find((entry) => entry.command.includes("exists.sh"));
  const missing = report.entries.find((entry) => entry.command.includes("missing.sh"));
  assert.equal(existing?.exists, true);
  assert.equal(missing?.exists, false);
  assert.equal(report.summary.sessionStart, 1);
  assert.equal(report.summary.preToolUse, 1);
});

test("validateHooksConfig uses per-scope hook indexes", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-hooks-validate-index-"));
  const workspaceRoot = join(spiritDataDir, "workspace");
  onTestFinished(() => rm(spiritDataDir, { recursive: true, force: true }));
  const userConfigPath = hooksUserConfigPath(spiritDataDir);
  const workspaceConfigPath = join(workspaceRoot, ".spirit", "hooks.json");
  await mkdir(join(workspaceRoot, ".spirit"), { recursive: true });
  await writeFile(
    userConfigPath,
    JSON.stringify({
      version: 1,
      hooks: {
        preToolUse: [{ command: "hooks/user.sh" }],
      },
    }),
    "utf8",
  );
  await writeFile(
    workspaceConfigPath,
    JSON.stringify({
      version: 1,
      hooks: {
        preToolUse: [{ command: "hooks/workspace.sh" }],
      },
    }),
    "utf8",
  );

  const report = validateHooksConfig({ spiritDataDir, workspaceRoot });
  const userEntry = report.entries.find((entry) => entry.scope === "user");
  const workspaceEntry = report.entries.find((entry) => entry.scope === "workspace");

  assert.equal(userEntry?.index, 0);
  assert.equal(workspaceEntry?.index, 0);
});

test("loadHooksConfigFileAt caches unchanged files and invalidates on edit or deletion", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spirit-hooks-cache-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const configPath = join(dir, "hooks.json");

  await writeFile(
    configPath,
    JSON.stringify({ version: 1, hooks: { preToolUse: [{ command: "hooks/a.sh" }] } }),
    "utf8",
  );
  const past = new Date(Date.now() - 10_000);
  await utimes(configPath, past, past);

  const first = loadHooksConfigFileAt(configPath);
  const second = loadHooksConfigFileAt(configPath);
  assert.equal(first, second);
  assert.equal(first.hooks.preToolUse?.[0]?.command, "hooks/a.sh");

  await writeFile(
    configPath,
    JSON.stringify({ version: 1, hooks: { preToolUse: [{ command: "hooks/b.sh" }] } }),
    "utf8",
  );
  const newer = new Date(Date.now() - 5_000);
  await utimes(configPath, newer, newer);

  const updated = loadHooksConfigFileAt(configPath);
  assert.notEqual(updated, first);
  assert.equal(updated.hooks.preToolUse?.[0]?.command, "hooks/b.sh");

  await unlink(configPath);
  const deleted = loadHooksConfigFileAt(configPath);
  assert.deepEqual(deleted.hooks, {});
});
