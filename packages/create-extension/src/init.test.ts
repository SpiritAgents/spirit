import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "vitest";

import { parseExtensionDumpText } from "@spiritagent/extension-toolkit";

import { initExtension, type InitExtensionOptions } from "./init.js";
import { parseCapabilitiesFlag } from "./prompts.js";

const targetDirs: string[] = [];

async function targetDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "create-extension-test-"));
  targetDirs.push(dir);
  return path.join(dir, "my-ext");
}

async function scaffold(
  overrides: Partial<InitExtensionOptions> & { name?: string } = {},
): Promise<{ dir: string; files: Record<string, string> }> {
  const dir = await targetDir();
  const result = await initExtension({
    name: "my-ext",
    capabilities: [],
    targetDir: dir,
    ...overrides,
  });
  const files: Record<string, string> = {};
  for (const relativePath of result.filesWritten) {
    files[relativePath] = await readFile(path.join(dir, ...relativePath.split("/")), "utf8");
  }
  return { dir, files };
}

afterEach(async () => {
  await Promise.all(targetDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test("scaffolds all capabilities into a valid dump and parseable artifacts", async () => {
  const { files } = await scaffold({
    capabilities: [
      "skills",
      "rules",
      "desktop-css",
      "desktop-settings-page",
      "desktop-views",
      "desktop-tabs",
      "system-prompt",
      "mcp",
      "hooks",
      "authorization",
      "automation-triggers",
    ],
  });

  const dump = parseExtensionDumpText(files[".spirit/extension.json"] ?? "");
  assert.equal(dump.name, "my-ext");
  assert.equal(dump.sourceId, "self-declared");
  assert.deepEqual(dump.manifest.secretSlots, ["oauthAccessToken"]);
  assert.deepEqual(dump.manifest.requestedCapabilities, [
    "skills",
    "rules",
    "ui",
    "system-prompt",
    "mcp",
    "hooks",
    "secret-storage",
    "automation-triggers",
  ]);
  const contributes = dump.manifest.contributes;
  assert.ok(contributes?.skills?.length === 1);
  assert.ok(contributes?.rules);
  const ui = contributes?.ui;
  assert.ok(ui && typeof ui === "object");
  assert.ok("css" in ui && Array.isArray(ui.css) && ui.css.length === 1);
  assert.ok("settingsPage" in ui && Boolean(ui.settingsPage));
  assert.ok("views" in ui && Array.isArray(ui.views) && ui.views.length >= 1);
  assert.ok("tabs" in ui && Array.isArray(ui.tabs) && ui.tabs.length === 1);
  assert.ok(Array.isArray(contributes?.authorizations) && contributes.authorizations.length === 1);
  assert.ok(
    Array.isArray(contributes?.automationTriggers) && contributes.automationTriggers.length === 1,
  );

  assert.equal(JSON.parse(files["package.json"] ?? "{}").main, "index.mjs");
  assert.ok(files["index.mjs"]?.includes("export function activate"));
  assert.equal(JSON.parse(files["mcp.json"] ?? "{}").servers.example.type, "stdio");
  assert.equal(
    JSON.parse(files["hooks.json"] ?? "{}").hooks.sessionStart[0]?.command,
    "hooks/session-start.sh",
  );
  assert.ok(files["skills/my-ext/SKILL.md"]?.startsWith("---\nname: my-ext\ndescription:"));
});

test("hook scripts scaffold as executable on POSIX hosts", async () => {
  if (process.platform === "win32") {
    return;
  }
  const { dir } = await scaffold({ capabilities: ["hooks"] });
  const script = await stat(path.join(dir, "hooks", "session-start.sh"));
  assert.ok(script.mode & 0o111, "hook script should carry the executable bit");
});

test("an invalid extension name is rejected with the toolkit rule", async () => {
  await assert.rejects(
    initExtension({ name: "Not Kebab", capabilities: [], targetDir: await targetDir() }),
    /kebab-case/,
  );
});

test("a non-empty target directory is rejected", async () => {
  const dir = await targetDir();
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "existing.txt"), "occupied", "utf8");
  await assert.rejects(
    initExtension({ name: "my-ext", capabilities: [], targetDir: dir }),
    /not empty/,
  );
});

test("parseCapabilitiesFlag validates and de-duplicates", () => {
  assert.deepEqual(parseCapabilitiesFlag("skills, rules,skills"), ["skills", "rules"]);
  assert.throws(() => parseCapabilitiesFlag("skills,nope"), /Unknown capability/);
});
