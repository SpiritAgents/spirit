import { existsSync } from "node:fs";
import { readFile, readdir, readlink, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crossSpawn from "cross-spawn";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

const PRUNABLE_DIR_NAMES = new Set([
  "__tests__",
  "__mocks__",
  "test",
  "tests",
  "docs",
  "doc",
  "example",
  "examples",
  ".github",
]);

const DOC_FILE_RE =
  /^(?:readme|changelog|history|changes|contributing|security|authors|code_of_conduct|funding)(?:\.(?:md|markdown|mdown|mkd|txt|rst|adoc))?$/iu;

const LICENSE_FILE_RE = /^(?:licen[cs]e|notice|copying)(?:\.[^.]+)?$/iu;

const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/iu;

const BUILD_ONLY_TOP_LEVEL_PACKAGES = ["@types", "typescript", "@typescript"];

function collectPackageEntryTargets(manifest) {
  const targets = [];
  const visit = (value) => {
    if (typeof value === "string") {
      targets.push(value.replace(/^\.\//u, ""));
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value && typeof value === "object") {
      for (const item of Object.values(value)) visit(item);
    }
  };
  visit(manifest.main);
  visit(manifest.module);
  visit(manifest.bin);
  visit(manifest.exports);
  return targets;
}

async function hasSymlinkIntoPnpm(nodeModulesDir) {
  const pnpmDir = path.join(nodeModulesDir, ".pnpm");
  if (!existsSync(pnpmDir)) return false;
  const pnpmBoundary = await realpath(pnpmDir);

  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (directory === nodeModulesDir && entry.name === ".pnpm") continue;
      const item = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        let resolved;
        try {
          resolved = await realpath(item);
        } catch {
          const linkTarget = await readlink(item);
          resolved = path.resolve(await realpath(path.dirname(item)), linkTarget);
        }
        const rel = path.relative(pnpmBoundary, resolved);
        if (rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel))) {
          return true;
        }
      } else if (entry.isDirectory()) {
        if (await walk(item)) return true;
      }
    }
    return false;
  }

  return walk(nodeModulesDir);
}

async function pruneTargetNativePrebuilds(nodeModulesDir, { platform, arch }) {
  const nodePtyPrebuilds = path.join(nodeModulesDir, "node-pty", "prebuilds");
  if (existsSync(nodePtyPrebuilds)) {
    const keep = `${platform}-${arch}`;
    for (const entry of await readdir(nodePtyPrebuilds, { withFileTypes: true })) {
      if (entry.name !== keep) {
        await rm(path.join(nodePtyPrebuilds, entry.name), { recursive: true, force: true });
      }
    }
  }

  const koffiBuildDir = path.join(nodeModulesDir, "koffi", "build", "koffi");
  if (existsSync(koffiBuildDir)) {
    const keepSet = new Set([`${platform}_${arch}`]);
    if (platform === "linux") {
      keepSet.add(`musl_${arch}`);
    }
    for (const entry of await readdir(koffiBuildDir, { withFileTypes: true })) {
      if (!keepSet.has(entry.name)) {
        await rm(path.join(koffiBuildDir, entry.name), { recursive: true, force: true });
      }
    }
  }
}

async function pruneWorkspaceSources(nodeModulesDir) {
  const scopeDir = path.join(nodeModulesDir, "@spiritagent");
  if (!existsSync(scopeDir)) return;
  for (const entry of await readdir(scopeDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pkgDir = path.join(scopeDir, entry.name);
    const manifestPath = path.join(pkgDir, "package.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const targets = collectPackageEntryTargets(manifest);
    const referencesSrc = targets.some((t) => t === "src" || t.startsWith("src/"));
    if (!referencesSrc && existsSync(path.join(pkgDir, "dist")) && existsSync(path.join(pkgDir, "src"))) {
      await rm(path.join(pkgDir, "src"), { recursive: true, force: true });
    }
    for (const entryName of await readdir(pkgDir)) {
      if (
        entryName.startsWith("tsconfig") ||
        entryName.startsWith("vitest.config") ||
        entryName.endsWith(".tsbuildinfo")
      ) {
        await rm(path.join(pkgDir, entryName), { recursive: true, force: true });
      }
    }
  }
}

async function prunePackageTree(
  dir,
  { platform, protectedRoots, referencedPrefixes, isPackageRoot, walkNodeModules },
) {
  if (protectedRoots.has(dir)) return;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (protectedRoots.has(fullPath)) continue;
    if (entry.isSymbolicLink()) continue;

    if (entry.isDirectory()) {
      if (entry.name === "node_modules") {
        await walkNodeModules(fullPath, true);
        continue;
      }
      const lower = entry.name.toLowerCase();
      if (isPackageRoot && PRUNABLE_DIR_NAMES.has(lower) && !referencedPrefixes.has(lower)) {
        await rm(fullPath, { recursive: true, force: true });
        continue;
      }
      await prunePackageTree(fullPath, {
        platform,
        protectedRoots,
        referencedPrefixes,
        isPackageRoot: false,
        walkNodeModules,
      });
      continue;
    }

    if (!entry.isFile()) continue;
    const name = entry.name;
    if (LICENSE_FILE_RE.test(name)) continue;

    const lower = name.toLowerCase();
    const shouldRemove =
      lower.endsWith(".map") ||
      lower.endsWith(".d.ts") ||
      lower.endsWith(".d.mts") ||
      lower.endsWith(".d.cts") ||
      lower.endsWith(".tsbuildinfo") ||
      (platform !== "win32" && lower.endsWith(".pdb")) ||
      lower.endsWith(".gif") ||
      lower.endsWith(".mp4") ||
      lower.endsWith(".webm") ||
      name === ".DS_Store" ||
      name === "Thumbs.db" ||
      (isPackageRoot && DOC_FILE_RE.test(name)) ||
      TEST_FILE_RE.test(name);

    if (shouldRemove) {
      await rm(fullPath, { force: true });
    }
  }
}

export async function pruneDeployedNodeModules(destination, { platform, arch, manifest }) {
  const nodeModulesDir = path.join(destination, "node_modules");
  if (!existsSync(nodeModulesDir)) return;

  // Under nodeLinker: hoisted, pnpm deploy writes real hoisted directories and
  // leaves an unreferenced .pnpm virtual store copy behind. Drop it only when
  // verified that no symlink outside .pnpm resolves into it.
  if (existsSync(path.join(nodeModulesDir, ".pnpm")) && !(await hasSymlinkIntoPnpm(nodeModulesDir))) {
    await rm(path.join(nodeModulesDir, ".pnpm"), { recursive: true, force: true });
  }

  // Strip compile-time TypeScript/type packages pulled in via optional peer graphs
  // (e.g. i18next -> typescript, @inquirer/* -> @types/node) unless directly required.
  const directDeps = new Set([
    ...Object.keys(manifest?.dependencies ?? {}),
    ...Object.keys(manifest?.optionalDependencies ?? {}),
  ]);
  for (const pkgName of BUILD_ONLY_TOP_LEVEL_PACKAGES) {
    if (directDeps.has(pkgName)) continue;
    const target = path.join(nodeModulesDir, pkgName);
    if (existsSync(target)) {
      await rm(target, { recursive: true, force: true });
    }
  }

  // Remove .bin shims whose targets were pruned (e.g. tsc/tsserver after stripping typescript).
  const binDir = path.join(nodeModulesDir, ".bin");
  if (existsSync(binDir)) {
    for (const entry of await readdir(binDir, { withFileTypes: true })) {
      const binPath = path.join(binDir, entry.name);
      if (entry.isSymbolicLink() && !existsSync(binPath)) {
        await rm(binPath, { force: true });
      }
    }
  }

  await pruneTargetNativePrebuilds(nodeModulesDir, { platform, arch });
  await pruneWorkspaceSources(nodeModulesDir);

  const protectedRoots = new Set([
    path.join(nodeModulesDir, "@spiritagent", "web", "dist"),
    path.join(nodeModulesDir, "@spiritagent", "extensions", "dist", "resources"),
  ]);

  async function walkTopPackages(containerDir, isNodeModulesRoot = true) {
    for (const entry of await readdir(containerDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      const fullPath = path.join(containerDir, entry.name);
      if (isNodeModulesRoot && entry.name.startsWith("@")) {
        await walkTopPackages(fullPath, false);
        continue;
      }
      if (isNodeModulesRoot && (entry.name === ".bin" || entry.name === ".pnpm")) continue;

      const referencedPrefixes = new Set();
      const pkgManifestPath = path.join(fullPath, "package.json");
      if (existsSync(pkgManifestPath)) {
        try {
          const pkgManifest = JSON.parse(await readFile(pkgManifestPath, "utf8"));
          for (const target of collectPackageEntryTargets(pkgManifest)) {
            const firstSeg = target.split("/")[0]?.toLowerCase();
            if (firstSeg) referencedPrefixes.add(firstSeg);
          }
        } catch {
          // Ignore malformed manifests; proceed with default pruning.
        }
      }

      await prunePackageTree(fullPath, {
        platform,
        protectedRoots,
        referencedPrefixes,
        isPackageRoot: true,
        walkNodeModules: walkTopPackages,
      });
    }
  }

  await walkTopPackages(nodeModulesDir, true);
}

export async function assertContainedLinks(root) {
  const boundary = await realpath(root);
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const item = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        const target = await realpath(item);
        const relative = path.relative(boundary, target);
        if (
          relative === ".." ||
          relative.startsWith(`..${path.sep}`) ||
          path.isAbsolute(relative)
        ) {
          throw new Error(`Deployed link escapes its package: ${item} -> ${target}`);
        }
      } else if (entry.isDirectory()) {
        await walk(item);
      }
    }
  }
  await walk(boundary);
}

export async function deployProductionPackage({
  packageName,
  destination,
  arch = process.arch,
  platform = process.platform,
  offline = process.env.npm_config_offline === "true",
  ignoreScripts = false,
}) {
  const args = [
    "--filter",
    packageName,
    "deploy",
    "--prod",
    `--cpu=${arch}`,
    `--os=${platform}`,
    ...(offline ? ["--offline"] : []),
    // The workspace lockfile has already passed the repository policy check;
    // trusting its deployed projection avoids metadata lookups that offline mode forbids.
    ...(offline ? ["--trust-lockfile"] : []),
    ...(ignoreScripts ? ["--ignore-scripts"] : []),
    destination,
  ];
  const result = crossSpawn.sync("pnpm", args, { cwd: repoRoot, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Production deployment of ${packageName} failed with status ${result.status}`);
  }
  // pnpm deploy records source file URLs for its install step. Shipping uses the
  // installed graph, not that checkout-specific installation metadata.
  const manifestPath = path.join(destination, "package.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  for (const field of ["dependencies", "optionalDependencies"]) {
    for (const [name, range] of Object.entries(manifest[field] ?? {})) {
      if (typeof range !== "string" || !range.startsWith(`${name}@file:`)) continue;
      const installed = JSON.parse(
        await readFile(path.join(destination, "node_modules", name, "package.json"), "utf8"),
      );
      if (typeof installed.version !== "string") throw new Error(`Deployed ${name} has no version`);
      manifest[field][name] = installed.version;
    }
  }
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  for (const metadata of [
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "node_modules/.modules.yaml",
    "node_modules/.pnpm/lock.yaml",
  ]) {
    await rm(path.join(destination, metadata), { force: true });
  }
  await pruneDeployedNodeModules(destination, { platform, arch, manifest });
  await assertContainedLinks(destination);
}
