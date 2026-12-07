import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";

const root = process.cwd();
const retiredDirectory = ["host", "internal"].join("-");
const retiredPackage = `@spiritagent/${retiredDirectory}`;
const packages = new Map();
const errors = [];

const BROWSER_ONLY_PACKAGES = new Set([
  "@spiritagent/brand",
  "@spiritagent/icons",
  "@spiritagent/ui",
  "@spiritagent/web",
  "@spiritagent/site",
]);

function discoverPackageRoots() {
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

for (const info of discoverPackageRoots()) {
  const manifest = JSON.parse(fs.readFileSync(info.manifestPath, "utf8"));
  packages.set(manifest.name, {
    ...info,
    dependencies: new Set(
      Object.keys(manifest.dependencies ?? {}).concat(Object.keys(manifest.devDependencies ?? {})),
    ),
  });
}

for (const { dependencies } of packages.values()) {
  for (const dependency of dependencies) {
    if (!packages.has(dependency)) dependencies.delete(dependency);
  }
}

for (const [name, { collection, dependencies }] of packages) {
  for (const dependency of dependencies) {
    if (dependency === retiredPackage) {
      errors.push(`${name} still depends on the retired host package`);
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
    if (
      !cycle.includes("@spiritagent/create-extension") ||
      !cycle.includes("@spiritagent/extension-toolkit")
    ) {
      errors.push(`dependency cycle: ${cycle}`);
    }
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

// Auto-discover all Node domain packages (everything outside explicit browser-only UI packages).
const nodeDomainPackages = new Set(
  [...packages.keys()].filter((pkgName) => !BROWSER_ONLY_PACKAGES.has(pkgName)),
);
const reactPresentationPaths = [
  /^extensions\/(?:providers\/)?[^/]+\/src\/ui\//u,
  /^packages\/extensions\/src\/extension-ui-kit\//u,
  /^packages\/sessions\/src\/lib\//u,
];
const nodeBuiltins = new Set(builtinModules);
// The session database has one writer per data directory: the daemon, or the ACP server for
// its own sessions. Every other package reaches session data through daemon RPC.
const sessionStoreOwners = new Set(["@spiritagent/server", "@spiritagent/acp-server"]);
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

function importsOf(source) {
  const imports = [];
  const patterns = [
    /^\s*(import|export)\s+(type\s+)?(?:[^"'();]*?\s+from\s+)?["']([^"']+)["']/gmu,
    /\bimport\(\s*["']([^"']+)["']\s*\)/gu,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      imports.push({ specifier: match.at(-1), typeOnly: match[2] === "type " });
    }
  }
  return imports;
}

for (const [name, { directory, pkgRoot }] of packages) {
  const domain = directory;
  for (const file of sourceFiles(path.join(pkgRoot, "src"))) {
    const relative = path.relative(root, file).replaceAll(path.sep, "/");
    const source = fs.readFileSync(file, "utf8");
    for (const { specifier, typeOnly } of importsOf(source)) {
      if (specifier === retiredPackage || specifier.startsWith(`${retiredPackage}/`)) {
        errors.push(`${relative}: import from the retired host package`);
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
      if (
        !/\.test\.[cm]?[jt]sx?$/u.test(file) &&
        (specifier === name || specifier.startsWith(`${name}/`))
      ) {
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
        !/\.test\.[cm]?[jt]sx?$/u.test(file) &&
        importsSessionStore(relative, specifier)
      ) {
        errors.push(`${relative}: only the daemon and the ACP server may use the session store`);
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
      if ((domain === "api" || domain === "provider") && !/\.test\.[cm]?[jt]sx?$/u.test(file)) {
        // Note: @spiritagent/provider/presets/* may use node:crypto; root contract stays Node-free.
        const isProviderPreset = relative.startsWith("packages/provider/src/presets/");
        if (!isProviderPreset) {
          const builtin = specifier.startsWith("node:") ? specifier.slice(5) : specifier;
          if (nodeBuiltins.has(builtin)) {
            errors.push(`${relative}: runtime-neutral contract must not import ${specifier}`);
          }
        }
      }
    }
  }
}

for (const directory of ["apps/desktop/electron", "apps/desktop/src"]) {
  for (const file of sourceFiles(path.join(root, directory))) {
    const relative = path.relative(root, file).replaceAll(path.sep, "/");
    for (const { specifier, typeOnly } of importsOf(fs.readFileSync(file, "utf8"))) {
      if (!typeOnly && importsSessionStore(relative, specifier)) {
        errors.push(`${relative}: only the daemon and the ACP server may use the session store`);
      }
    }
  }
}

try {
  const matches = execFileSync("git", ["grep", "-n", retiredDirectory, "--", ":!pnpm-lock.yaml"], {
    cwd: root,
    encoding: "utf8",
  });
  errors.push(`retired host package references remain:\n${matches.trim()}`);
} catch (error) {
  if (error.status !== 1) throw error;
}

if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exit(1);
}

console.log(`domain dependency graph passed (${packages.size} packages)`);
