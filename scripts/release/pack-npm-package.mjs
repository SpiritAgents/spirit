#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readNpmPackages } from "./npm-packages.mjs";

const defaultRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const ALWAYS_INCLUDED_BASENAMES = /^(readme|license|licence|notice|changelog)(\..+)?$/iu;
const SKIPPED_BASENAMES = new Set(["node_modules", ".turbo", ".git"]);
const SKIPPED_PATTERNS = [/\.tsbuildinfo(\..+)?$/u, /\.test\.[cm]?[jt]sx?$/u, /\.spec\.[cm]?[jt]sx?$/u];

export function resolveWorkspaceSpec(spec, targetVersion) {
  if (typeof spec !== "string" || !spec.startsWith("workspace:")) {
    return spec;
  }
  const rest = spec.slice("workspace:".length);
  if (rest === "*") return targetVersion;
  if (rest === "^") return `^${targetVersion}`;
  if (rest === "~") return `~${targetVersion}`;
  return rest;
}

export async function loadWorkspacePackages(repoRoot = defaultRepoRoot) {
  const packagesDir = path.join(repoRoot, "packages");
  const entries = await readdir(packagesDir, { withFileTypes: true });
  const catalog = new Map();
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const absDir = path.join(packagesDir, entry.name);
    const manifestPath = path.join(absDir, "package.json");
    try {
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      if (typeof manifest.name !== "string" || typeof manifest.version !== "string") continue;
      catalog.set(manifest.name, {
        name: manifest.name,
        version: manifest.version,
        private: Boolean(manifest.private),
        directory: `packages/${entry.name}`,
        absDir,
        manifest,
      });
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
  }
  return catalog;
}

async function exists(filePath) {
  try {
    await stat(filePath);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

function shouldSkipPath(filePath) {
  const base = path.basename(filePath);
  if (SKIPPED_BASENAMES.has(base)) return true;
  return SKIPPED_PATTERNS.some((pattern) => pattern.test(base));
}

function globSegmentToRegex(segment) {
  const escaped = segment.replace(/[.+^${}()|[\]\\]/gu, "\\$&").replaceAll("*", "[^/]*");
  return new RegExp(`^${escaped}$`, "u");
}

async function copyFilePattern(srcRoot, destRoot, pattern) {
  const normalized = pattern.replace(/^\.\//u, "").replace(/\/$/u, "");
  if (!normalized || normalized.startsWith("!")) return;

  if (!normalized.includes("*")) {
    const srcPath = path.join(srcRoot, normalized);
    if (!(await exists(srcPath))) return;
    const destPath = path.join(destRoot, normalized);
    await mkdir(path.dirname(destPath), { recursive: true });
    await cp(srcPath, destPath, {
      recursive: true,
      dereference: true,
      filter: (item) => !shouldSkipPath(item),
    });
    return;
  }

  // Handle single-directory wildcard patterns such as "src/rendering/*.css".
  const dirPart = path.dirname(normalized);
  const basePart = path.basename(normalized);
  if (dirPart.includes("*")) {
    throw new Error(`Unsupported nested wildcard in package files pattern: ${pattern}`);
  }
  const searchDir = dirPart === "." ? srcRoot : path.join(srcRoot, dirPart);
  if (!(await exists(searchDir))) return;
  const matcher = globSegmentToRegex(basePart);
  for (const entry of await readdir(searchDir, { withFileTypes: true })) {
    if (!matcher.test(entry.name)) continue;
    const rel = dirPart === "." ? entry.name : path.join(dirPart, entry.name);
    const srcPath = path.join(srcRoot, rel);
    const destPath = path.join(destRoot, rel);
    await mkdir(path.dirname(destPath), { recursive: true });
    await cp(srcPath, destPath, {
      recursive: true,
      dereference: true,
      filter: (item) => !shouldSkipPath(item),
    });
  }
}

function collectManifestTargetRoots(manifest) {
  const roots = new Set();
  const addTarget = (value) => {
    if (typeof value !== "string") return;
    const cleaned = value.replace(/^\.\//u, "");
    if (!cleaned || cleaned === "package.json") return;
    const first = cleaned.split("/")[0];
    if (first && first !== "*" && !first.includes("*")) {
      roots.add(first);
    }
  };
  addTarget(manifest.main);
  addTarget(manifest.types);
  if (typeof manifest.bin === "string") {
    addTarget(manifest.bin);
  } else if (manifest.bin && typeof manifest.bin === "object") {
    for (const target of Object.values(manifest.bin)) addTarget(target);
  }
  const walkExports = (node) => {
    if (typeof node === "string") {
      addTarget(node);
    } else if (node && typeof node === "object") {
      for (const value of Object.values(node)) walkExports(value);
    }
  };
  walkExports(manifest.exports);
  return roots;
}

async function copyPackageFiles(srcDir, destDir, manifest) {
  await mkdir(destDir, { recursive: true });

  if (Array.isArray(manifest.files) && manifest.files.length > 0) {
    for (const pattern of manifest.files) {
      await copyFilePattern(srcDir, destDir, pattern);
    }
  } else if (await exists(path.join(srcDir, "dist"))) {
    await copyFilePattern(srcDir, destDir, "dist");
  } else {
    const roots = collectManifestTargetRoots(manifest);
    if (await exists(path.join(srcDir, "assets"))) {
      roots.add("assets");
    }
    for (const root of roots) {
      await copyFilePattern(srcDir, destDir, root);
    }
  }

  for (const entry of await readdir(srcDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (!ALWAYS_INCLUDED_BASENAMES.test(entry.name)) continue;
    await cp(path.join(srcDir, entry.name), path.join(destDir, entry.name));
  }
}

function collectUnpublishedClosure(rootName, catalog, publishedNames) {
  const bundled = new Set();
  const stack = [];
  const root = catalog.get(rootName);
  if (!root) {
    throw new Error(`Package not found in workspace catalog: ${rootName}`);
  }

  for (const section of ["dependencies", "optionalDependencies"]) {
    for (const depName of Object.keys(root.manifest[section] ?? {})) {
      if (catalog.has(depName) && !publishedNames.has(depName)) {
        stack.push(depName);
      }
    }
  }

  while (stack.length > 0) {
    const current = stack.pop();
    if (bundled.has(current)) continue;
    bundled.add(current);
    const pkg = catalog.get(current);
    if (!pkg) continue;
    for (const section of ["dependencies", "optionalDependencies"]) {
      for (const depName of Object.keys(pkg.manifest[section] ?? {})) {
        if (catalog.has(depName) && !publishedNames.has(depName) && !bundled.has(depName)) {
          stack.push(depName);
        }
      }
    }
  }

  return [...bundled].sort();
}

function addPromotedDependency(targetMap, fallbackMap, name, spec, sourceName) {
  const existing = targetMap.get(name);
  if (existing !== undefined) {
    if (existing.spec !== spec) {
      throw new Error(
        `Conflicting dependency version for ${name}: ${existing.spec} (${existing.source}) vs ${spec} (${sourceName})`,
      );
    }
    return;
  }
  const existingFallback = fallbackMap?.get(name);
  if (existingFallback !== undefined && existingFallback.spec !== spec) {
    throw new Error(
      `Conflicting dependency version for ${name}: ${existingFallback.spec} (${existingFallback.source}) vs ${spec} (${sourceName})`,
    );
  }
  targetMap.set(name, { spec, source: sourceName });
}

function mapToSortedObject(map) {
  if (map.size === 0) return undefined;
  return Object.fromEntries(
    [...map.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, entry]) => [name, entry.spec]),
  );
}

function buildBundledManifest(pkg, catalog) {
  const { manifest } = pkg;
  const output = {
    name: manifest.name,
    version: manifest.version,
  };
  for (const field of [
    "description",
    "license",
    "type",
    "sideEffects",
    "main",
    "types",
    "exports",
    "bin",
    "engines",
  ]) {
    if (manifest[field] !== undefined) {
      output[field] = manifest[field];
    }
  }
  for (const section of ["dependencies", "optionalDependencies"]) {
    const deps = manifest[section];
    if (!deps || typeof deps !== "object") continue;
    const resolved = {};
    for (const [depName, spec] of Object.entries(deps)) {
      const target = catalog.get(depName);
      resolved[depName] = target ? resolveWorkspaceSpec(spec, target.version) : spec;
    }
    if (Object.keys(resolved).length > 0) {
      output[section] = resolved;
    }
  }
  return output;
}

function buildPublishedManifest(rootPkg, bundledNames, catalog, publishedNames) {
  const { manifest } = rootPkg;
  const bundledSet = new Set(bundledNames);
  const dependencies = new Map();
  const optionalDependencies = new Map();

  for (const [depName, spec] of Object.entries(manifest.dependencies ?? {})) {
    const target = catalog.get(depName);
    const resolved = target ? resolveWorkspaceSpec(spec, target.version) : spec;
    addPromotedDependency(dependencies, optionalDependencies, depName, resolved, rootPkg.name);
  }
  for (const [depName, spec] of Object.entries(manifest.optionalDependencies ?? {})) {
    const target = catalog.get(depName);
    const resolved = target ? resolveWorkspaceSpec(spec, target.version) : spec;
    addPromotedDependency(optionalDependencies, dependencies, depName, resolved, rootPkg.name);
  }

  for (const bundledName of bundledNames) {
    const bundledPkg = catalog.get(bundledName);
    addPromotedDependency(
      dependencies,
      optionalDependencies,
      bundledName,
      bundledPkg.version,
      rootPkg.name,
    );

    for (const section of ["dependencies", "optionalDependencies"]) {
      for (const [depName, spec] of Object.entries(bundledPkg.manifest[section] ?? {})) {
        if (depName === rootPkg.name || bundledSet.has(depName)) continue;
        const target = catalog.get(depName);
        if (target && !publishedNames.has(depName)) {
          throw new Error(
            `Internal error: unpublished workspace dependency ${depName} of ${bundledName} was not bundled`,
          );
        }
        const resolved = target ? resolveWorkspaceSpec(spec, target.version) : spec;
        if (section === "dependencies") {
          addPromotedDependency(
            dependencies,
            optionalDependencies,
            depName,
            resolved,
            bundledName,
          );
          optionalDependencies.delete(depName);
        } else if (!dependencies.has(depName)) {
          addPromotedDependency(
            optionalDependencies,
            dependencies,
            depName,
            resolved,
            bundledName,
          );
        }
      }
    }
  }

  const peerDependencies = manifest.peerDependencies
    ? Object.fromEntries(
        Object.entries(manifest.peerDependencies).map(([depName, spec]) => {
          const target = catalog.get(depName);
          return [depName, target ? resolveWorkspaceSpec(spec, target.version) : spec];
        }),
      )
    : undefined;

  const staged = {};
  for (const [key, value] of Object.entries(manifest)) {
    if (
      key === "dependencies" ||
      key === "optionalDependencies" ||
      key === "peerDependencies" ||
      key === "devDependencies" ||
      key === "bundledDependencies" ||
      key === "bundleDependencies"
    ) {
      continue;
    }
    staged[key] = value;
  }

  const depsObject = mapToSortedObject(dependencies);
  const optDepsObject = mapToSortedObject(optionalDependencies);
  if (depsObject) staged.dependencies = depsObject;
  if (optDepsObject) staged.optionalDependencies = optDepsObject;
  if (peerDependencies && Object.keys(peerDependencies).length > 0) {
    staged.peerDependencies = peerDependencies;
  }
  if (bundledNames.length > 0) {
    staged.bundledDependencies = bundledNames;
  }
  return staged;
}

export async function packNpmPackage({
  packageDir,
  outDir,
  repoRoot = defaultRepoRoot,
  publishedNames,
}) {
  const absPackageDir = path.resolve(repoRoot, packageDir);
  const absOutDir = path.resolve(repoRoot, outDir);
  await mkdir(absOutDir, { recursive: true });

  const catalog = await loadWorkspacePackages(repoRoot);
  const targetManifest = JSON.parse(await readFile(path.join(absPackageDir, "package.json"), "utf8"));
  const rootPkg = catalog.get(targetManifest.name);
  if (!rootPkg) {
    throw new Error(`Target package ${targetManifest.name} is not in packages/*`);
  }

  const effectivePublishedNames =
    publishedNames ?? new Set((await readNpmPackages()).map((item) => item.name));
  if (!effectivePublishedNames.has(rootPkg.name)) {
    throw new Error(`Package ${rootPkg.name} is not in the public npm publication inventory`);
  }

  const bundledNames = collectUnpublishedClosure(rootPkg.name, catalog, effectivePublishedNames);
  const stagedManifest = buildPublishedManifest(
    rootPkg,
    bundledNames,
    catalog,
    effectivePublishedNames,
  );

  const stageRoot = await mkdtemp(path.join(tmpdir(), "spirit-npm-pack-"));
  try {
    await copyPackageFiles(rootPkg.absDir, stageRoot, rootPkg.manifest);
    const hasOwnLicense = (await readdir(stageRoot)).some((name) => /^licen[cs]e(\..+)?$/iu.test(name));
    const rootLicensePath = path.join(repoRoot, "LICENSE");
    if (!hasOwnLicense && (await exists(rootLicensePath))) {
      await cp(rootLicensePath, path.join(stageRoot, "LICENSE"));
    }
    await writeFile(
      path.join(stageRoot, "package.json"),
      `${JSON.stringify(stagedManifest, null, 2)}\n`,
    );

    for (const bundledName of bundledNames) {
      const bundledPkg = catalog.get(bundledName);
      const dest = path.join(stageRoot, "node_modules", ...bundledName.split("/"));
      await copyPackageFiles(bundledPkg.absDir, dest, bundledPkg.manifest);
      const bundledManifest = buildBundledManifest(bundledPkg, catalog);
      await writeFile(
        path.join(dest, "package.json"),
        `${JSON.stringify(bundledManifest, null, 2)}\n`,
      );
    }

    const packResult = spawnSync(
      "npm",
      ["pack", "--ignore-scripts", "--pack-destination", absOutDir, "--json"],
      {
        cwd: stageRoot,
        encoding: "utf8",
      },
    );
    if (packResult.error) throw packResult.error;
    if (packResult.status !== 0) {
      throw new Error(
        `npm pack failed for ${rootPkg.name} (exit ${packResult.status}):\n${packResult.stderr || packResult.stdout}`,
      );
    }

    const parsed = JSON.parse(packResult.stdout);
    const filename = Array.isArray(parsed) ? parsed[0]?.filename : parsed?.filename;
    if (typeof filename !== "string" || !filename) {
      throw new Error(`Unexpected npm pack --json output for ${rootPkg.name}: ${packResult.stdout}`);
    }
    return {
      name: rootPkg.name,
      version: rootPkg.version,
      tarballPath: path.join(absOutDir, filename),
      bundledDependencies: bundledNames,
    };
  } finally {
    await rm(stageRoot, { recursive: true, force: true });
  }
}

function readArg(flag) {
  const index = process.argv.indexOf(flag);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return value;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const packageDir = readArg("--dir");
  const outDir = readArg("--out-dir");
  if (!packageDir || !outDir) {
    console.error("Usage: node scripts/release/pack-npm-package.mjs --dir <packageDir> --out-dir <outDir>");
    process.exit(1);
  }
  const result = await packNpmPackage({ packageDir, outDir });
  console.log(result.tarballPath);
}
