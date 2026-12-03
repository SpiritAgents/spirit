#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readNpmPackages } from "../release/npm-packages.mjs";
import { loadWorkspacePackages } from "../release/pack-npm-package.mjs";

const defaultRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const BLOCKED_PREFIXES = ["workspace:", "file:", "link:"];
const DEPENDENCY_SECTIONS = ["dependencies", "optionalDependencies", "peerDependencies"];

function runTar(args) {
  const result = spawnSync("tar", args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`tar ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout;
}

function normalizeTarEntry(entry) {
  return entry.replace(/^\.\//u, "").replace(/\/$/u, "");
}

function normalizeRelativeTarget(target) {
  return target.replace(/^\.\//u, "");
}

function readJsonFromTar(tarballPath, entryPath) {
  return JSON.parse(runTar(["-xOf", tarballPath, entryPath]));
}

function collectBlockedSpecErrors(manifest, label, sections = DEPENDENCY_SECTIONS) {
  const errors = [];
  for (const section of sections) {
    const deps = manifest[section];
    if (!deps || typeof deps !== "object") continue;
    for (const [depName, spec] of Object.entries(deps)) {
      if (typeof spec === "string" && BLOCKED_PREFIXES.some((prefix) => spec.startsWith(prefix))) {
        errors.push(`${label}: ${section}.${depName} uses forbidden specifier "${spec}"`);
      }
    }
  }
  return errors;
}

export async function verifyNpmTarball(
  tarballPath,
  { repoRoot = defaultRepoRoot, catalog, publishedNames } = {},
) {
  const resolvedTarball = path.resolve(tarballPath);
  const rawEntries = runTar(["-tzf", resolvedTarball])
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  const entrySet = new Set(rawEntries.map(normalizeTarEntry));
  const rawEntryLookup = new Map(rawEntries.map((raw) => [normalizeTarEntry(raw), raw]));

  const errors = [];
  const rootManifestKey = "package/package.json";
  if (!entrySet.has(rootManifestKey)) {
    throw new Error(`Tarball ${resolvedTarball} is missing ${rootManifestKey}`);
  }

  const rootManifest = readJsonFromTar(resolvedTarball, rawEntryLookup.get(rootManifestKey));
  const pkgLabel = `${rootManifest.name ?? "(unnamed)"}@${rootManifest.version ?? "(unversioned)"}`;
  if (rootManifest.private === true) {
    errors.push(`${pkgLabel}: packed manifest has private: true`);
  }

  const workspaceCatalog = catalog ?? (await loadWorkspacePackages(repoRoot));
  const effectivePublishedNames =
    publishedNames ?? new Set((await readNpmPackages()).map((item) => item.name));

  errors.push(
    ...collectBlockedSpecErrors(rootManifest, pkgLabel, [
      ...DEPENDENCY_SECTIONS,
      "devDependencies",
    ]),
  );

  const bundledList = Array.isArray(rootManifest.bundledDependencies)
    ? rootManifest.bundledDependencies
    : Array.isArray(rootManifest.bundleDependencies)
      ? rootManifest.bundleDependencies
      : [];
  const bundledSet = new Set(bundledList);

  const topRuntimeDeps = new Set([
    ...Object.keys(rootManifest.dependencies ?? {}),
    ...Object.keys(rootManifest.optionalDependencies ?? {}),
  ]);

  // Verify every bundled dependency is declared, physically packed, and has its runtime deps satisfied.
  for (const depName of bundledSet) {
    if (!topRuntimeDeps.has(depName)) {
      errors.push(
        `${pkgLabel}: bundledDependencies includes ${depName} without declaring it in dependencies or optionalDependencies`,
      );
    }
    const bundledManifestKey = `package/node_modules/${depName}/package.json`;
    if (!entrySet.has(bundledManifestKey)) {
      errors.push(`${pkgLabel}: bundled dependency ${depName} is missing ${bundledManifestKey}`);
      continue;
    }
    const bundledManifest = readJsonFromTar(
      resolvedTarball,
      rawEntryLookup.get(bundledManifestKey),
    );
    const bundledLabel = `${pkgLabel} -> bundled ${depName}`;
    errors.push(...collectBlockedSpecErrors(bundledManifest, bundledLabel));

    if (typeof bundledManifest.main === "string" && bundledManifest.main.trim()) {
      const mainKey = `package/node_modules/${depName}/${normalizeRelativeTarget(bundledManifest.main)}`;
      if (!entrySet.has(mainKey)) {
        errors.push(`${bundledLabel}: declared main "${bundledManifest.main}" is missing (${mainKey})`);
      }
    }

    for (const section of ["dependencies", "optionalDependencies"]) {
      for (const nestedDep of Object.keys(bundledManifest[section] ?? {})) {
        if (nestedDep === rootManifest.name || bundledSet.has(nestedDep)) continue;
        const workspacePkg = workspaceCatalog.get(nestedDep);
        if (workspacePkg) {
          if (workspacePkg.private || !effectivePublishedNames.has(nestedDep)) {
            errors.push(
              `${bundledLabel}: requires unpublished workspace package ${nestedDep} which is not bundled`,
            );
          } else if (!topRuntimeDeps.has(nestedDep)) {
            errors.push(
              `${bundledLabel}: requires published workspace package ${nestedDep} missing from ${pkgLabel} dependencies`,
            );
          }
        } else if (!topRuntimeDeps.has(nestedDep)) {
          errors.push(
            `${bundledLabel}: external dependency ${nestedDep} is not promoted to ${pkgLabel} dependencies`,
          );
        }
      }
    }
  }

  // Verify every non-bundled dependency in the top-level manifest is resolvable on public npm.
  for (const section of DEPENDENCY_SECTIONS) {
    for (const depName of Object.keys(rootManifest[section] ?? {})) {
      if (bundledSet.has(depName)) continue;
      const workspacePkg = workspaceCatalog.get(depName);
      if (!workspacePkg) continue;
      if (workspacePkg.private) {
        errors.push(
          `${pkgLabel}: ${section}.${depName} references private workspace package without bundling it`,
        );
      } else if (!effectivePublishedNames.has(depName)) {
        errors.push(
          `${pkgLabel}: ${section}.${depName} references workspace package outside the npm publish inventory without bundling it`,
        );
      }
    }
  }

  // Verify no bundled sub-manifest in node_modules carries blocked workspace/file/link specs.
  for (const key of entrySet) {
    if (!key.startsWith("package/node_modules/") || !key.endsWith("/package.json")) continue;
    const subManifest = readJsonFromTar(resolvedTarball, rawEntryLookup.get(key));
    errors.push(...collectBlockedSpecErrors(subManifest, `${pkgLabel} (${key})`));
  }

  // Verify declared top-level entrypoints exist in the packed archive.
  if (typeof rootManifest.main === "string" && rootManifest.main.trim()) {
    const mainKey = `package/${normalizeRelativeTarget(rootManifest.main)}`;
    if (!entrySet.has(mainKey)) {
      errors.push(`${pkgLabel}: declared main "${rootManifest.main}" is missing from tarball`);
    }
  }
  if (typeof rootManifest.bin === "string" && rootManifest.bin.trim()) {
    const binKey = `package/${normalizeRelativeTarget(rootManifest.bin)}`;
    if (!entrySet.has(binKey)) {
      errors.push(`${pkgLabel}: declared bin "${rootManifest.bin}" is missing from tarball`);
    }
  } else if (rootManifest.bin && typeof rootManifest.bin === "object") {
    for (const [binName, binTarget] of Object.entries(rootManifest.bin)) {
      if (typeof binTarget !== "string" || !binTarget.trim()) continue;
      const binKey = `package/${normalizeRelativeTarget(binTarget)}`;
      if (!entrySet.has(binKey)) {
        errors.push(`${pkgLabel}: declared bin.${binName} "${binTarget}" is missing from tarball`);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`Tarball verification failed for ${resolvedTarball}:\n- ${errors.join("\n- ")}`);
  }

  return {
    name: rootManifest.name,
    version: rootManifest.version,
    bundledDependencies: [...bundledSet].sort(),
    entryCount: entrySet.size,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const tarballs = process.argv.slice(2);
  if (tarballs.length === 0) {
    console.error("Usage: node scripts/publish/verify-npm-tarball.mjs <tarball.tgz> [...]");
    process.exit(1);
  }
  for (const tarball of tarballs) {
    const summary = await verifyNpmTarball(tarball);
    console.log(
      `verified ${summary.name}@${summary.version} (${summary.entryCount} entries, ${summary.bundledDependencies.length} bundled)`,
    );
  }
}
