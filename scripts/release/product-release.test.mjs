import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { access, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { product } from "@spiritagent/product";
import { spiritDesktopDownloadUrl } from "../../apps/site/src/lib/spirit-download-urls.ts";
import { generateRustLocales } from "../../packages/i18n/scripts/generate-rust-locales.mjs";
import { verifyNpmTarball } from "../publish/verify-npm-tarball.mjs";
import { assertContainedLinks } from "./deploy-package.mjs";
import { readNpmPackages } from "./npm-packages.mjs";
import { loadWorkspacePackages, packNpmPackage } from "./pack-npm-package.mjs";
import { mapPrimaryAsset, objectKeyFor, publicUrlFor } from "./selfhosted-paths.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function createTarballFromDir(sourceDir, tarballPath) {
  const result = spawnSync("tar", ["-czf", tarballPath, "-C", sourceDir, "package"], {
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`tar failed: ${result.stderr}`);
  }
}

test("all twelve release artifacts map to the expected object keys and URLs", () => {
  for (const channel of ["desktop", "cli"]) {
    for (const os of ["darwin", "windows", "linux"]) {
      for (const arch of ["x64", "arm64"]) {
        const extension =
          channel === "cli"
            ? os === "windows"
              ? "zip"
              : "tar.gz"
            : { darwin: "dmg", windows: "exe", linux: "AppImage" }[os];
        const filenameOs = channel === "desktop" && os === "windows" ? "win" : os;
        const filenameArch =
          channel === "desktop" && os === "linux" && arch === "x64" ? "x86_64" : arch;
        const name = `${product.name}-${channel === "cli" ? "CLI" : "Desktop"}-1.2.3-${filenameOs}-${filenameArch}.${extension}`;
        const mapped = mapPrimaryAsset(name);
        assert.ok(mapped, name);
        for (const version of ["1.2.3", "latest"]) {
          const key = objectKeyFor(mapped, version);
          const url = publicUrlFor(key);
          if (channel === "desktop") {
            assert.equal(
              key,
              `desktop/${os}/${arch}/${version}/${product.name}-${os}-${arch}.${extension}`,
            );
            assert.equal(url, spiritDesktopDownloadUrl(os, arch, version));
          } else {
            const expectedCliKey = `cli/${os}/${arch}/${version}/${product.name}-CLI-${os}-${arch}.${extension}`;
            assert.equal(key, expectedCliKey);
            assert.equal(
              url,
              new URL(
                expectedCliKey.split("/").map(encodeURIComponent).join("/"),
                `${product.downloadOrigin}/`,
              ).href,
            );
          }
          assert.equal(new URL(url).origin, product.downloadOrigin);
        }
      }
    }
  }
});

test("publish inventory stages every required published workspace dependency before its consumer", async () => {
  const packages = await readNpmPackages();
  const catalog = await loadWorkspacePackages(repoRoot);
  const indices = new Map(packages.map(({ name }, index) => [name, index]));
  const publishedNames = new Set(indices.keys());
  assert.equal(packages[0].name, "@spiritagent/product");
  assert.ok(indices.has("@spiritagent/server"));
  const publicationGroup = new Set([
    "@spiritagent/extension-toolkit",
    "@spiritagent/create-extension",
  ]);

  // Walk through bundled unpublished workspace packages so any published workspace package
  // promoted from them (such as @spiritagent/extension-toolkit via @spiritagent/extensions)
  // is also verified to be staged before its consumer.
  for (const [index, item] of packages.entries()) {
    const visited = new Set([item.name]);
    const stack = [item.name];
    while (stack.length > 0) {
      const current = stack.pop();
      const pkg = catalog.get(current);
      assert.ok(pkg, `Missing workspace catalog entry for ${current}`);
      for (const section of ["dependencies", "optionalDependencies"]) {
        for (const depName of Object.keys(pkg.manifest[section] ?? {})) {
          if (!catalog.has(depName) || depName === item.name) continue;
          if (publishedNames.has(depName)) {
            if (publicationGroup.has(item.name) && publicationGroup.has(depName)) continue;
            assert.ok(
              indices.get(depName) < index,
              `${depName} (required by ${item.name} via ${current}) must be staged before ${item.name}`,
            );
          } else if (!visited.has(depName)) {
            visited.add(depName);
            stack.push(depName);
          }
        }
      }
    }
  }
});

test("packNpmPackage bundles unpublished workspace dependencies and passes verifyNpmTarball", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "spirit-npm-pack-test-"));
  try {
    const fakeRepo = path.join(fixture, "repo");
    const outDir = path.join(fixture, "out");
    await mkdir(path.join(fakeRepo, "packages", "pub-base", "dist"), { recursive: true });
    await mkdir(path.join(fakeRepo, "packages", "priv-leaf", "dist"), { recursive: true });
    await mkdir(path.join(fakeRepo, "packages", "priv-mid", "dist"), { recursive: true });
    await mkdir(path.join(fakeRepo, "packages", "pub-app", "dist"), { recursive: true });
    await writeFile(path.join(fakeRepo, "LICENSE"), "MIT\n");

    await writeFile(
      path.join(fakeRepo, "packages", "pub-base", "package.json"),
      JSON.stringify({
        name: "@spiritagent/pub-base",
        version: "1.0.0-alpha.0",
        type: "module",
        main: "./dist/index.js",
        files: ["dist"],
      }),
    );
    await writeFile(
      path.join(fakeRepo, "packages", "pub-base", "dist", "index.js"),
      "export const base = true;\n",
    );

    await writeFile(
      path.join(fakeRepo, "packages", "priv-leaf", "package.json"),
      JSON.stringify({
        name: "@spiritagent/priv-leaf",
        version: "1.0.0-alpha.0",
        private: true,
        type: "module",
        main: "./dist/index.js",
        dependencies: {
          "external-leaf-lib": "2.3.4",
          "@spiritagent/pub-base": "workspace:*",
        },
      }),
    );
    await writeFile(
      path.join(fakeRepo, "packages", "priv-leaf", "dist", "index.js"),
      "export const leaf = 1;\n",
    );

    await writeFile(
      path.join(fakeRepo, "packages", "priv-mid", "package.json"),
      JSON.stringify({
        name: "@spiritagent/priv-mid",
        version: "1.0.0-alpha.0",
        private: true,
        type: "module",
        main: "./dist/index.js",
        dependencies: {
          "@spiritagent/priv-leaf": "workspace:*",
        },
      }),
    );
    await writeFile(
      path.join(fakeRepo, "packages", "priv-mid", "dist", "index.js"),
      "export const mid = 2;\n",
    );

    await writeFile(
      path.join(fakeRepo, "packages", "pub-app", "package.json"),
      JSON.stringify({
        name: "@spiritagent/pub-app",
        version: "1.0.0-alpha.0",
        type: "module",
        main: "./dist/index.js",
        bin: { "pub-app": "./dist/index.js" },
        files: ["dist"],
        dependencies: {
          "@spiritagent/priv-mid": "workspace:*",
        },
        devDependencies: {
          "@spiritagent/priv-mid": "workspace:*",
        },
      }),
    );
    await writeFile(
      path.join(fakeRepo, "packages", "pub-app", "dist", "index.js"),
      "#!/usr/bin/env node\nexport const app = 3;\n",
    );

    const publishedNames = new Set(["@spiritagent/pub-base", "@spiritagent/pub-app"]);
    const packed = await packNpmPackage({
      packageDir: "packages/pub-app",
      outDir,
      repoRoot: fakeRepo,
      publishedNames,
    });

    assert.deepEqual(packed.bundledDependencies, [
      "@spiritagent/priv-leaf",
      "@spiritagent/priv-mid",
    ]);

    const verified = await verifyNpmTarball(packed.tarballPath, {
      repoRoot: fakeRepo,
      publishedNames,
    });
    assert.equal(verified.name, "@spiritagent/pub-app");
    assert.deepEqual(verified.bundledDependencies, [
      "@spiritagent/priv-leaf",
      "@spiritagent/priv-mid",
    ]);

    const rawManifest = spawnSync("tar", ["-xOf", packed.tarballPath, "package/package.json"], {
      encoding: "utf8",
    });
    assert.equal(rawManifest.status, 0);
    const manifest = JSON.parse(rawManifest.stdout);
    assert.equal(manifest.dependencies["external-leaf-lib"], "2.3.4");
    assert.equal(manifest.dependencies["@spiritagent/pub-base"], "1.0.0-alpha.0");
    assert.equal(manifest.dependencies["@spiritagent/priv-mid"], "1.0.0-alpha.0");
    assert.equal(manifest.dependencies["@spiritagent/priv-leaf"], "1.0.0-alpha.0");
    assert.equal(manifest.devDependencies, undefined);

    // Also verify packing real built workspace packages when dist/ is present.
    let agentCoreBuilt = true;
    try {
      await access(path.join(repoRoot, "packages/agent-core/dist/index.js"));
    } catch {
      agentCoreBuilt = false;
    }
    if (agentCoreBuilt) {
      const realPacked = await packNpmPackage({
        packageDir: "packages/agent-core",
        outDir,
        repoRoot,
      });
      const realVerified = await verifyNpmTarball(realPacked.tarballPath, { repoRoot });
      assert.deepEqual(realVerified.bundledDependencies, ["@spiritagent/code-mode"]);
    }
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("verifyNpmTarball rejects workspace specs, unbundled private deps, and broken bundles", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "spirit-npm-verify-test-"));
  try {
    const cases = [
      {
        name: "workspace-spec",
        manifest: {
          name: "@spiritagent/agent-core",
          version: "1.0.0-alpha.0",
          main: "./dist/index.js",
          dependencies: { "@spiritagent/product": "workspace:*" },
        },
        expectError: /forbidden specifier "workspace:\*"/,
      },
      {
        name: "unbundled-private-dep",
        manifest: {
          name: "@spiritagent/agent-core",
          version: "1.0.0-alpha.0",
          main: "./dist/index.js",
          dependencies: { "@spiritagent/code-mode": "1.0.0-alpha.0" },
        },
        expectError: /references private workspace package without bundling it/,
      },
      {
        name: "missing-bundled-files",
        manifest: {
          name: "@spiritagent/agent-core",
          version: "1.0.0-alpha.0",
          main: "./dist/index.js",
          dependencies: { "@spiritagent/code-mode": "1.0.0-alpha.0" },
          bundledDependencies: ["@spiritagent/code-mode"],
        },
        expectError: /is missing package\/node_modules\/@spiritagent\/code-mode\/package\.json/,
      },
      {
        name: "missing-promoted-external-dep",
        manifest: {
          name: "@spiritagent/agent-core",
          version: "1.0.0-alpha.0",
          main: "./dist/index.js",
          dependencies: { "@spiritagent/code-mode": "1.0.0-alpha.0" },
          bundledDependencies: ["@spiritagent/code-mode"],
        },
        bundled: {
          "@spiritagent/code-mode": {
            name: "@spiritagent/code-mode",
            version: "1.0.0-alpha.0",
            main: "./dist/index.js",
            dependencies: { "quickjs-wasi": "3.7.0" },
          },
        },
        expectError: /external dependency quickjs-wasi is not promoted/,
      },
    ];

    for (const testCase of cases) {
      const stage = path.join(fixture, testCase.name);
      const pkgDir = path.join(stage, "package");
      await mkdir(path.join(pkgDir, "dist"), { recursive: true });
      await writeFile(path.join(pkgDir, "package.json"), JSON.stringify(testCase.manifest));
      await writeFile(path.join(pkgDir, "dist", "index.js"), "export {};\n");
      for (const [depName, depManifest] of Object.entries(testCase.bundled ?? {})) {
        const depDir = path.join(pkgDir, "node_modules", ...depName.split("/"));
        await mkdir(path.join(depDir, "dist"), { recursive: true });
        await writeFile(path.join(depDir, "package.json"), JSON.stringify(depManifest));
        await writeFile(path.join(depDir, "dist", "index.js"), "export {};\n");
      }
      const tgzPath = path.join(fixture, `${testCase.name}.tgz`);
      createTarballFromDir(stage, tgzPath);
      await assert.rejects(verifyNpmTarball(tgzPath, { repoRoot }), testCase.expectError);
    }
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("release workflow, Cross.toml, and CLI i18n pre-generation stay aligned", async () => {
  const releaseWorkflow = await readFile(path.join(repoRoot, ".github/workflows/release.yml"), "utf8");
  assert.match(releaseWorkflow, /turbo run build --filter=@spiritagent\/workbench/);
  assert.match(releaseWorkflow, /SPIRIT_CLI_I18N_ARTIFACT_DIR:\s*packages\/i18n\/dist\/rust-locales/);
  assert.match(releaseWorkflow, /scripts\/release\/pack-npm-package\.mjs/);
  assert.match(releaseWorkflow, /scripts\/publish\/verify-npm-tarball\.mjs/);

  const crossToml = await readFile(path.join(repoRoot, "Cross.toml"), "utf8");
  assert.match(crossToml, /"SPIRIT_PRODUCT_QUALITY"/);
  assert.match(crossToml, /"SPIRIT_PRODUCT_ARTIFACT_DIR"/);
  assert.match(crossToml, /"SPIRIT_CLI_I18N_ARTIFACT_DIR"/);

  const fixture = await mkdtemp(path.join(tmpdir(), "spirit-cli-i18n-test-"));
  try {
    await writeFile(path.join(fixture, "stale.yml"), "stale: true\n");
    const first = await generateRustLocales({ outDir: fixture, root: repoRoot });
    assert.ok(first.files.includes("en.yml"));
    const stamp = await readFile(path.join(fixture, "inputs.sha256"), "utf8");
    assert.equal(stamp, first.stamp);
    await assert.rejects(access(path.join(fixture, "stale.yml")), { code: "ENOENT" });
    const second = await generateRustLocales({ outDir: fixture, root: repoRoot });
    assert.equal(second.stamp, first.stamp);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("deployment rejects source links but permits internal package links", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "product-release-links-"));
  try {
    const root = path.join(fixture, "bundle");
    const inside = path.join(root, "package");
    const outside = path.join(fixture, "outside");
    await mkdir(inside, { recursive: true });
    await mkdir(outside);
    await symlink(inside, path.join(root, "internal"), "junction");
    await assertContainedLinks(root);
    await symlink(outside, path.join(root, "escape"), "junction");
    await assert.rejects(assertContainedLinks(root), /escapes its package/);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
