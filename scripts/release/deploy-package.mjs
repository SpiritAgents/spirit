import { existsSync } from "node:fs";
import { readFile, readdir, readlink, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crossSpawn from "cross-spawn";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const FS_CONCURRENCY = 32;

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

/**
 * Leaf-syscall concurrency limiter to prevent EMFILE while parallelizing recursive walks.
 * Callers must only wrap leaf fs operations (never recursive parent functions) so slots
 * cannot deadlock waiting on children.
 */
function createFsLimiter(concurrency = FS_CONCURRENCY) {
  let active = 0;
  /** @type {Array<() => void>} */
  const queue = [];
  return async function limit(fn) {
    if (active >= concurrency) {
      await new Promise((resolve) => queue.push(resolve));
    } else {
      active += 1;
    }
    try {
      return await fn();
    } finally {
      const next = queue.shift();
      if (next) {
        next();
      } else {
        active -= 1;
      }
    }
  };
}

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

async function hasSymlinkIntoPnpm(nodeModulesDir, limit) {
  const pnpmDir = path.join(nodeModulesDir, ".pnpm");
  if (!existsSync(pnpmDir)) return false;
  const pnpmBoundary = await limit(() => realpath(pnpmDir));
  let found = false;

  async function walk(directory) {
    if (found) return;
    let entries;
    try {
      entries = await limit(() => readdir(directory, { withFileTypes: true }));
    } catch {
      return;
    }
    await Promise.all(
      entries.map(async (entry) => {
        if (found) return;
        if (directory === nodeModulesDir && entry.name === ".pnpm") return;
        const item = path.join(directory, entry.name);
        if (entry.isSymbolicLink()) {
          let resolved;
          try {
            resolved = await limit(() => realpath(item));
          } catch {
            const linkTarget = await limit(() => readlink(item));
            const parentReal = await limit(() => realpath(path.dirname(item)));
            resolved = path.resolve(parentReal, linkTarget);
          }
          const rel = path.relative(pnpmBoundary, resolved);
          if (
            rel === "" ||
            (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel))
          ) {
            found = true;
          }
        } else if (entry.isDirectory()) {
          await walk(item);
        }
      }),
    );
  }

  await walk(nodeModulesDir);
  return found;
}

async function pruneTargetNativePrebuilds(nodeModulesDir, { platform, arch }, limit) {
  const tasks = [];
  const nodePtyPrebuilds = path.join(nodeModulesDir, "node-pty", "prebuilds");
  if (existsSync(nodePtyPrebuilds)) {
    const keep = `${platform}-${arch}`;
    const entries = await limit(() => readdir(nodePtyPrebuilds, { withFileTypes: true }));
    for (const entry of entries) {
      if (entry.name !== keep) {
        tasks.push(limit(() => rm(path.join(nodePtyPrebuilds, entry.name), { recursive: true, force: true })));
      }
    }
  }

  const koffiBuildDir = path.join(nodeModulesDir, "koffi", "build", "koffi");
  if (existsSync(koffiBuildDir)) {
    const keepSet = new Set([`${platform}_${arch}`]);
    if (platform === "linux") {
      keepSet.add(`musl_${arch}`);
    }
    const entries = await limit(() => readdir(koffiBuildDir, { withFileTypes: true }));
    for (const entry of entries) {
      if (!keepSet.has(entry.name)) {
        tasks.push(limit(() => rm(path.join(koffiBuildDir, entry.name), { recursive: true, force: true })));
      }
    }
  }

  await Promise.all(tasks);
}

async function pruneWorkspaceSources(nodeModulesDir, limit) {
  const scopeDir = path.join(nodeModulesDir, "@spiritagent");
  if (!existsSync(scopeDir)) return;
  const entries = await limit(() => readdir(scopeDir, { withFileTypes: true }));
  await Promise.all(
    entries.map(async (entry) => {
      if (!entry.isDirectory()) return;
      const pkgDir = path.join(scopeDir, entry.name);
      const manifestPath = path.join(pkgDir, "package.json");
      if (!existsSync(manifestPath)) return;
      const [manifestRaw, pkgEntries] = await Promise.all([
        limit(() => readFile(manifestPath, "utf8")),
        limit(() => readdir(pkgDir)),
      ]);
      const manifest = JSON.parse(manifestRaw);
      const targets = collectPackageEntryTargets(manifest);
      const referencesSrc = targets.some((t) => t === "src" || t.startsWith("src/"));
      const removals = [];
      if (
        !referencesSrc &&
        existsSync(path.join(pkgDir, "dist")) &&
        existsSync(path.join(pkgDir, "src"))
      ) {
        removals.push(limit(() => rm(path.join(pkgDir, "src"), { recursive: true, force: true })));
      }
      for (const entryName of pkgEntries) {
        if (
          entryName.startsWith("tsconfig") ||
          entryName.startsWith("vitest.config") ||
          entryName.endsWith(".tsbuildinfo")
        ) {
          removals.push(
            limit(() => rm(path.join(pkgDir, entryName), { recursive: true, force: true })),
          );
        }
      }
      await Promise.all(removals);
    }),
  );
}

async function prunePackageTree(
  dir,
  { platform, protectedRoots, referencedPrefixes, isPackageRoot, walkNodeModules, limit },
) {
  if (protectedRoots.has(dir)) return;
  let entries;
  try {
    entries = await limit(() => readdir(dir, { withFileTypes: true }));
  } catch {
    return;
  }

  await Promise.all(
    entries.map(async (entry) => {
      const fullPath = path.join(dir, entry.name);
      if (protectedRoots.has(fullPath)) return;
      if (entry.isSymbolicLink()) return;

      if (entry.isDirectory()) {
        if (entry.name === "node_modules") {
          await walkNodeModules(fullPath, true);
          return;
        }
        const lower = entry.name.toLowerCase();
        if (isPackageRoot && PRUNABLE_DIR_NAMES.has(lower) && !referencedPrefixes.has(lower)) {
          await limit(() => rm(fullPath, { recursive: true, force: true }));
          return;
        }
        await prunePackageTree(fullPath, {
          platform,
          protectedRoots,
          referencedPrefixes,
          isPackageRoot: false,
          walkNodeModules,
          limit,
        });
        return;
      }

      if (!entry.isFile()) return;
      const name = entry.name;
      if (LICENSE_FILE_RE.test(name)) return;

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
        await limit(() => rm(fullPath, { force: true }));
      }
    }),
  );
}

export async function pruneDeployedNodeModules(destination, { platform, arch, manifest }) {
  const nodeModulesDir = path.join(destination, "node_modules");
  if (!existsSync(nodeModulesDir)) return;
  const limit = createFsLimiter();

  // Under nodeLinker: hoisted, pnpm deploy writes real hoisted directories and
  // leaves an unreferenced .pnpm virtual store copy behind. Drop it only when
  // verified that no symlink outside .pnpm resolves into it.
  if (
    existsSync(path.join(nodeModulesDir, ".pnpm")) &&
    !(await hasSymlinkIntoPnpm(nodeModulesDir, limit))
  ) {
    await limit(() => rm(path.join(nodeModulesDir, ".pnpm"), { recursive: true, force: true }));
  }

  // Strip compile-time TypeScript/type packages pulled in via optional peer graphs
  // (e.g. i18next -> typescript, @inquirer/* -> @types/node) unless directly required.
  const directDeps = new Set([
    ...Object.keys(manifest?.dependencies ?? {}),
    ...Object.keys(manifest?.optionalDependencies ?? {}),
  ]);
  await Promise.all([
    ...BUILD_ONLY_TOP_LEVEL_PACKAGES.filter((pkgName) => !directDeps.has(pkgName)).map(
      async (pkgName) => {
        const target = path.join(nodeModulesDir, pkgName);
        if (existsSync(target)) {
          await limit(() => rm(target, { recursive: true, force: true }));
        }
      },
    ),
    pruneTargetNativePrebuilds(nodeModulesDir, { platform, arch }, limit),
    pruneWorkspaceSources(nodeModulesDir, limit),
  ]);

  // Remove .bin shims whose targets were pruned (e.g. tsc/tsserver after stripping typescript).
  const binDir = path.join(nodeModulesDir, ".bin");
  if (existsSync(binDir)) {
    const binEntries = await limit(() => readdir(binDir, { withFileTypes: true }));
    await Promise.all(
      binEntries.map(async (entry) => {
        const binPath = path.join(binDir, entry.name);
        if (entry.isSymbolicLink() && !existsSync(binPath)) {
          await limit(() => rm(binPath, { force: true }));
        }
      }),
    );
  }

  const protectedRoots = new Set([
    path.join(nodeModulesDir, "@spiritagent", "web", "dist"),
    path.join(nodeModulesDir, "@spiritagent", "extensions", "dist", "resources"),
  ]);

  async function walkTopPackages(containerDir, isNodeModulesRoot = true) {
    let entries;
    try {
      entries = await limit(() => readdir(containerDir, { withFileTypes: true }));
    } catch {
      return;
    }
    await Promise.all(
      entries.map(async (entry) => {
        if (entry.isSymbolicLink() || !entry.isDirectory()) return;
        const fullPath = path.join(containerDir, entry.name);
        if (isNodeModulesRoot && entry.name.startsWith("@")) {
          await walkTopPackages(fullPath, false);
          return;
        }
        if (isNodeModulesRoot && (entry.name === ".bin" || entry.name === ".pnpm")) return;

        const referencedPrefixes = new Set();
        const pkgManifestPath = path.join(fullPath, "package.json");
        if (existsSync(pkgManifestPath)) {
          try {
            const pkgManifest = JSON.parse(await limit(() => readFile(pkgManifestPath, "utf8")));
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
          limit,
        });
      }),
    );
  }

  await walkTopPackages(nodeModulesDir, true);
}

export async function assertContainedLinks(root) {
  const limit = createFsLimiter();
  const boundary = await limit(() => realpath(root));
  async function walk(directory) {
    const entries = await limit(() => readdir(directory, { withFileTypes: true }));
    await Promise.all(
      entries.map(async (entry) => {
        const item = path.join(directory, entry.name);
        if (entry.isSymbolicLink()) {
          const target = await limit(() => realpath(item));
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
      }),
    );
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
  const fileRefs = [];
  for (const field of ["dependencies", "optionalDependencies"]) {
    for (const [name, range] of Object.entries(manifest[field] ?? {})) {
      if (typeof range === "string" && range.startsWith(`${name}@file:`)) {
        fileRefs.push({ field, name });
      }
    }
  }
  await Promise.all(
    fileRefs.map(async ({ field, name }) => {
      const installed = JSON.parse(
        await readFile(path.join(destination, "node_modules", name, "package.json"), "utf8"),
      );
      if (typeof installed.version !== "string") throw new Error(`Deployed ${name} has no version`);
      manifest[field][name] = installed.version;
    }),
  );
  await Promise.all([
    writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`),
    ...[
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "node_modules/.modules.yaml",
      "node_modules/.pnpm/lock.yaml",
    ].map((metadata) => rm(path.join(destination, metadata), { force: true })),
  ]);
  await pruneDeployedNodeModules(destination, { platform, arch, manifest });
  await assertContainedLinks(destination);
}
