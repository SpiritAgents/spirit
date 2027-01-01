import crypto from "node:crypto";
import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { extractModuleSpecifiers } from "./lib/ts-module-specifiers.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const defaultRoot = process.cwd();

const UI_FREE_DOMAIN_PACKAGES = new Set([
  "@spiritagent/api",
  "@spiritagent/sessions",
  "@spiritagent/workbench",
]);
const FORBIDDEN_UI_PACKAGES = ["@spiritagent/ui", "@spiritagent/icons"];

const BROWSER_ONLY_PACKAGES = new Set([
  "@spiritagent/brand",
  "@spiritagent/icons",
  "@spiritagent/ui",
  "@spiritagent/web",
  "@spiritagent/site",
]);

const RESOLVABLE_SOURCE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];
const DUPLICATE_CHECK_DIRS = [
  "packages/api/src",
  "packages/sessions/src",
  "packages/workbench/src",
  "packages/http/src",
  "packages/server/src",
  "packages/ui/src",
  "apps/web/src",
  "apps/desktop/src",
  "apps/desktop/electron",
  "apps/site/src",
];
const DUPLICATE_SKIP_DIRS = new Set(["dist", "dist-electron", "node_modules"]);
const DUPLICATE_MIN_LINES = 30;

const CYCLE_SCAN_SUBDIRS = ["src", "electron", "app"];
const CYCLE_SKIP_DIRS = new Set(["node_modules", "dist", "dist-electron", ".next", ".source", "target"]);

// Existing import cycles may shrink but must not grow. Retire groups as their cycles disappear.
export const KNOWN_INTRA_PACKAGE_CYCLES = [
  [
    "packages/config/src/provider-config.ts",
    "packages/config/src/schema.ts",
  ],
  [
    "packages/lsp/src/index.ts",
    "packages/lsp/src/snapshot.ts",
  ],
  [
    "packages/sessions/src/host/conversation-continuation.ts",
    "packages/sessions/src/host/direct-media-turn.ts",
    "packages/sessions/src/host/session-bundle.ts",
    "packages/sessions/src/host/sessions.ts",
  ],
  [
    "packages/sessions/src/host/session-turn-orchestrator.ts",
    "packages/sessions/src/host/worktree-bootstrap-orchestrator.ts",
  ],
  [
    "packages/ui/src/composer/chip-navigate-context.tsx",
    "packages/ui/src/composer/chips/chip-shell.tsx",
  ],
  [
    "extensions/github/src/oauth-fetch-retry.ts",
    "extensions/github/src/oauth.ts",
  ],
  [
    "apps/site/src/components/browser-hero-page-preview.tsx",
    "apps/site/src/components/browser-nested-hero-window.tsx",
    "apps/site/src/components/spirit-desktop-window.tsx",
    "apps/site/src/components/workspace-browser-preview-tab.tsx",
    "apps/site/src/components/workspace-tools-panel.tsx",
  ],
];

function discoverPackageRoots(root) {
  const roots = [];
  for (const collection of ["packages", "extensions", "extensions/providers"]) {
    const collectionDir = path.join(root, collection);
    if (!fs.existsSync(collectionDir)) continue;
    for (const entry of fs.readdirSync(collectionDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgRoot = path.join(collectionDir, entry.name);
      const manifestPath = path.join(pkgRoot, "package.json");
      if (!fs.existsSync(manifestPath)) continue;
      roots.push({
        collection,
        directory: entry.name,
        relativeDir: path.posix.join(collection, entry.name),
        pkgRoot,
        manifestPath,
      });
    }
  }
  const webRoot = path.join(root, "apps", "web");
  const webManifest = path.join(webRoot, "package.json");
  if (fs.existsSync(webManifest)) {
    roots.push({
      collection: "apps",
      directory: "web",
      relativeDir: "apps/web",
      pkgRoot: webRoot,
      manifestPath: webManifest,
    });
  }
  return roots;
}

function discoverCycleTargetRoots(root) {
  const roots = discoverPackageRoots(root);
  const seen = new Set(roots.map((item) => item.relativeDir));
  const appsDir = path.join(root, "apps");
  if (fs.existsSync(appsDir)) {
    for (const entry of fs.readdirSync(appsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const relativeDir = path.posix.join("apps", entry.name);
      if (seen.has(relativeDir)) continue;
      const pkgRoot = path.join(appsDir, entry.name);
      const manifestPath = path.join(pkgRoot, "package.json");
      if (!fs.existsSync(manifestPath)) continue;
      roots.push({
        collection: "apps",
        directory: entry.name,
        relativeDir,
        pkgRoot,
        manifestPath,
      });
      seen.add(relativeDir);
    }
  }
  return roots;
}

function sourceFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(target));
    if (entry.isFile() && /\.[cm]?[jt]sx?$/u.test(entry.name) && !/\.d\.[cm]?ts$/u.test(entry.name)) {
      files.push(target);
    }
  }
  return files;
}

function nonTestCycleSourceFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (CYCLE_SKIP_DIRS.has(entry.name)) continue;
      files.push(...nonTestCycleSourceFiles(target));
      continue;
    }
    if (
      entry.isFile() &&
      /\.[cm]?[jt]sx?$/u.test(entry.name) &&
      !/\.d\.[cm]?ts$/u.test(entry.name) &&
      !/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(entry.name)
    ) {
      files.push(target);
    }
  }
  return files;
}

function resolveLocalModule(fromAbs, specifier, pkgRoot, fileSet) {
  let base;
  if (specifier.startsWith(".")) {
    base = path.resolve(path.dirname(fromAbs), specifier);
  } else if (specifier.startsWith("@/")) {
    base = path.resolve(pkgRoot, "src", specifier.slice(2));
  } else {
    return null;
  }

  if (fileSet.has(base)) return base;

  // Handle TypeScript NodeNext `.js`/`.mjs`/`.cjs` specifiers targeting `.ts`/`.tsx` sources.
  const stripped = base.replace(/\.[cm]?[jt]sx?$/u, "");
  for (const ext of RESOLVABLE_SOURCE_EXTENSIONS) {
    if (fileSet.has(base + ext)) return base + ext;
    if (stripped !== base && fileSet.has(stripped + ext)) return stripped + ext;
  }
  for (const ext of RESOLVABLE_SOURCE_EXTENSIONS) {
    const indexCandidate = path.join(base, `index${ext}`);
    if (fileSet.has(indexCandidate)) return indexCandidate;
  }
  return null;
}

function findStronglyConnectedComponents(nodes, adjacency) {
  let nextIndex = 0;
  const indices = new Map();
  const lowlink = new Map();
  const stack = [];
  const onStack = new Set();
  const cycles = [];

  function strongConnect(node) {
    indices.set(node, nextIndex);
    lowlink.set(node, nextIndex);
    nextIndex += 1;
    stack.push(node);
    onStack.add(node);

    for (const neighbor of adjacency.get(node) ?? []) {
      if (!indices.has(neighbor)) {
        strongConnect(neighbor);
        lowlink.set(node, Math.min(lowlink.get(node), lowlink.get(neighbor)));
      } else if (onStack.has(neighbor)) {
        lowlink.set(node, Math.min(lowlink.get(node), indices.get(neighbor)));
      }
    }

    if (lowlink.get(node) === indices.get(node)) {
      const component = [];
      let member;
      do {
        member = stack.pop();
        onStack.delete(member);
        component.push(member);
      } while (member !== node);

      if (component.length > 1) {
        component.sort();
        cycles.push(component);
      } else if (adjacency.get(node)?.has(node)) {
        cycles.push([node]);
      }
    }
  }

  for (const node of nodes) {
    if (!indices.has(node)) {
      strongConnect(node);
    }
  }

  return cycles;
}

function isNonTestTypeScript(name) {
  return (
    /\.tsx?$/u.test(name) &&
    !/\.d\.ts$/u.test(name) &&
    !/\.(test|spec)\.tsx?$/u.test(name)
  );
}

function duplicateDigest(source) {
  const normalized = source.includes("\r\n") ? source.replaceAll("\r\n", "\n") : source;
  if (!hasMoreThanLines(normalized, DUPLICATE_MIN_LINES)) return null;
  return crypto.createHash("sha256").update(normalized, "utf8").digest("hex");
}

function createSourceAnalysisCache(duplicateRoots = []) {
  const specifiers = new Map();
  const digests = new Map();
  const unparsed = new Map();

  function needsDuplicateDigest(file) {
    if (!isNonTestTypeScript(file)) return false;
    const root = duplicateRoots.find((dir) => file.startsWith(dir));
    if (!root) return false;
    return !file.slice(root.length).split(path.sep).some((name) => DUPLICATE_SKIP_DIRS.has(name));
  }

  return {
    getSpecifiers(file) {
      let parsed = specifiers.get(file);
      if (parsed === undefined) {
        const source = unparsed.get(file) ?? fs.readFileSync(file, "utf8");
        parsed = extractModuleSpecifiers(source);
        specifiers.set(file, parsed);
        if (unparsed.has(file)) {
          unparsed.delete(file);
        } else if (needsDuplicateDigest(file)) {
          // Store only the digest (or null for short files) for the later duplicate pass.
          digests.set(file, duplicateDigest(source));
        }
      }
      return parsed;
    },
    getDuplicateDigest(file) {
      if (digests.has(file)) return digests.get(file);
      // Some roots (e.g. apps/site) first appear in the duplicate scan.
      // Keep their text only until the cycle scan extracts their imports.
      const source = fs.readFileSync(file, "utf8");
      unparsed.set(file, source);
      return duplicateDigest(source);
    },
  };
}

function hasMoreThanLines(text, minLines) {
  let count = 0;
  let index = -1;
  while ((index = text.indexOf("\n", index + 1)) !== -1) {
    count += 1;
    if (count >= minLines) return true;
  }
  return false;
}

/**
 * Detect intra-package static value-import/re-export cycles (SCCs) across workspace packages.
 * Ignores `import type`, `export type`, all-type named specifiers, and dynamic `import(...)`.
 */
export function findIntraPackageCycles(
  rootDir = defaultRoot,
  knownCycles = KNOWN_INTRA_PACKAGE_CYCLES,
  cache = createSourceAnalysisCache(),
) {
  const root = path.resolve(rootDir);
  const allowlistSets = knownCycles.map((group) => new Set(group));
  const detected = [];
  const violations = [];

  for (const pkg of discoverCycleTargetRoots(root)) {
    const files = [];
    for (const subDir of CYCLE_SCAN_SUBDIRS) {
      files.push(...nonTestCycleSourceFiles(path.join(pkg.pkgRoot, subDir)));
    }
    if (files.length === 0) continue;

    const fileSet = new Set(files);
    const adjacency = new Map();

    for (const file of files) {
      const deps = new Set();
      const specifiers = cache.getSpecifiers(file);
      for (const entry of specifiers) {
        if (entry.kind === "dynamic-import" || entry.typeOnly) continue;
        const target = resolveLocalModule(file, entry.specifier, pkg.pkgRoot, fileSet);
        if (target) {
          deps.add(target);
        }
      }
      adjacency.set(file, deps);
    }

    const sccs = findStronglyConnectedComponents(files, adjacency);
    for (const scc of sccs) {
      const relFiles = scc
        .map((file) => path.relative(root, file).replaceAll(path.sep, "/"))
        .sort();
      const allowlisted = allowlistSets.some((group) => relFiles.every((file) => group.has(file)));
      detected.push({ packageDir: pkg.relativeDir, files: relFiles, allowlisted });
      if (!allowlisted) {
        violations.push(
          `intra-package static import cycle in ${pkg.relativeDir}: ${relFiles.join(" <-> ")}`,
        );
      }
    }
  }

  return { detected, violations };
}

export function runDomainBoundaryChecks(rootDir = defaultRoot) {
  const root = path.resolve(rootDir);
  const cache = createSourceAnalysisCache(
    DUPLICATE_CHECK_DIRS.map((dir) => path.join(root, dir) + path.sep),
  );
  const packages = new Map();
  const errors = [];

  for (const info of discoverPackageRoots(root)) {
    const manifest = JSON.parse(fs.readFileSync(info.manifestPath, "utf8"));
    packages.set(manifest.name, {
      ...info,
      dependencies: new Set(
        Object.keys(manifest.dependencies ?? {})
          .concat(Object.keys(manifest.devDependencies ?? {}))
          .concat(Object.keys(manifest.peerDependencies ?? {})),
      ),
      runtimeDependencies: new Set(
        Object.keys(manifest.dependencies ?? {})
          .concat(Object.keys(manifest.peerDependencies ?? {}))
          .concat(Object.keys(manifest.optionalDependencies ?? {})),
      ),
    });
  }

  for (const { dependencies } of packages.values()) {
    for (const dependency of dependencies) {
      if (!packages.has(dependency)) dependencies.delete(dependency);
    }
  }

  for (const [name, { collection, dependencies, runtimeDependencies }] of packages) {
    if (name === "@spiritagent/extension-sdk" && runtimeDependencies.size > 0) {
      errors.push(
        `${name} must remain zero-dependency; found runtime dependencies: ${[...runtimeDependencies].sort().join(", ")}`,
      );
    }
    if (
      (collection === "extensions" || collection === "extensions/providers") &&
      runtimeDependencies.has("@spiritagent/extension-toolkit")
    ) {
      errors.push(
        `${name} must not declare a runtime dependency on @spiritagent/extension-toolkit; use @spiritagent/extension-sdk or @spiritagent/oauth`,
      );
    }
    for (const dependency of dependencies) {
      if (UI_FREE_DOMAIN_PACKAGES.has(name) && FORBIDDEN_UI_PACKAGES.includes(dependency)) {
        errors.push(`${name} must not depend on ${dependency}`);
      }
      if (
        name === "@spiritagent/server" &&
        ["@spiritagent/workbench", "@spiritagent/http", "@spiritagent/web"].includes(dependency)
      ) {
        errors.push(`${name} must not depend on ${dependency}`);
      }
      if (
        collection === "packages" &&
        name !== "@spiritagent/extensions" &&
        dependency.startsWith("@spiritagent/provider-") &&
        dependency !== "@spiritagent/provider-host"
      ) {
        errors.push(`${name} must not depend on provider extension ${dependency}`);
      }
    }
  }

  const visiting = new Set();
  const visited = new Set();
  function visit(name, trail) {
    if (visiting.has(name)) {
      const cycle = [...trail.slice(trail.indexOf(name)), name].join(" -> ");
      errors.push(`dependency cycle: ${cycle}`);
      return;
    }
    if (visited.has(name)) return;
    visiting.add(name);
    for (const dependency of packages.get(name)?.dependencies ?? []) {
      if (packages.has(dependency)) visit(dependency, [...trail, dependency]);
    }
    visiting.delete(name);
    visited.add(name);
  }

  for (const name of packages.keys()) visit(name, [name]);

  const nodeDomainPackages = new Set(
    [...packages.keys()].filter((pkgName) => !BROWSER_ONLY_PACKAGES.has(pkgName)),
  );
  const extensionUiPathPattern = /^extensions\/(?:providers\/)?[^/]+\/src\/ui\//u;
  const reactPresentationPaths = [
    extensionUiPathPattern,
    /^packages\/extensions\/src\/extension-ui-kit\//u,
    /^packages\/sessions\/src\/lib\//u,
  ];
  const nodeBuiltins = new Set(builtinModules);
  const oauthUiReachableFiles = new Set();
  const oauthPkg = packages.get("@spiritagent/oauth");
  if (oauthPkg) {
    const oauthSrcFiles = sourceFiles(path.join(oauthPkg.pkgRoot, "src")).filter(
      (file) => !/\.test\.[cm]?[jt]sx?$/u.test(file),
    );
    const oauthFileSet = new Set(oauthSrcFiles);
    const uiEntry = path.join(oauthPkg.pkgRoot, "src", "ui.ts");
    if (oauthFileSet.has(uiEntry)) {
      const queue = [uiEntry];
      oauthUiReachableFiles.add(uiEntry);
      while (queue.length > 0) {
        const current = queue.pop();
        const specifiers = cache.getSpecifiers(current);
        for (const entry of specifiers) {
          if (entry.typeOnly) continue;
          const target = resolveLocalModule(current, entry.specifier, oauthPkg.pkgRoot, oauthFileSet);
          if (target && !oauthUiReachableFiles.has(target)) {
            oauthUiReachableFiles.add(target);
            queue.push(target);
          }
        }
      }
    }
  }
  // The session database has one writer per data directory: the Spirit Server daemon.
  // Every other package reaches session data through daemon RPC.
  const sessionStoreOwners = new Set(["@spiritagent/server"]);
  const sessionStoreSpecifier = "@spiritagent/sessions/store";
  const sessionStoreDirectory = "packages/sessions/src/store/";

  function importsSessionStore(relative, specifier) {
    if (specifier === sessionStoreSpecifier || specifier.startsWith(`${sessionStoreSpecifier}/`)) {
      return true;
    }
    if (!specifier.startsWith(".")) return false;
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(relative), specifier));
    return target.startsWith(sessionStoreDirectory);
  }

  for (const [name, { collection, directory, pkgRoot }] of packages) {
    const domain = directory;
    for (const file of sourceFiles(path.join(pkgRoot, "src"))) {
      const relative = path.relative(root, file).replaceAll(path.sep, "/");
      const isTestFile = /\.test\.[cm]?[jt]sx?$/u.test(file);
      for (const { specifier, typeOnly } of cache.getSpecifiers(file)) {
        if (
          (collection === "extensions" || collection === "extensions/providers") &&
          (specifier === "@spiritagent/extension-toolkit" ||
            specifier.startsWith("@spiritagent/extension-toolkit/"))
        ) {
          errors.push(
            `${relative}: extensions must not import @spiritagent/extension-toolkit (${specifier}); use @spiritagent/extension-sdk or @spiritagent/oauth`,
          );
        }
        if (
          UI_FREE_DOMAIN_PACKAGES.has(name) &&
          FORBIDDEN_UI_PACKAGES.some(
            (dependency) => specifier === dependency || specifier.startsWith(`${dependency}/`),
          )
        ) {
          errors.push(`${relative}: ${name} must not import ${specifier}`);
        }
        const internalDependency = specifier.startsWith("@spiritagent/")
          ? specifier.split("/").slice(0, 2).join("/")
          : undefined;
        if (
          internalDependency &&
          internalDependency !== name &&
          packages.has(internalDependency) &&
          !packages.get(name)?.dependencies.has(internalDependency)
        ) {
          errors.push(`${relative}: ${internalDependency} is not declared in ${name}'s manifest`);
        }
        if (!isTestFile && (specifier === name || specifier.startsWith(`${name}/`))) {
          errors.push(`${relative}: package self-import ${specifier}; use a direct module path`);
        }
        if (
          name === "@spiritagent/server" &&
          ["@spiritagent/workbench", "@spiritagent/http", "@spiritagent/web"].some(
            (dependency) => specifier === dependency || specifier.startsWith(`${dependency}/`),
          )
        ) {
          errors.push(`${relative}: server must not import ${specifier}`);
        }
        if (
          !typeOnly &&
          !sessionStoreOwners.has(name) &&
          !relative.startsWith(sessionStoreDirectory) &&
          !isTestFile &&
          importsSessionStore(relative, specifier)
        ) {
          errors.push(`${relative}: only the daemon may use the session store`);
        }
        const builtin = specifier.startsWith("node:") ? specifier.slice(5) : specifier;
        if (!isTestFile && extensionUiPathPattern.test(relative)) {
          if (specifier === "@spiritagent/oauth") {
            errors.push(
              `${relative}: extension UI must not import Node-only @spiritagent/oauth; use @spiritagent/oauth/ui`,
            );
          }
          if (nodeBuiltins.has(builtin)) {
            errors.push(`${relative}: extension UI must not import Node builtin ${specifier}`);
          }
        }
        if (
          !isTestFile &&
          (domain === "api" ||
            domain === "provider" ||
            domain === "extension-sdk" ||
            oauthUiReachableFiles.has(file))
        ) {
          // Provider presets need node:crypto. The root contract stays browser-safe.
          const isProviderPreset = relative.startsWith("packages/provider/src/presets/");
          if (!isProviderPreset && nodeBuiltins.has(builtin)) {
            const label =
              oauthUiReachableFiles.has(file) && relative !== "packages/oauth/src/ui.ts"
                ? `${relative} (reachable from packages/oauth/src/ui.ts)`
                : relative;
            errors.push(`${label}: runtime-neutral contract must not import ${specifier}`);
          }
        }
        if (!nodeDomainPackages.has(name) || typeOnly) continue;
        if (specifier === "electron" || specifier.startsWith("electron/")) {
          errors.push(`${relative}: Node domain must not import Electron`);
        }
        if (
          (specifier === "react" ||
            specifier.startsWith("react/") ||
            specifier === "react-dom" ||
            specifier.startsWith("react-dom/")) &&
          !reactPresentationPaths.some((pattern) => pattern.test(relative))
        ) {
          errors.push(`${relative}: React is limited to declared browser presentation entry points`);
        }
      }
    }
  }

  for (const directory of ["apps/desktop/electron", "apps/desktop/src"]) {
    for (const file of sourceFiles(path.join(root, directory))) {
      const relative = path.relative(root, file).replaceAll(path.sep, "/");
      for (const { specifier, typeOnly } of cache.getSpecifiers(file)) {
        if (!typeOnly && importsSessionStore(relative, specifier)) {
          errors.push(`${relative}: only the daemon may use the session store`);
        }
      }
    }
  }

  function nonTestTypeScriptFiles(directory) {
    if (!fs.existsSync(directory)) return [];
    const files = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (DUPLICATE_SKIP_DIRS.has(entry.name)) continue;
        files.push(...nonTestTypeScriptFiles(target));
        continue;
      }
      if (entry.isFile() && isNonTestTypeScript(entry.name)) {
        files.push(target);
      }
    }
    return files;
  }

  const filesBySha256 = new Map();
  for (const relativeDir of DUPLICATE_CHECK_DIRS) {
    for (const file of nonTestTypeScriptFiles(path.join(root, relativeDir))) {
      const digest = cache.getDuplicateDigest(file);
      if (digest === null) continue;
      const relative = path.relative(root, file).replaceAll(path.sep, "/");
      const group = filesBySha256.get(digest) ?? [];
      group.push(relative);
      filesBySha256.set(digest, group);
    }
  }

  for (const group of filesBySha256.values()) {
    if (group.length < 2) continue;
    group.sort();
    errors.push(`byte-identical duplicate files (>${DUPLICATE_MIN_LINES} LOC): ${group.join(", ")}`);
  }

  const cycleResult = findIntraPackageCycles(root, KNOWN_INTRA_PACKAGE_CYCLES, cache);
  errors.push(...cycleResult.violations);

  return {
    errors,
    packageCount: packages.size,
    allowlistedCycles: cycleResult.detected.filter((item) => item.allowlisted).length,
  };
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(scriptPath);
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(scriptPath);
  }
}

if (isExecutedDirectly()) {
  const result = runDomainBoundaryChecks(defaultRoot);
  if (result.errors.length > 0) {
    console.error(result.errors.join("\n"));
    process.exit(1);
  }
  console.log(
    `domain dependency graph passed (${result.packageCount} packages, ${result.allowlistedCycles} allowlisted baseline intra-package cycles)`,
  );
}
