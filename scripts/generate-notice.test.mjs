import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { generateNotice } from "./generate-notice.mjs";

test("notices use the exact nested version's license even under a private parent", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "spirit-notice-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function writePackage(dir, manifest) {
    const pkg = join(root, dir);
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify(manifest));
  }

  const pkgRoot = join(root, "app");
  writePackage("app", { name: "app" });
  writePackage("node_modules/parent", { private: true, version: "1" });
  writePackage("node_modules/shared", { version: "1", license: "MIT" });
  writePackage("node_modules/parent/node_modules/shared", {
    version: "2",
    licenses: [{ type: "ISC" }],
  });
  writeFileSync(join(root, "node_modules/parent/node_modules/shared/LICENSE"), "Nested license");
  writeFileSync(
    join(root, "pnpm-lock.yaml"),
    JSON.stringify({
      importers: { app: { dependencies: { parent: { version: "1" }, shared: { version: "1" } } } },
      snapshots: { "parent@1": { dependencies: { shared: "2" } } },
    }),
  );

  await generateNotice({ pkgRoot, recursive: true });
  const notice = readFileSync(join(pkgRoot, "NOTICE.md"), "utf8");
  assert.match(notice, /\*\*shared\*\* 1 — MIT/);
  assert.match(notice, /\*\*shared\*\* 2 — ISC/);
  assert.match(notice, /Nested license/);
  assert.doesNotMatch(notice, /\*\*parent\*\*/);
});
