import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseAllDocuments } from "yaml";

const LICENSE_FILE_NAMES = [
  "LICENSE",
  "LICENSE.md",
  "LICENSE.txt",
  "LICENCE",
  "LICENCE.md",
  "COPYING",
];

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function dependencyEntries(pkgJson, productionOnly) {
  const entries = [];
  const add = (deps) => {
    if (!deps) return;
    entries.push(...Object.entries(deps));
  };

  add(pkgJson.dependencies);
  add(pkgJson.optionalDependencies);
  if (!productionOnly) add(pkgJson.devDependencies);

  return entries;
}

function workspaceLocalDependencyNames(pkgJson) {
  const names = new Set();
  for (const [name, spec] of dependencyEntries(pkgJson, false)) {
    if (typeof spec === "string" && (spec.startsWith("file:") || spec.startsWith("workspace:"))) {
      names.add(name);
    }
  }
  return names;
}

function normalizeRepoUrl(url) {
  return url
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/^github:/, "https://github.com/")
    .replace(/\.git$/, "");
}

function repoUrl(info) {
  const repository = info.repository;
  if (typeof repository === "string") return normalizeRepoUrl(repository);
  if (repository && typeof repository.url === "string") return normalizeRepoUrl(repository.url);
  if (typeof info.homepage === "string") return normalizeRepoUrl(info.homepage);
  return "";
}

function licenseLabel(license) {
  if (typeof license === "string" && license.trim()) return license.trim();
  if (Array.isArray(license)) {
    return license
      .map((item) => (typeof item === "string" ? item : item?.type))
      .filter(Boolean)
      .join(" OR ");
  }
  if (license && typeof license === "object" && "type" in license) {
    const type = license.type;
    if (typeof type === "string") return type;
  }
  return "UNKNOWN";
}

// Platform binary packages ship the same license as their parent package, so
// they are folded away to keep NOTICE output identical across build platforms.
// Lockfile packages carry os/cpu restrictions; @img/sharp-wasm32 is the one
// platform variant without those fields and is matched by name instead.
const PLATFORM_BINARY_NAME_RE = /^@img\/sharp-wasm32$/;

function isPlatformBinaryPackage(packagesMeta, name, version) {
  if (PLATFORM_BINARY_NAME_RE.test(name)) return true;
  const meta = packagesMeta[`${name}@${version}`];
  return Boolean(meta?.os || meta?.cpu);
}

function findLicenseInDir(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return null;
  }
  // Match case-insensitively: some packages ship lowercase variants (e.g.
  // express-rate-limit 8.7's extensionless `license`), which exact-name lookups
  // only find on case-insensitive filesystems and miss on Linux.
  for (const fileName of LICENSE_FILE_NAMES) {
    const match = entries.find((entry) => entry.toLowerCase() === fileName.toLowerCase());
    if (match) return path.join(dir, match);
  }
  return null;
}

function hashContent(text) {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
}

/**
 * pnpm-lock.yaml (lockfileVersion 9) is the source of truth for the dependency graph.
 * `pnpm list` is unusable under nodeLinker=hoisted: it reports every hoisted
 * workspace package as `unsavedDependencies`, which would pull the whole monorepo
 * into each package's NOTICE.
 */
async function loadLockfile(workspaceRoot) {
  const raw = await readFile(path.join(workspaceRoot, "pnpm-lock.yaml"), "utf8");
  const documents = parseAllDocuments(raw)
    .map((doc) => doc.toJSON())
    .filter((doc) => doc && typeof doc === "object");
  // pnpm 12 prepends a packageManagerDependencies document; the project graph is last.
  const lockfile = documents.findLast((doc) => doc.settings) ?? documents.at(-1);
  if (!lockfile) {
    throw new Error("pnpm-lock.yaml produced no YAML documents");
  }
  return lockfile;
}

/** Posix-style importer key for the package, e.g. "apps/site". */
function importerKeyFor(pkgRoot, workspaceRoot) {
  return path.relative(workspaceRoot, pkgRoot).split(path.sep).join("/");
}

/** Strip the peer suffix from a lockfile version key: "16.3.0(react@19.2.5)" -> "16.3.0". */
function bareVersion(versionKey) {
  const paren = versionKey.indexOf("(");
  return paren === -1 ? versionKey : versionKey.slice(0, paren);
}

/**
 * Walk the node_modules chain from a referring directory up to the workspace
 * root, so nested conflict versions win over the hoisted root (e.g. shiki's
 * nested @shikijs/core 4 vs the hoisted 3). A level only matches when it holds
 * the lockfile version. createRequire is not usable here: exports-sealed
 * packages like @modelcontextprotocol/sdk do not export ./package.json.
 * @param {{ name: string, version: string }} item
 * @param {string} fromDir
 * @param {string} workspaceRoot
 */
function resolvePackage(item, fromDir, workspaceRoot) {
  const segments = item.name.split("/");
  let dir = fromDir;
  while (true) {
    const candidate = path.join(dir, "node_modules", ...segments);
    const manifestPath = path.join(candidate, "package.json");
    if (existsSync(manifestPath)) {
      try {
        const manifest = readJson(manifestPath);
        if (manifest.version === item.version) {
          // Keep only notice metadata from the exact version we just verified.
          return {
            dir: candidate,
            private: manifest.private,
            license: manifest.license ?? manifest.licenses,
            repository: manifest.repository,
            homepage: manifest.homepage,
          };
        }
      } catch {
        // Unreadable manifest at this level; keep walking up.
      }
    }
    if (dir === workspaceRoot) break;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** @typedef {{ name: string, version: string, resolved: ReturnType<typeof resolvePackage> }} LockedPackage */

/**
 * Walk the lockfile snapshot graph from the package's declared dependencies,
 * resolving each node's install directory from its referrer's directory so
 * transitive dependencies nested under intermediate packages are found.
 * @param {{ lockfile: object, importerKey: string, pkgRoot: string, workspaceRoot: string, productionOnly: boolean, recursive: boolean, excludePlatformSpecificPackages: boolean }} options
 * @returns {LockedPackage[]}
 */
function collectLockfilePackages({ lockfile, importerKey, pkgRoot, workspaceRoot, productionOnly, recursive, excludePlatformSpecificPackages }) {
  const importer = lockfile.importers?.[importerKey];
  if (!importer) {
    throw new Error(`No importer "${importerKey}" found in pnpm-lock.yaml`);
  }
  const snapshots = lockfile.snapshots ?? {};
  const packagesMeta = lockfile.packages ?? {};

  const direct = new Map();
  const addDeclared = (deps) => {
    for (const [name, info] of Object.entries(deps ?? {})) {
      if (info && typeof info.version === "string") direct.set(name, info.version);
    }
  };
  addDeclared(importer.dependencies);
  addDeclared(importer.optionalDependencies);
  if (!productionOnly) addDeclared(importer.devDependencies);

  /** @type {Map<string, LockedPackage>} */
  const visited = new Map();
  const queue = [...direct.entries()].map(([name, versionKey]) => ({
    name,
    versionKey,
    fromDir: pkgRoot,
  }));
  while (queue.length > 0) {
    const { name, versionKey, fromDir } = queue.shift();
    if (versionKey.startsWith("link:")) continue; // workspace-local dependency
    const snapshotKey = `${name}@${versionKey}`;
    if (visited.has(snapshotKey)) continue;
    const version = bareVersion(versionKey);
    if (
      excludePlatformSpecificPackages &&
      isPlatformBinaryPackage(packagesMeta, name, version)
    ) {
      // Folded into the parent package's license; prune the subtree so
      // binary-only dependencies (e.g. @emnapi/runtime) stay out as well.
      visited.set(snapshotKey, { name, version, resolved: null });
      continue;
    }
    let resolved = resolvePackage({ name, version }, fromDir, workspaceRoot);
    if (!resolved && fromDir !== pkgRoot) {
      // Peer-resolved instances are nested under the importer, not the referrer
      // (e.g. when an importer and the hoisted root hold different versions).
      resolved = resolvePackage({ name, version }, pkgRoot, workspaceRoot);
    }
    visited.set(snapshotKey, { name, version, resolved });
    const snapshot = snapshots[snapshotKey];
    if (!snapshot || !recursive || !resolved) continue;
    for (const key of ["dependencies", "optionalDependencies"]) {
      for (const [depName, depVersion] of Object.entries(snapshot[key] ?? {})) {
        queue.push({ name: depName, versionKey: String(depVersion), fromDir: resolved.dir });
      }
    }
  }
  return [...visited.values()].sort((a, b) => {
    const nameCmp = a.name.localeCompare(b.name);
    if (nameCmp !== 0) return nameCmp;
    return a.version.localeCompare(b.version, undefined, { numeric: true });
  });
}

function summaryCounts(entries) {
  const counts = new Map();
  for (const entry of entries) {
    const license = String(entry.info.licenses ?? "UNKNOWN");
    counts.set(license, (counts.get(license) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function resolveLicenseFile(entry) {
  if (typeof entry.info.path === "string") {
    return findLicenseInDir(entry.info.path);
  }
  return null;
}

function buildNoticeText(entries, displayName, productionOnly, recursive) {
  const summaryLines = summaryCounts(entries).map(([license, count]) => `- ${license}: ${count} package(s)`);

  const componentLines = [];
  for (const entry of entries) {
    const license = String(entry.info.licenses ?? "UNKNOWN");
    componentLines.push(`- **${entry.name}** ${entry.version} — ${license}`);
    const url = repoUrl(entry.info);
    if (url) componentLines.push(`  - ${url}`);
  }

  const byHash = new Map();
  const missing = [];

  for (const entry of entries) {
    const label = `${entry.name} ${entry.version}`;
    const spdx = String(entry.info.licenses ?? "UNKNOWN");
    const filePath = resolveLicenseFile(entry);
    if (!filePath || !existsSync(filePath)) {
      missing.push({ label, spdx });
      continue;
    }

    const text = readFileSync(filePath, "utf8").replace(/\r\n/g, "\n").trimEnd();
    const hash = hashContent(text);
    let group = byHash.get(hash);
    if (!group) {
      group = { spdx, text, packages: [] };
      byHash.set(hash, group);
    }
    group.packages.push(label);
  }

  const licenseBlocks = [...byHash.values()]
    .map((group) => ({
      ...group,
      packages: [...group.packages].sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" })
      ),
    }))
    .sort(
      (a, b) =>
        a.spdx.localeCompare(b.spdx) ||
        a.packages[0].localeCompare(b.packages[0], undefined, { numeric: true, sensitivity: "base" })
    )
    .map(
      (group) =>
        `### ${group.spdx}\n\n**Used by:**\n\n${group.packages
          .map((pkg) => `- ${pkg}`)
          .join("\n")}\n\n\`\`\`\n${group.text}\n\`\`\`\n`
    );

  for (const item of missing) {
    licenseBlocks.push(
      `### ${item.label} — ${item.spdx}\n\n_(No LICENSE file found under this package in node_modules; verify upstream.)_\n`
    );
  }

  const scopeNote = [
    productionOnly ? "package.json `dependencies` only" : "`dependencies` + `devDependencies`",
    recursive ? "transitive dependencies included (`--recursive`)" : "direct dependencies only by default",
  ].join("; ");

  return [
    "# Third-party notices",
    "",
    `This file was generated for \`${displayName}\` (${scopeNote}).`,
    "Regenerate: \`npm run notice\` — \`-- --production\` limits output to production dependencies, \`-- --recursive\` includes transitive dependencies.",
    "Scope constraint: exclude workspace-local/internal dependencies resolved via \`workspace:\` or \`file:\`; keep output sorted deterministically by package name and license section.",
    "",
    "## Summary",
    "",
    ...summaryLines,
    "",
    "## Components",
    "",
    ...componentLines,
    "",
    "## License texts",
    "",
    ...licenseBlocks,
  ].join("\n");
}

function findWorkspaceRoot(startDir) {
  let current = path.resolve(startDir);
  while (true) {
    if (existsSync(path.join(current, "pnpm-lock.yaml")) || existsSync(path.join(current, "package-lock.json"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function resolveExcludedNames(pkgJson, extraExcludedPackageNames) {
  return new Set([pkgJson.name, ...workspaceLocalDependencyNames(pkgJson), ...extraExcludedPackageNames]);
}

async function buildEntriesFromLockfile({
  workspaceRoot,
  packageRoots,
  productionOnly,
  recursive,
  excludedNames,
  excludePlatformSpecificPackages,
}) {
  const lockfile = await loadLockfile(workspaceRoot);
  const packages = new Map();
  for (const pkgRoot of packageRoots) {
    for (const item of collectLockfilePackages({
      lockfile,
      importerKey: importerKeyFor(pkgRoot, workspaceRoot),
      pkgRoot,
      workspaceRoot,
      productionOnly,
      recursive,
      excludePlatformSpecificPackages,
    })) {
      if (item.resolved) packages.set(`${item.name}@${item.version}`, item);
    }
  }
  const entries = [];

  for (const { name, version, resolved } of packages.values()) {
    if (!name || excludedNames.has(name) || resolved.private) continue;

    entries.push({
      name,
      version,
      info: {
        licenses: licenseLabel(resolved.license),
        path: resolved.dir,
        repository: resolved.repository,
        homepage: typeof resolved.homepage === "string" ? resolved.homepage : undefined,
      },
    });
  }

  return entries.sort(
    (a, b) =>
      a.name.localeCompare(b.name) ||
      a.version.localeCompare(b.version, undefined, { numeric: true, sensitivity: "base" })
  );
}

function readTextIfExists(filePath) {
  try {
    return readFileSync(filePath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

function writeTextIfChanged(filePath, text) {
  if (readTextIfExists(filePath) === text) {
    return false;
  }
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, text, "utf8");
  return true;
}

function runOxfmtStdin(command, args, cwd, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk) => stderrChunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve(Buffer.concat(stdoutChunks).toString("utf8"));
      } else {
        const stderr = Buffer.concat(stderrChunks).toString("utf8").trim();
        reject(new Error(`oxfmt exited with code ${code}${stderr ? `: ${stderr}` : ""}`));
      }
    });
    child.stdin.end(input, "utf8");
  });
}

function loadOxfmtOptions(workspaceRoot) {
  const configPath = path.join(workspaceRoot, ".oxfmtrc.json");
  if (!existsSync(configPath)) return {};
  try {
    const raw = readJson(configPath);
    const { $schema: _schema, ignorePatterns: _ignorePatterns, ...options } = raw;
    return options;
  } catch {
    return {};
  }
}

async function formatNoticeTextWithOxfmt(noticeText, noticePath, workspaceRoot) {
  const resolvedNoticePath = path.resolve(noticePath);
  try {
    const { format } = await import("oxfmt");
    if (typeof format === "function") {
      const result = await format(resolvedNoticePath, noticeText, loadOxfmtOptions(workspaceRoot));
      if (!result.errors?.length && typeof result.code === "string") {
        return result.code;
      }
    }
  } catch {
    // Fall back to direct binary or pnpm exec when oxfmt cannot be imported in-process.
  }

  const oxfmtEntry = path.join(workspaceRoot, "node_modules", "oxfmt", "bin", "oxfmt");
  if (existsSync(oxfmtEntry)) {
    return runOxfmtStdin(
      process.execPath,
      [oxfmtEntry, "--stdin-filepath", resolvedNoticePath],
      workspaceRoot,
      noticeText,
    );
  }
  writeTextIfChanged(noticePath, noticeText);
  execFileSync("pnpm", ["exec", "oxfmt", resolvedNoticePath], {
    cwd: workspaceRoot,
    stdio: "inherit",
  });
  return readFileSync(noticePath, "utf8");
}

export async function generateNotice({
  pkgRoot,
  additionalPackageRoots = [],
  extraExcludedPackageNames = [],
  excludePlatformSpecificPackages = false,
  extraNoticePaths = [],
  productionOnly: productionOnlyOption,
  recursive: recursiveOption,
}) {
  const productionOnly = productionOnlyOption ?? process.argv.includes("--production");
  const recursive = recursiveOption ?? process.argv.includes("--recursive");
  const pkgJson = readJson(path.join(pkgRoot, "package.json"));
  const displayName = pkgJson.name ?? "package";
  const excludedNames = resolveExcludedNames(pkgJson, extraExcludedPackageNames);
  const workspaceRoot = findWorkspaceRoot(pkgRoot) ?? pkgRoot;

  try {
    const entries = await buildEntriesFromLockfile({
      workspaceRoot,
      packageRoots: [pkgRoot, ...additionalPackageRoots],
      productionOnly,
      recursive,
      excludedNames,
      excludePlatformSpecificPackages,
    });
    const noticeText = buildNoticeText(entries, displayName, productionOnly, recursive);

    const noticePath = path.join(pkgRoot, "NOTICE.md");
    const finalText = await formatNoticeTextWithOxfmt(noticeText, noticePath, workspaceRoot);

    const noticeChanged = writeTextIfChanged(noticePath, finalText);
    let extraChanged = false;
    for (const extraPath of extraNoticePaths) {
      if (writeTextIfChanged(extraPath, finalText)) {
        extraChanged = true;
      }
    }

    if (noticeChanged || extraChanged) {
      console.log(`Wrote NOTICE.md (${entries.length} packages)`);
    } else {
      console.log(`NOTICE.md up to date (${entries.length} packages)`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    console.error(`Failed to generate NOTICE.md for ${displayName}`);
    console.error(message);
    process.exitCode = 1;
  }
}
