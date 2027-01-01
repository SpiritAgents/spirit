#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  createWorkspacePackageIndex,
  developmentBuildClosure,
  developmentPackageBuildOrder,
  developmentWatchPackageNames,
} from "./dev-reload-graph.mjs";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(desktopRoot, "..", "..");
const SPIRIT_SCOPE = "@spiritagent/";
const DEFAULT_CONCURRENCY = Math.max(2, Math.min(8, os.availableParallelism()));

export function developmentReloadSignalPath(desktopRoot) {
  return path.join(desktopRoot, ".turbo", "dev-runtime-reload.json");
}

export function isUiLocaleSource(repoRoot, file) {
  const relative = path.relative(repoRoot, file).split(path.sep).join("/");
  return /^packages\/i18n\/src\/locales\/[^/]+\.json$/u.test(relative);
}

export function isIgnoredPackageWatchPath(relativeFile) {
  const file = relativeFile.toString().split(path.sep).join("/");
  if (!file) return true;
  if (
    /(?:^|\/)(?:dist|node_modules|\.turbo|\.git|coverage|test|tests|__tests__)(?:\/|$)/u.test(file)
  ) {
    return true;
  }
  return /(?:\.tsbuildinfo|\.log|\.map|\.DS_Store|\.(?:test|spec)\.[cm]?[jt]sx?)$/u.test(file);
}

/**
 * Build an in-scope workspace dependency map matching `developmentPackageBuildOrder`.
 * `@spiritagent/extensions` additionally depends on every extension package whose
 * built `dist/extension` output it assembles.
 */
export function buildPackageDependencyMap(root, packageNames, packageIndex) {
  const nameSet = new Set(packageNames);
  const extensionsRoot = path.resolve(root, "extensions");
  if (nameSet.size === 0) return new Map();
  const index = packageIndex ?? createWorkspacePackageIndex(root);
  const extensionPackages = [];
  const dirByName = new Map();

  for (const name of nameSet) {
    const dir = path.resolve(index.directory(name));
    dirByName.set(name, dir);
    const rel = path.relative(extensionsRoot, dir);
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      extensionPackages.push(name);
    }
  }

  const dependencies = new Map();
  for (const name of nameSet) {
    const deps = new Set();
    const manifestPath = path.join(dirByName.get(name), "package.json");
    if (fs.existsSync(manifestPath)) {
      const manifest = index.readManifest(name);
      for (const dep of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies })) {
        if (dep !== name && dep.startsWith(SPIRIT_SCOPE) && nameSet.has(dep)) {
          deps.add(dep);
        }
      }
    }
    if (name === "@spiritagent/extensions") {
      for (const extPkg of extensionPackages) {
        if (extPkg !== name) deps.add(extPkg);
      }
    }
    dependencies.set(name, deps);
  }
  return dependencies;
}

function normalizeDependenciesForBatch(batch, dependencies) {
  const batchSet = new Set(batch);
  const lookup =
    dependencies instanceof Map ? dependencies : new Map(Object.entries(dependencies ?? {}));
  const normalized = new Map();
  // Preserve transitive edges through omitted intermediates (e.g. C -> B -> A when only A and C are in batch).
  for (const name of batch) {
    const reachableInBatch = new Set();
    const visited = new Set([name]);
    const stack = [...(lookup.get(name) ?? [])];
    while (stack.length > 0) {
      const dep = stack.pop();
      if (!dep || visited.has(dep)) continue;
      visited.add(dep);
      if (batchSet.has(dep)) {
        reachableInBatch.add(dep);
      }
      const upstream = lookup.get(dep);
      if (upstream) {
        for (const nextDep of upstream) {
          if (!visited.has(nextDep)) stack.push(nextDep);
        }
      }
    }
    normalized.set(name, reachableInBatch);
  }
  return normalized;
}

/**
 * Partition `batch` into topological parallel waves in deterministic `batch` order.
 * If a dependency cycle prevents further Kahn progress, remaining nodes are appended
 * sequentially in `batch` order so execution always terminates.
 */
export function computeTopologicalWaves(batch, dependencies) {
  if (batch.length === 0) return [];
  const depsByPkg = normalizeDependenciesForBatch(batch, dependencies);
  const inDegree = new Map();
  const dependants = new Map(batch.map((name) => [name, []]));

  for (const name of batch) {
    const deps = depsByPkg.get(name);
    inDegree.set(name, deps.size);
    for (const dep of deps) {
      dependants.get(dep).push(name);
    }
  }

  const waves = [];
  const scheduled = new Set();
  let frontier = batch.filter((name) => inDegree.get(name) === 0);

  while (frontier.length > 0) {
    waves.push(frontier);
    const nextReady = new Set();
    for (const name of frontier) {
      scheduled.add(name);
      for (const dependant of dependants.get(name)) {
        const nextDegree = inDegree.get(dependant) - 1;
        inDegree.set(dependant, nextDegree);
        if (nextDegree === 0) {
          nextReady.add(dependant);
        }
      }
    }
    frontier = batch.filter((name) => nextReady.has(name));
  }

  for (const name of batch) {
    if (!scheduled.has(name)) {
      waves.push([name]);
    }
  }
  return waves;
}

/**
 * Schedules affected package builds in dependency order (parallel across independent
 * packages when a dependency map is supplied) and emits one idle notification per settled batch.
 */
export class DevelopmentPackageBuildQueue {
  constructor({
    order,
    dependencies,
    build,
    onIdle,
    onError,
    debounceMs = 120,
    concurrency = DEFAULT_CONCURRENCY,
  }) {
    this.order = order;
    this.orderSet = new Set(order);
    this.dependencies = dependencies;
    this.build = build;
    this.onIdle = onIdle;
    this.onError = onError;
    this.debounceMs = debounceMs;
    this.concurrency = Math.max(1, concurrency);
    this.pending = new Set();
    this.completed = new Set();
    this.timer = undefined;
    this.running = false;
    this.rescheduledDuringRun = false;
    this.closed = false;
  }

  schedule(name) {
    if (this.closed || !this.orderSet.has(name)) return;
    this.pending.add(name);
    if (this.running) {
      this.rescheduledDuringRun = true;
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.drain(), this.debounceMs);
  }

  async #runSequentialBatch(batch) {
    for (const [index, name] of batch.entries()) {
      if (this.closed) return false;
      try {
        await this.build(name);
        this.completed.add(name);
      } catch (error) {
        for (const remaining of batch.slice(index)) this.pending.add(remaining);
        this.onError(error, name);
        return true;
      }
    }
    return false;
  }

  async #runDagBatch(batch) {
    const batchIndex = new Map(batch.map((name, idx) => [name, idx]));
    const depsByPkg = normalizeDependenciesForBatch(batch, this.dependencies);
    const inDegree = new Map();
    const dependants = new Map(batch.map((name) => [name, []]));

    for (const name of batch) {
      const deps = depsByPkg.get(name);
      inDegree.set(name, deps.size);
      for (const dep of deps) {
        dependants.get(dep).push(name);
      }
    }

    const ready = batch.filter((name) => inDegree.get(name) === 0);
    const started = new Set();
    const succeeded = new Set();
    const errors = [];
    const inFlight = new Set();
    let failed = false;

    const insertReady = (name) => {
      const idx = batchIndex.get(name);
      let pos = ready.length;
      while (pos > 0 && batchIndex.get(ready[pos - 1]) > idx) {
        pos -= 1;
      }
      ready.splice(pos, 0, name);
    };

    const launch = (name) => {
      started.add(name);
      const task = Promise.resolve()
        .then(() => this.build(name))
        .then(
          () => {
            succeeded.add(name);
            this.completed.add(name);
            for (const dependant of dependants.get(name)) {
              const nextDegree = inDegree.get(dependant) - 1;
              inDegree.set(dependant, nextDegree);
              if (nextDegree === 0 && !started.has(dependant)) {
                insertReady(dependant);
              }
            }
          },
          (error) => {
            failed = true;
            errors.push([name, error]);
          },
        )
        .finally(() => {
          inFlight.delete(task);
        });
      inFlight.add(task);
    };

    while (!this.closed) {
      if (!failed) {
        while (ready.length > 0 && inFlight.size < this.concurrency) {
          launch(ready.shift());
        }
      }
      if (inFlight.size === 0) {
        if (failed || this.closed || started.size >= batch.length) {
          break;
        }
        // Fallback for cycles: break the deadlock by running the earliest remaining node alone.
        const nextCyclic = batch.find((name) => !started.has(name));
        if (!nextCyclic) break;
        launch(nextCyclic);
      }
      await Promise.race(inFlight);
    }

    if (inFlight.size > 0) {
      await Promise.allSettled(inFlight);
    }

    if (failed) {
      for (const name of batch) {
        if (!succeeded.has(name)) {
          this.pending.add(name);
        }
      }
      for (const [name, error] of errors) {
        this.onError(error, name);
      }
      return true;
    }
    return false;
  }

  async drain() {
    if (this.running || this.closed || this.pending.size === 0) return;
    clearTimeout(this.timer);
    this.running = true;
    let failed = false;
    try {
      while (!this.closed && this.pending.size > 0) {
        this.rescheduledDuringRun = false;
        const batch = this.order.filter((name) => this.pending.has(name));
        this.pending.clear();
        failed = this.dependencies
          ? await this.#runDagBatch(batch)
          : await this.#runSequentialBatch(batch);
        if (failed) break;
      }
    } finally {
      this.running = false;
    }
    if (failed && this.rescheduledDuringRun && !this.closed && this.pending.size > 0) {
      this.rescheduledDuringRun = false;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.drain(), this.debounceMs);
      return;
    }
    if (!failed && !this.closed && this.pending.size === 0) {
      const built = this.order.filter((name) => this.completed.has(name));
      this.completed.clear();
      await this.onIdle(built);
    }
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
  }
}

export function writeDevelopmentReloadSignal(desktopRoot, builtPackages) {
  const signal = developmentReloadSignalPath(desktopRoot);
  fs.mkdirSync(path.dirname(signal), { recursive: true });
  const temporary = `${signal}.${process.pid}.tmp`;
  fs.writeFileSync(
    temporary,
    `${JSON.stringify({ version: 1, builtPackages, writtenAt: Date.now() })}\n`,
  );
  fs.renameSync(temporary, signal);
}

function runPackageBuild(name) {
  return new Promise((resolve, reject) => {
    console.log(`[dev] rebuilding ${name}`);
    const child = spawn("pnpm", ["--filter", name, "run", "build"], {
      cwd: repoRoot,
      env: { ...process.env, SPIRIT_DEV_BUILD: "1" },
      shell: process.platform === "win32",
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${name} build exited with ${signal ?? `code ${code}`}`));
    });
  });
}

function readFileSignature(filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
      return { kind: "missing" };
    }
    return { kind: "unknown" };
  }
  if (stat.isDirectory()) {
    return { kind: "directory" };
  }
  return {
    kind: "file",
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    ino: stat.ino,
  };
}

function sameFileSignature(a, b) {
  return (
    a?.kind === "file" &&
    b?.kind === "file" &&
    a.mtimeMs === b.mtimeMs &&
    a.size === b.size &&
    a.ino === b.ino
  );
}

/**
 * macOS FSEvents emits "change" notifications on metadata-only updates such as atime
 * when a build executes or reads a watched file (e.g. scripts/product/generate-content.mjs).
 * Track each watched file's mtime/size/inode so only real edits or additions/deletions rebuild.
 */
export class WatchedFileTracker {
  constructor({ ignore = () => false } = {}) {
    this.ignore = ignore;
    this.signatures = new Map();
  }

  seedFile(filePath) {
    const signature = readFileSignature(filePath);
    if (signature.kind === "file") {
      this.signatures.set(filePath, signature);
    }
  }

  seedDirectory(rootDir, currentDir = rootDir) {
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const absolute = path.join(currentDir, entry.name);
      if (this.ignore(absolute, rootDir)) continue;
      if (entry.isDirectory()) {
        this.seedDirectory(rootDir, absolute);
      } else if (entry.isFile()) {
        this.seedFile(absolute);
      }
    }
  }

  recordChange(filePath, rootDir = path.dirname(filePath)) {
    const signature = readFileSignature(filePath);
    if (signature.kind === "unknown") {
      return true;
    }
    if (signature.kind === "missing") {
      let removed = this.signatures.delete(filePath);
      const prefix = `${filePath}${path.sep}`;
      for (const tracked of this.signatures.keys()) {
        if (tracked.startsWith(prefix)) {
          this.signatures.delete(tracked);
          removed = true;
        }
      }
      return removed;
    }
    if (signature.kind === "directory") {
      return this.#syncDirectory(filePath, rootDir);
    }
    const previous = this.signatures.get(filePath);
    if (sameFileSignature(previous, signature)) {
      return false;
    }
    this.signatures.set(filePath, signature);
    return true;
  }

  #syncDirectory(directory, rootDir) {
    let changed = false;
    const seen = new Set();
    const walk = (dir) => {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const absolute = path.join(dir, entry.name);
        if (this.ignore(absolute, rootDir)) continue;
        if (entry.isDirectory()) {
          walk(absolute);
        } else if (entry.isFile()) {
          seen.add(absolute);
          const signature = readFileSignature(absolute);
          if (signature.kind !== "file") continue;
          const previous = this.signatures.get(absolute);
          if (!sameFileSignature(previous, signature)) {
            this.signatures.set(absolute, signature);
            changed = true;
          }
        }
      }
    };
    walk(directory);
    const prefix = `${directory}${path.sep}`;
    for (const tracked of this.signatures.keys()) {
      if (tracked.startsWith(prefix) && !seen.has(tracked)) {
        this.signatures.delete(tracked);
        changed = true;
      }
    }
    return changed;
  }
}

function main() {
  const index = createWorkspacePackageIndex(repoRoot);
  const names = developmentWatchPackageNames(repoRoot, index);
  const order = developmentPackageBuildOrder(repoRoot, index);
  const dependencies = buildPackageDependencyMap(repoRoot, order, index);
  const queue = new DevelopmentPackageBuildQueue({
    order,
    dependencies,
    build: runPackageBuild,
    onIdle: async (built) => {
      if (built.length === 0) return;
      writeDevelopmentReloadSignal(desktopRoot, built);
      console.log(`[dev] runtime build settled: ${built.join(", ")}`);
    },
    onError: (error, name) => {
      console.error(`[dev] ${name} build failed; keeping the current Electron runtime`, error);
    },
  });
  const isIgnored = (absolute, rootDir) =>
    isIgnoredPackageWatchPath(path.relative(rootDir, absolute)) ||
    isUiLocaleSource(repoRoot, absolute);
  const tracker = new WatchedFileTracker({ ignore: isIgnored });
  const watchers = [];

  for (const name of names) {
    const packageRoot = index.directory(name);
    tracker.seedDirectory(packageRoot);
    const watcher = fs.watch(packageRoot, { recursive: true }, (_event, file) => {
      if (!file) return;
      const absolute = path.join(packageRoot, file.toString());
      if (isIgnored(absolute, packageRoot)) return;
      if (!tracker.recordChange(absolute, packageRoot)) return;
      for (const affected of developmentBuildClosure([name], repoRoot)) queue.schedule(affected);
    });
    watchers.push(watcher);
  }

  const globalInputs = [
    { file: path.join(repoRoot, "product.json"), packages: names },
    {
      file: path.join(repoRoot, "scripts", "product", "generate-content.mjs"),
      packages: ["@spiritagent/extensions"],
    },
  ];
  for (const input of globalInputs) {
    tracker.seedFile(input.file);
    const base = path.basename(input.file);
    const watcher = fs.watch(path.dirname(input.file), (_event, filename) => {
      if (filename && filename.toString() !== base) return;
      if (!tracker.recordChange(input.file)) return;
      for (const name of developmentBuildClosure(input.packages, repoRoot)) queue.schedule(name);
    });
    watchers.push(watcher);
  }

  console.log(`[dev] watching ${names.length} runtime and extension packages`);

  function close() {
    queue.close();
    for (const watcher of watchers) watcher.close();
  }
  process.once("SIGINT", () => close());
  process.once("SIGTERM", () => close());
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
