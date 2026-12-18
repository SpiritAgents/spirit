import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "vitest";

import { checkExtensionPackage } from "../check-package.js";
import { parseExtensionDumpText } from "../schema.js";

import { initExtension } from "./init.js";
import { parseCapabilitiesFlag } from "./prompts.js";

const targetDirs: string[] = [];

async function targetDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "extension-scaffold-test-"));
  targetDirs.push(dir);
  return path.join(dir, "my-ext");
}

afterEach(async () => {
  await Promise.all(targetDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test("scaffolds all capabilities into a valid dump and parseable artifacts", async () => {
  const dir = await targetDir();
  await initExtension({
    name: "my-ext",
    targetDir: dir,
    capabilities: [
      "skills",
      "rules",
      "desktop-css",
      "desktop-settings-page",
      "desktop-pages",
      "desktop-views",
      "desktop-tabs",
      "system-prompt",
      "mcp",
      "hooks",
      "authorization",
      "automation-triggers",
    ],
  });

  const dump = parseExtensionDumpText(
    await readFile(path.join(dir, ".spirit", "extension.json"), "utf8"),
  );
  assert.deepEqual(await checkExtensionPackage(dir), []);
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
  ]);
  const contributes = dump.manifest.contributes;
  assert.ok(contributes?.skills?.length === 1);
  assert.ok(contributes?.rules);
  const ui = contributes?.ui;
  assert.ok(ui && typeof ui === "object");
  assert.ok("css" in ui && Array.isArray(ui.css) && ui.css.length === 1);
  assert.ok("settingsPage" in ui && Boolean(ui.settingsPage));
  assert.ok("pages" in ui && Array.isArray(ui.pages) && ui.pages.length === 1);
  assert.ok("views" in ui && Array.isArray(ui.views) && ui.views.length >= 1);
  assert.ok("tabs" in ui && Array.isArray(ui.tabs) && ui.tabs.length === 1);
  assert.ok(Array.isArray(contributes?.authorizations) && contributes.authorizations.length === 1);
  const triggers = contributes?.["automation.triggers"];
  assert.ok(Array.isArray(triggers) && triggers.length === 1);
  assert.deepEqual(dump.manifest.consumes?.["automation.triggers"], {
    range: "^1.0.0",
    optional: true,
  });

  if (process.platform !== "win32") {
    const config = JSON.parse(await readFile(path.join(dir, "hooks.json"), "utf8"));
    const script = await stat(path.join(dir, config.hooks.sessionStart[0].command));
    assert.ok(script.mode & 0o111, "generated hook must be executable");
  }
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
