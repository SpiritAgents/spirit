import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { assertContainedLinks, pruneDeployedNodeModules } from "./deploy-package.mjs";

async function writeFixture(root, relPath, content = "x") {
  const full = path.join(root, relPath);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, content);
}

test("pruneDeployedNodeModules strips maps, dts, non-target prebuilds, unreferenced .pnpm, and workspace src while preserving runtime and license files", async () => {
  const dest = await mkdtemp(path.join(os.tmpdir(), "spirit-deploy-prune-"));
  try {
    await writeFixture(dest, "node_modules/.pnpm/pkg@1/index.js");
    await writeFixture(dest, "node_modules/typescript/lib/tsc.js");
    await writeFixture(dest, "node_modules/@types/node/index.d.ts");
    await writeFixture(dest, "node_modules/pkg-a/package.json", JSON.stringify({ main: "index.js" }));
    await writeFixture(dest, "node_modules/pkg-a/index.js");
    await writeFixture(dest, "node_modules/pkg-a/index.js.map");
    await writeFixture(dest, "node_modules/pkg-a/index.d.ts");
    await writeFixture(dest, "node_modules/pkg-a/index.d.mts");
    await writeFixture(dest, "node_modules/pkg-a/debug.pdb");
    await writeFixture(dest, "node_modules/pkg-a/README.md");
    await writeFixture(dest, "node_modules/pkg-a/LICENSE");
    await writeFixture(dest, "node_modules/pkg-a/NOTICE.md");
    await writeFixture(dest, "node_modules/pkg-a/docs/guide.md");
    await writeFixture(dest, "node_modules/pkg-a/foo.test.js");
    await writeFixture(dest, "node_modules/node-pty/prebuilds/darwin-arm64/pty.node");
    await writeFixture(dest, "node_modules/node-pty/prebuilds/win32-x64/pty.pdb");
    await writeFixture(dest, "node_modules/koffi/build/koffi/darwin_arm64/koffi.node");
    await writeFixture(dest, "node_modules/koffi/build/koffi/win32_x64/koffi.node");
    await writeFixture(
      dest,
      "node_modules/@spiritagent/foo/package.json",
      JSON.stringify({ main: "./dist/index.js" }),
    );
    await writeFixture(dest, "node_modules/@spiritagent/foo/dist/index.js");
    await writeFixture(dest, "node_modules/@spiritagent/foo/src/index.ts");
    await writeFixture(
      dest,
      "node_modules/@spiritagent/ui/package.json",
      JSON.stringify({ exports: { "./theme.css": "./src/theme.css" } }),
    );
    await writeFixture(dest, "node_modules/@spiritagent/ui/dist/index.js");
    await writeFixture(dest, "node_modules/@spiritagent/ui/src/theme.css");
    await writeFixture(dest, "node_modules/@spiritagent/web/dist/assets/demo.gif");
    await writeFixture(dest, "node_modules/@spiritagent/extensions/dist/resources/built-in/README.md");

    await pruneDeployedNodeModules(dest, {
      platform: "darwin",
      arch: "arm64",
      manifest: { dependencies: { "pkg-a": "1.0.0" } },
    });

    assert.equal(existsSync(path.join(dest, "node_modules/.pnpm")), false);
    assert.equal(existsSync(path.join(dest, "node_modules/typescript")), false);
    assert.equal(existsSync(path.join(dest, "node_modules/@types")), false);
    assert.equal(existsSync(path.join(dest, "node_modules/pkg-a/index.js")), true);
    assert.equal(existsSync(path.join(dest, "node_modules/pkg-a/index.js.map")), false);
    assert.equal(existsSync(path.join(dest, "node_modules/pkg-a/index.d.ts")), false);
    assert.equal(existsSync(path.join(dest, "node_modules/pkg-a/index.d.mts")), false);
    assert.equal(existsSync(path.join(dest, "node_modules/pkg-a/debug.pdb")), false);
    assert.equal(existsSync(path.join(dest, "node_modules/pkg-a/README.md")), false);
    assert.equal(existsSync(path.join(dest, "node_modules/pkg-a/LICENSE")), true);
    assert.equal(existsSync(path.join(dest, "node_modules/pkg-a/NOTICE.md")), true);
    assert.equal(existsSync(path.join(dest, "node_modules/pkg-a/docs")), false);
    assert.equal(existsSync(path.join(dest, "node_modules/pkg-a/foo.test.js")), false);
    assert.equal(existsSync(path.join(dest, "node_modules/node-pty/prebuilds/darwin-arm64/pty.node")), true);
    assert.equal(existsSync(path.join(dest, "node_modules/node-pty/prebuilds/win32-x64")), false);
    assert.equal(existsSync(path.join(dest, "node_modules/koffi/build/koffi/darwin_arm64/koffi.node")), true);
    assert.equal(existsSync(path.join(dest, "node_modules/koffi/build/koffi/win32_x64")), false);
    assert.equal(existsSync(path.join(dest, "node_modules/@spiritagent/foo/src")), false);
    assert.equal(existsSync(path.join(dest, "node_modules/@spiritagent/foo/dist/index.js")), true);
    assert.equal(existsSync(path.join(dest, "node_modules/@spiritagent/ui/src/theme.css")), true);
    assert.equal(existsSync(path.join(dest, "node_modules/@spiritagent/web/dist/assets/demo.gif")), true);
    assert.equal(
      existsSync(path.join(dest, "node_modules/@spiritagent/extensions/dist/resources/built-in/README.md")),
      true,
    );
  } finally {
    await rm(dest, { recursive: true, force: true });
  }
});

test("pruneDeployedNodeModules keeps .pnpm when symlinked and preserves .pdb on win32", async () => {
  const dest = await mkdtemp(path.join(os.tmpdir(), "spirit-deploy-keep-"));
  try {
    await writeFixture(dest, "node_modules/.pnpm/pkg-b@1/node_modules/pkg-b/index.js");
    await symlink(
      path.join(".pnpm", "pkg-b@1", "node_modules", "pkg-b"),
      path.join(dest, "node_modules", "pkg-b"),
    );
    await writeFixture(dest, "node_modules/node-pty/prebuilds/win32-x64/pty.pdb");

    await pruneDeployedNodeModules(dest, {
      platform: "win32",
      arch: "x64",
      manifest: { dependencies: {} },
    });

    assert.equal(existsSync(path.join(dest, "node_modules/.pnpm")), true);
    assert.equal(existsSync(path.join(dest, "node_modules/node-pty/prebuilds/win32-x64/pty.pdb")), true);
  } finally {
    await rm(dest, { recursive: true, force: true });
  }
});

test("pruneDeployedNodeModules preserves nested runtime dirs/modules and prunes nested node_modules by own manifest", async () => {
  const dest = await mkdtemp(path.join(os.tmpdir(), "spirit-deploy-nested-"));
  try {
    await writeFixture(dest, "node_modules/yaml/package.json", JSON.stringify({ main: "./dist/index.js" }));
    await writeFixture(dest, "node_modules/yaml/dist/index.js");
    await writeFixture(dest, "node_modules/yaml/dist/doc/Document.js");
    await writeFixture(dest, "node_modules/yaml/dist/history.js");
    await writeFixture(dest, "node_modules/yaml/history.js");
    await writeFixture(dest, "node_modules/yaml/HISTORY.md");
    await writeFixture(
      dest,
      "node_modules/yaml/node_modules/@nested/helper/package.json",
      JSON.stringify({ main: "./docs/entry.js" }),
    );
    await writeFixture(dest, "node_modules/yaml/node_modules/@nested/helper/docs/entry.js");
    await writeFixture(dest, "node_modules/yaml/node_modules/@nested/helper/README.md");

    await pruneDeployedNodeModules(dest, {
      platform: "darwin",
      arch: "arm64",
      manifest: { dependencies: { yaml: "2.0.0" } },
    });

    assert.equal(existsSync(path.join(dest, "node_modules/yaml/dist/doc/Document.js")), true);
    assert.equal(existsSync(path.join(dest, "node_modules/yaml/dist/history.js")), true);
    assert.equal(existsSync(path.join(dest, "node_modules/yaml/history.js")), true);
    assert.equal(existsSync(path.join(dest, "node_modules/yaml/HISTORY.md")), false);
    assert.equal(existsSync(path.join(dest, "node_modules/yaml/node_modules/@nested/helper/docs/entry.js")), true);
    assert.equal(existsSync(path.join(dest, "node_modules/yaml/node_modules/@nested/helper/README.md")), false);
  } finally {
    await rm(dest, { recursive: true, force: true });
  }
});

test("assertContainedLinks validates internal symlinks and rejects escaping links concurrently", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "spirit-deploy-links-"));
  try {
    const pkgRoot = path.join(root, "pkg");
    const outside = path.join(root, "outside");
    await writeFixture(pkgRoot, "node_modules/a/index.js", "a");
    await writeFixture(pkgRoot, "node_modules/b/index.js", "b");
    await writeFixture(outside, "secret.txt", "secret");
    await symlink(path.join("..", "a", "index.js"), path.join(pkgRoot, "node_modules", "b", "link-a.js"));

    await assertContainedLinks(pkgRoot);

    await symlink(
      path.join(outside, "secret.txt"),
      path.join(pkgRoot, "node_modules", "b", "escape.txt"),
    );
    await assert.rejects(() => assertContainedLinks(pkgRoot), /Deployed link escapes its package/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
