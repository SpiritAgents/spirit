import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type {
  NestedAgentsNotification,
  NestedAgentsToolCallInput,
  NestedAgentsTrackerPort,
} from "@spiritagent/agent-core";
import {
  createPermissionConfigLoader,
  evaluateReadFilePermission,
  type PermissionConfigLoadResult,
} from "@spiritagent/permissions";
import { tokenizeSimpleCommand } from "@spiritagent/permissions/shell-canonicalize";
import { splitShellCommandLine } from "@spiritagent/permissions/shell-split";

import { stablePathId, WORKSPACE_RULE_FILE_NAME } from "./storage.js";

const LS_CHILD_SKIP_DIRS = new Set([".git", "node_modules"]);
const TOOLCHAIN_BIN_DIR_NAMES = new Set(["bin", "sbin", ".bin"]);
const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//iu;
const GLOB_META_RE = /[*?[\]{}!]/u;
const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/u;
const MAX_FS_CONCURRENCY = 16;
const AGENTS_FILE_CACHE_MAX = 512;
// Guard against same-tick overwrites on coarse filesystem mtime clocks (e.g. ext4 ~4ms, Windows ~15.6ms).
const RACY_STAT_MARGIN_MS = 25;

interface CachedAgentsFileEntry {
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  cachedAtMs: number;
  canonicalKey: string;
  displayPath: string;
  sha256: string;
}

async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  const results = Array.from<R>({ length: items.length });
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= items.length) {
          break;
        }
        results[index] = await fn(items[index]!, index);
      }
    }),
  );
  return results;
}

export interface SystemInjectedAgentsRule {
  path: string;
  content: string;
}

export interface CreateNestedAgentsTrackerOptions {
  workspaceRoot: string;
  spiritDataDir?: string;
  /** Returns currently-enabled AGENTS.md rules present in the system prompt. */
  getSystemInjectedAgentsRules?: () => readonly SystemInjectedAgentsRule[];
  /** Returns paths of AGENTS.md rules explicitly disabled by the user (e.g. Settings > Rules). */
  getDisabledAgentsPaths?: () => readonly string[];
  /** Optional override for read_file deny checks (defaults to permission.read_file rules in spiritDataDir). */
  isPathDenied?: (canonicalPath: string) => boolean;
}

export interface DiscoveredAgentsFile {
  canonicalKey: string;
  displayPath: string;
  sha256: string;
}

function normalizeSlash(filePath: string): string {
  return filePath.replace(/\\/gu, "/");
}

function sha256Hex(content: Buffer | string): string {
  return createHash("sha256").update(content).digest("hex");
}

function isAgentsFilePath(filePath: string): boolean {
  const base = path.basename(filePath);
  if (process.platform === "win32" || process.platform === "darwin") {
    return base.toLowerCase() === WORKSPACE_RULE_FILE_NAME.toLowerCase();
  }
  return base === WORKSPACE_RULE_FILE_NAME;
}

async function canonicalPathKey(filePath: string): Promise<string> {
  return stablePathId(filePath);
}

async function resolveCanonicalPathKey(
  filePath: string,
): Promise<{ key: string; resolved: boolean }> {
  const absolute = path.isAbsolute(filePath) ? filePath : path.resolve(filePath);
  try {
    return { key: normalizeSlash(await realpath(absolute)), resolved: true };
  } catch {
    return { key: normalizeSlash(absolute), resolved: false };
  }
}

async function tryStat(targetPath: string) {
  try {
    return await stat(targetPath);
  } catch {
    return undefined;
  }
}

async function tryBigIntStat(targetPath: string): Promise<BigIntStats | undefined> {
  try {
    return await stat(targetPath, { bigint: true });
  } catch {
    return undefined;
  }
}

function isAgentsFileCacheHit(cached: CachedAgentsFileEntry, st: BigIntStats): boolean {
  if (
    cached.dev !== st.dev ||
    cached.ino !== st.ino ||
    cached.size !== st.size ||
    cached.mtimeNs !== st.mtimeNs ||
    cached.ctimeNs !== st.ctimeNs
  ) {
    return false;
  }
  const mtimeMs = Number(st.mtimeNs / 1_000_000n);
  return cached.cachedAtMs - mtimeMs >= RACY_STAT_MARGIN_MS;
}

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= maxSize) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
  cache.set(key, value);
}

async function readAgentsFileAt(
  filePath: string,
  isDenied: (canonicalPath: string) => boolean,
  fileCache: Map<string, CachedAgentsFileEntry>,
): Promise<DiscoveredAgentsFile | undefined> {
  const resolved = path.resolve(filePath);
  const readStartedAtMs = Date.now();
  const st = await tryBigIntStat(resolved);
  if (!st || !st.isFile()) {
    fileCache.delete(resolved);
    return undefined;
  }

  const cached = fileCache.get(resolved);
  if (cached && isAgentsFileCacheHit(cached, st)) {
    // Re-verify canonical path on hits so symlinked parent renames or hardlink retargets
    // cannot bypass permission.read_file deny rules or mis-key contextSeen/disabledKeys.
    const currentCanonicalKey = await canonicalPathKey(resolved);
    if (currentCanonicalKey === cached.canonicalKey) {
      if (isDenied(currentCanonicalKey)) {
        return undefined;
      }
      return {
        canonicalKey: currentCanonicalKey,
        displayPath: cached.displayPath,
        sha256: cached.sha256,
      };
    }
  }

  const canonicalKey = await canonicalPathKey(resolved);
  if (isDenied(canonicalKey)) {
    return undefined;
  }

  let bytes: Buffer;
  try {
    bytes = await readFile(resolved);
  } catch {
    fileCache.delete(resolved);
    return undefined;
  }

  const sha256 = sha256Hex(bytes);
  setBoundedCache(
    fileCache,
    resolved,
    {
      dev: st.dev,
      ino: st.ino,
      size: st.size,
      mtimeNs: st.mtimeNs,
      ctimeNs: st.ctimeNs,
      cachedAtMs: readStartedAtMs,
      canonicalKey,
      displayPath: resolved,
      sha256,
    },
    AGENTS_FILE_CACHE_MAX,
  );

  return {
    canonicalKey,
    displayPath: resolved,
    sha256,
  };
}

// Ancestor rules outside the workspace also apply, closest first.
function collectAncestorAgentsCandidatePaths(startDir: string, visitedDirs: Set<string>): string[] {
  const candidates: string[] = [];
  let current = path.resolve(startDir);

  while (true) {
    const dirKey = normalizeSlash(current);
    if (visitedDirs.has(dirKey)) {
      break;
    }
    visitedDirs.add(dirKey);
    candidates.push(path.join(current, WORKSPACE_RULE_FILE_NAME));

    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return candidates;
}

async function scanDirectChildSubdirsForAgentsFiles(
  dir: string,
  isDenied: (canonicalPath: string) => boolean,
  fileCache: Map<string, CachedAgentsFileEntry>,
): Promise<DiscoveredAgentsFile[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const candidates: { name: string; needsStat: boolean }[] = [];
  for (const entry of entries) {
    if (LS_CHILD_SKIP_DIRS.has(entry.name)) {
      continue;
    }
    if (entry.isDirectory()) {
      candidates.push({ name: entry.name, needsStat: false });
    } else if (
      entry.isFile() ||
      entry.isFIFO() ||
      entry.isSocket() ||
      entry.isCharacterDevice() ||
      entry.isBlockDevice()
    ) {
      continue;
    } else {
      // Symlinks or unknown d_type require stat to confirm whether the target is a directory.
      candidates.push({ name: entry.name, needsStat: true });
    }
  }

  candidates.sort((left, right) => left.name.localeCompare(right.name));

  const results = await mapConcurrent(candidates, MAX_FS_CONCURRENCY, async (candidate) => {
    const childDir = path.join(dir, candidate.name);
    if (candidate.needsStat) {
      const childStat = await tryStat(childDir);
      if (!childStat || !childStat.isDirectory()) {
        return undefined;
      }
    }
    return readAgentsFileAt(path.join(childDir, WORKSPACE_RULE_FILE_NAME), isDenied, fileCache);
  });

  const found: DiscoveredAgentsFile[] = [];
  for (const file of results) {
    if (file) {
      found.push(file);
    }
  }
  return found;
}

/** Extract leading static directory segments from a glob pattern (before the first wildcard). */
export function extractStaticPrefixFromGlob(pattern: string): string | undefined {
  const normalized = pattern
    .trim()
    .replace(/\\/gu, "/")
    .replace(/^\.\/+/u, "");
  if (!normalized || normalized.startsWith("!")) {
    return undefined;
  }

  const segments = normalized.split("/");
  const staticSegments: string[] = [];
  for (const segment of segments) {
    if (!segment) {
      continue;
    }
    if (GLOB_META_RE.test(segment)) {
      break;
    }
    staticSegments.push(segment);
  }

  if (staticSegments.length === 0) {
    return undefined;
  }

  return staticSegments.join("/");
}

function parseGlobMatchedRelativePaths(rawOutput: string): string[] {
  const trimmedAll = rawOutput.trim();
  if (!trimmedAll.startsWith("{") || !trimmedAll.endsWith("}")) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(trimmedAll);
    const record = asRecord(parsed);
    if (record && Array.isArray(record.matches)) {
      return record.matches.filter(
        (entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
      );
    }
  } catch {
    return [];
  }
  return [];
}

function parseGrepMatchedRelativePaths(rawOutput: string): string[] {
  const trimmedAll = rawOutput.trim();
  if (!trimmedAll.startsWith("{") || !trimmedAll.endsWith("}")) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(trimmedAll);
    const record = asRecord(parsed);
    if (!record) {
      return [];
    }
    const candidates = new Set<string>();
    if (Array.isArray(record.files)) {
      for (const entry of record.files) {
        if (typeof entry === "string" && entry.trim()) {
          candidates.add(entry.trim());
        }
      }
      return [...candidates];
    }
    if (Array.isArray(record.counts)) {
      for (const entry of record.counts) {
        const item = asRecord(entry);
        const file = readStringField(item, "file");
        if (file) {
          candidates.add(file);
        }
      }
      return [...candidates];
    }
    if (Array.isArray(record.matches)) {
      for (const entry of record.matches) {
        const item = asRecord(entry);
        const file = readStringField(item, "file");
        if (file) {
          candidates.add(file);
        }
      }
      return [...candidates];
    }
  } catch {
    return [];
  }
  return [];
}

function expandHomeDir(token: string): string {
  if (token === "~") {
    return os.homedir();
  }
  if (token.startsWith("~/") || token.startsWith("~\\")) {
    return path.join(os.homedir(), token.slice(2));
  }
  return token;
}

function hasPathLikeSyntax(rawToken: string): boolean {
  return (
    rawToken.includes("/") ||
    rawToken.includes("\\") ||
    rawToken === "." ||
    rawToken === ".." ||
    rawToken === "~"
  );
}

async function resolveCandidateToDirectory(
  rawToken: string,
  currentCwd: string | undefined,
): Promise<string | undefined> {
  const trimmed = rawToken.trim();
  if (!trimmed || URL_SCHEME_RE.test(trimmed)) {
    return undefined;
  }

  const expanded = expandHomeDir(trimmed);
  if (!path.isAbsolute(expanded) && currentCwd === undefined) {
    return undefined;
  }
  const resolved = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(currentCwd!, expanded);

  const existing = await tryStat(resolved);
  if (existing) {
    return existing.isDirectory() ? resolved : path.dirname(resolved);
  }

  // Require a filesystem anchor for missing paths to avoid matching MIME types and Git refs.
  if (!hasPathLikeSyntax(trimmed)) {
    return undefined;
  }

  if (path.isAbsolute(expanded)) {
    const parent = path.dirname(resolved);
    const parentStat = await tryStat(parent);
    return parentStat?.isDirectory() ? parent : undefined;
  }

  const firstSegment = expanded.replace(/\\/gu, "/").split("/")[0];
  if (!firstSegment || firstSegment === "." || firstSegment === "..") {
    const parent = path.dirname(resolved);
    const parentStat = await tryStat(parent);
    return parentStat?.isDirectory() ? parent : undefined;
  }
  const anchor = path.resolve(currentCwd!, firstSegment);
  const anchorStat = await tryStat(anchor);
  if (!anchorStat) {
    return undefined;
  }

  let cursor = path.dirname(resolved);
  while (true) {
    const st = await tryStat(cursor);
    if (st?.isDirectory()) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return undefined;
    }
    cursor = parent;
  }
}

/** Follow directory changes across shell segments when resolving command paths. */
export async function extractDirectoriesFromShellCommand(
  command: string,
  workspaceRoot: string,
): Promise<string[]> {
  const split = splitShellCommandLine(command);
  if (!split.ok) {
    return [];
  }

  let currentCwd: string | undefined = path.resolve(workspaceRoot);
  const directories: string[] = [];
  const seenDirs = new Set<string>();

  const pushDir = (dir: string): void => {
    const key = normalizeSlash(path.resolve(dir));
    if (!seenDirs.has(key)) {
      seenDirs.add(key);
      directories.push(path.resolve(dir));
    }
  };

  for (const segment of split.segments) {
    const tokenized = tokenizeSimpleCommand(segment);
    if (!tokenized.ok) {
      // The segment may have changed directories. Only absolute paths are reliable now.
      currentCwd = undefined;
      continue;
    }

    const segmentCwd: string | undefined = currentCwd;
    const words = tokenized.words.map((word) => word.value);
    let idx = 0;
    while (idx < words.length && ENV_ASSIGNMENT_RE.test(words[idx]!)) {
      idx += 1;
    }

    if (idx < words.length) {
      const cmd = words[idx]!;
      const args = words.slice(idx + 1);
      const cmdLower = cmd.toLowerCase();

      if (cmdLower === "cd" || cmdLower === "pushd" || cmdLower === "set-location") {
        let targetArg: string | undefined;
        let afterDoubleDash = false;
        for (const arg of args) {
          if (!afterDoubleDash && arg === "--") {
            afterDoubleDash = true;
            continue;
          }
          if (!afterDoubleDash && arg !== "-" && arg.startsWith("-")) {
            continue;
          }
          targetArg = arg;
          break;
        }
        if (targetArg === undefined) {
          currentCwd = os.homedir();
          pushDir(currentCwd);
        } else if (targetArg === "-") {
          currentCwd = undefined;
        } else {
          const expanded = expandHomeDir(targetArg);
          if (!path.isAbsolute(expanded) && segmentCwd === undefined) {
            currentCwd = undefined;
          } else {
            const resolved: string = path.isAbsolute(expanded)
              ? path.resolve(expanded)
              : path.resolve(segmentCwd!, expanded);
            const st = await tryStat(resolved);
            if (st?.isDirectory()) {
              currentCwd = resolved;
              pushDir(resolved);
            } else if (tokenized.words.some((word) => word.isDynamic)) {
              currentCwd = undefined;
            }
          }
        }
      } else {
        if (hasPathLikeSyntax(cmd)) {
          const cmdDir = await resolveCandidateToDirectory(cmd, segmentCwd);
          // Running a toolchain binary must not load rules from its installation tree.
          if (cmdDir && !TOOLCHAIN_BIN_DIR_NAMES.has(path.basename(cmdDir).toLowerCase())) {
            pushDir(cmdDir);
          }
        }

        const candidates: string[] = [];
        for (const arg of args) {
          if (!arg) {
            continue;
          }

          let candidate = arg;
          if (arg.startsWith("-")) {
            const eqIndex = arg.indexOf("=");
            if (eqIndex < 0 || eqIndex === arg.length - 1) {
              continue;
            }
            candidate = arg.slice(eqIndex + 1);
          }

          candidates.push(candidate);
        }

        if (candidates.length > 0) {
          // Arguments share a cwd within a segment. Keep encounter order for sibling rules.
          const resolveArg = (arg: string) => resolveCandidateToDirectory(arg, segmentCwd);
          const dirs =
            candidates.length === 1
              ? [await resolveArg(candidates[0]!)]
              : await mapConcurrent(candidates, MAX_FS_CONCURRENCY, resolveArg);
          for (const dir of dirs) {
            if (dir) {
              pushDir(dir);
            }
          }
        }
      }
    }

    // Shells open redirections before executing a directory change.
    for (const target of tokenized.redirectionTargets) {
      const dir = await resolveCandidateToDirectory(target.value, segmentCwd);
      if (dir) {
        pushDir(dir);
      }
    }
  }

  return directories;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readStringField(
  record: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = record?.[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function resolveUserPath(workspaceRoot: string, inputPath: string): string | undefined {
  const trimmed = inputPath.trim();
  if (!trimmed || URL_SCHEME_RE.test(trimmed)) {
    return undefined;
  }
  const expanded = expandHomeDir(trimmed);
  return path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(workspaceRoot, expanded);
}

async function resolveTargetToExistingDirectory(targetPath: string): Promise<string | undefined> {
  const st = await tryStat(targetPath);
  if (st) {
    return st.isDirectory() ? targetPath : path.dirname(targetPath);
  }
  let cursor = path.dirname(targetPath);
  while (true) {
    const parentStat = await tryStat(cursor);
    if (parentStat?.isDirectory()) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return undefined;
    }
    cursor = parent;
  }
}

export function createNestedAgentsTracker(
  options: CreateNestedAgentsTrackerOptions,
): NestedAgentsTrackerPort {
  const workspaceRoot = path.resolve(options.workspaceRoot);
  const permissionConfigLoader: (() => PermissionConfigLoadResult) | undefined =
    options.isPathDenied === undefined && options.spiritDataDir
      ? createPermissionConfigLoader(path.resolve(options.spiritDataDir))
      : undefined;

  const isDenied = (canonicalPath: string): boolean => {
    if (options.isPathDenied) {
      return options.isPathDenied(canonicalPath);
    }
    if (!permissionConfigLoader) {
      return false;
    }
    const { config } = permissionConfigLoader();
    const evaluation = evaluateReadFilePermission(canonicalPath, config.read_file ?? {}, {
      workspaceRoot,
    });
    return evaluation.verdict === "deny";
  };

  // Track the last content hash seen for each canonical path until compaction.
  const contextSeen = new Map<string, string>();
  const agentsFileCache = new Map<string, CachedAgentsFileEntry>();

  interface CachedSystemRuleEntry {
    path: string;
    content: string;
    valid: boolean;
    key: string;
    resolved: boolean;
    sha256: string;
  }

  interface CachedDisabledPathEntry {
    rawPath: string;
    valid: boolean;
    key: string;
    resolved: boolean;
  }

  let cachedSystemRulesEntries: CachedSystemRuleEntry[] | undefined;
  let cachedSystemBaseline: Map<string, string> | undefined;
  let cachedDisabledPathEntries: CachedDisabledPathEntry[] | undefined;
  let cachedDisabledKeys: Set<string> | undefined;

  async function computeSystemBaseline(): Promise<Map<string, string>> {
    const rules = options.getSystemInjectedAgentsRules?.() ?? [];
    if (
      cachedSystemBaseline !== undefined &&
      cachedSystemRulesEntries !== undefined &&
      cachedSystemRulesEntries.length === rules.length
    ) {
      let unchanged = true;
      for (let i = 0; i < rules.length; i += 1) {
        const prev = cachedSystemRulesEntries[i]!;
        const curr = rules[i]!;
        if (prev.path !== curr.path || prev.content !== curr.content) {
          unchanged = false;
          break;
        }
      }
      if (unchanged) {
        const unresolved = cachedSystemRulesEntries.filter(
          (entry) => entry.valid && !entry.resolved,
        );
        if (unresolved.length === 0) {
          return cachedSystemBaseline;
        }
        const rechecked = await Promise.all(
          unresolved.map((entry) => resolveCanonicalPathKey(entry.path)),
        );
        let upgraded = false;
        for (let i = 0; i < unresolved.length; i += 1) {
          const entry = unresolved[i]!;
          const result = rechecked[i]!;
          if (result.resolved) {
            entry.key = result.key;
            entry.resolved = true;
            upgraded = true;
          }
        }
        if (!upgraded) {
          return cachedSystemBaseline;
        }
        const rebuilt = new Map<string, string>();
        for (const entry of cachedSystemRulesEntries) {
          if (entry.valid) {
            rebuilt.set(entry.key, entry.sha256);
          }
        }
        cachedSystemBaseline = rebuilt;
        return rebuilt;
      }
    }

    const entries: CachedSystemRuleEntry[] = [];
    const validIndices: number[] = [];
    for (let i = 0; i < rules.length; i += 1) {
      const rule = rules[i]!;
      const valid = Boolean(rule.path) && isAgentsFilePath(rule.path);
      entries.push({
        path: rule.path,
        content: rule.content,
        valid,
        key: "",
        resolved: false,
        sha256: valid ? sha256Hex(Buffer.from(rule.content, "utf8")) : "",
      });
      if (valid) {
        validIndices.push(i);
      }
    }

    const resolvedKeys = await Promise.all(
      validIndices.map((idx) => resolveCanonicalPathKey(entries[idx]!.path)),
    );
    const baseline = new Map<string, string>();
    for (let i = 0; i < validIndices.length; i += 1) {
      const entry = entries[validIndices[i]!]!;
      const resolved = resolvedKeys[i]!;
      entry.key = resolved.key;
      entry.resolved = resolved.resolved;
      baseline.set(entry.key, entry.sha256);
    }

    cachedSystemRulesEntries = entries;
    cachedSystemBaseline = baseline;
    return baseline;
  }

  async function computeDisabledKeys(): Promise<Set<string>> {
    const paths = options.getDisabledAgentsPaths?.() ?? [];
    if (
      cachedDisabledKeys !== undefined &&
      cachedDisabledPathEntries !== undefined &&
      cachedDisabledPathEntries.length === paths.length
    ) {
      let unchanged = true;
      for (let i = 0; i < paths.length; i += 1) {
        if (cachedDisabledPathEntries[i]!.rawPath !== paths[i]) {
          unchanged = false;
          break;
        }
      }
      if (unchanged) {
        const unresolved = cachedDisabledPathEntries.filter(
          (entry) => entry.valid && !entry.resolved,
        );
        if (unresolved.length === 0) {
          return cachedDisabledKeys;
        }
        const rechecked = await Promise.all(
          unresolved.map((entry) => resolveCanonicalPathKey(entry.rawPath)),
        );
        let upgraded = false;
        for (let i = 0; i < unresolved.length; i += 1) {
          const entry = unresolved[i]!;
          const result = rechecked[i]!;
          if (result.resolved) {
            entry.key = result.key;
            entry.resolved = true;
            upgraded = true;
          }
        }
        if (!upgraded) {
          return cachedDisabledKeys;
        }
        const rebuilt = new Set<string>();
        for (const entry of cachedDisabledPathEntries) {
          if (entry.valid) {
            rebuilt.add(entry.key);
          }
        }
        cachedDisabledKeys = rebuilt;
        return rebuilt;
      }
    }

    const entries: CachedDisabledPathEntry[] = [];
    const validIndices: number[] = [];
    for (let i = 0; i < paths.length; i += 1) {
      const filePath = paths[i]!;
      const valid = Boolean(filePath) && isAgentsFilePath(filePath);
      entries.push({ rawPath: filePath, valid, key: "", resolved: false });
      if (valid) {
        validIndices.push(i);
      }
    }

    const resolvedKeys = await Promise.all(
      validIndices.map((idx) => resolveCanonicalPathKey(entries[idx]!.rawPath)),
    );
    const disabled = new Set<string>();
    for (let i = 0; i < validIndices.length; i += 1) {
      const entry = entries[validIndices[i]!]!;
      const resolved = resolvedKeys[i]!;
      entry.key = resolved.key;
      entry.resolved = resolved.resolved;
      disabled.add(entry.key);
    }

    cachedDisabledPathEntries = entries;
    cachedDisabledKeys = disabled;
    return disabled;
  }

  // Direct access counts as seeing the file. Continue discovery from its parent.
  async function recordDirectAgentsFileAccess(filePath: string): Promise<string | undefined> {
    const file = await readAgentsFileAt(filePath, isDenied, agentsFileCache);
    if (file) {
      contextSeen.set(file.canonicalKey, file.sha256);
    }
    return path.dirname(path.dirname(filePath));
  }

  async function collectNotificationsFromDiscovered(
    discovered: readonly DiscoveredAgentsFile[],
  ): Promise<NestedAgentsNotification[]> {
    if (discovered.length === 0) {
      return [];
    }

    const [systemBaseline, disabledKeys] = await Promise.all([
      computeSystemBaseline(),
      computeDisabledKeys(),
    ]);

    const notifications: NestedAgentsNotification[] = [];
    const emittedInBatch = new Set<string>();

    for (const file of discovered) {
      if (emittedInBatch.has(file.canonicalKey)) {
        continue;
      }
      if (disabledKeys.has(file.canonicalKey)) {
        continue;
      }

      const prevHash = contextSeen.get(file.canonicalKey) ?? systemBaseline.get(file.canonicalKey);
      if (prevHash === file.sha256) {
        continue;
      }

      const reason = prevHash === undefined ? "new" : "updated";
      contextSeen.set(file.canonicalKey, file.sha256);
      emittedInBatch.add(file.canonicalKey);
      notifications.push({ path: file.displayPath, reason });
    }

    return notifications;
  }

  async function discoverFromDirectories(
    directories: readonly string[],
    lsFirstLevelDirs: readonly string[] = [],
  ): Promise<NestedAgentsNotification[]> {
    // Visit descendants before their ancestors when one command touches both.
    const sortedDirs = [...directories]
      .map((dir, index) => ({
        dir: path.resolve(dir),
        depth: normalizeSlash(path.resolve(dir)).split("/").filter(Boolean).length,
        index,
      }))
      .sort((left, right) => right.depth - left.depth || left.index - right.index)
      .map((entry) => entry.dir);

    const visitedDirs = new Set<string>();
    const ancestorCandidates: string[] = [];

    for (const dir of sortedDirs) {
      ancestorCandidates.push(...collectAncestorAgentsCandidatePaths(dir, visitedDirs));
    }

    const [ancestorResults, ...lsChildResults] = await Promise.all([
      mapConcurrent(ancestorCandidates, MAX_FS_CONCURRENCY, (candidate) =>
        readAgentsFileAt(candidate, isDenied, agentsFileCache),
      ),
      ...lsFirstLevelDirs.map((lsDir) =>
        scanDirectChildSubdirsForAgentsFiles(lsDir, isDenied, agentsFileCache),
      ),
    ]);

    const discovered: DiscoveredAgentsFile[] = [];
    for (const file of ancestorResults) {
      if (file) {
        discovered.push(file);
      }
    }
    for (const childFiles of lsChildResults) {
      discovered.push(...childFiles);
    }

    // Siblings must precede shared ancestors. Preserve discovery order at equal depths.
    const closestFirst = discovered
      .map((file, index) => ({
        file,
        depth: normalizeSlash(path.dirname(file.displayPath)).split("/").filter(Boolean).length,
        index,
      }))
      .sort((left, right) => right.depth - left.depth || left.index - right.index)
      .map((entry) => entry.file);

    return collectNotificationsFromDiscovered(closestFirst);
  }

  async function resolveGlobOrGrepTargetDirs(
    patternOrGlob: string | undefined,
    matchedRelativePaths: readonly string[],
    verifyMatchedExists: boolean,
  ): Promise<string[]> {
    const dirs: string[] = [];
    const seen = new Set<string>();
    const addDir = (dir: string): void => {
      const key = normalizeSlash(path.resolve(dir));
      if (!seen.has(key)) {
        seen.add(key);
        dirs.push(path.resolve(dir));
      }
    };

    if (patternOrGlob) {
      const prefix = extractStaticPrefixFromGlob(patternOrGlob);
      if (prefix) {
        const resolvedPrefix = resolveUserPath(workspaceRoot, prefix);
        if (resolvedPrefix) {
          const dir = await resolveTargetToExistingDirectory(resolvedPrefix);
          if (dir) {
            addDir(dir);
          }
        }
      }
    }

    if (verifyMatchedExists) {
      const resolvedMatches: string[] = [];
      for (const relPath of matchedRelativePaths) {
        const resolved = resolveUserPath(workspaceRoot, relPath);
        if (resolved) {
          resolvedMatches.push(resolved);
        }
      }
      const stats = await mapConcurrent(resolvedMatches, MAX_FS_CONCURRENCY, (resolved) =>
        tryStat(resolved),
      );
      for (let i = 0; i < resolvedMatches.length; i += 1) {
        const st = stats[i];
        if (!st) {
          continue;
        }
        const resolved = resolvedMatches[i]!;
        addDir(st.isDirectory() ? resolved : path.dirname(resolved));
      }
    } else {
      for (const relPath of matchedRelativePaths) {
        const resolved = resolveUserPath(workspaceRoot, relPath);
        if (resolved) {
          addDir(path.dirname(resolved));
        }
      }
    }

    return dirs;
  }

  async function handleSingleFileTool(
    inputPath: string | undefined,
    mode: "read" | "write" | "delete",
    failed: boolean,
  ): Promise<NestedAgentsNotification[]> {
    if (!inputPath) {
      return [];
    }
    const resolved = resolveUserPath(workspaceRoot, inputPath);
    if (!resolved) {
      return [];
    }

    if (isAgentsFilePath(resolved) && !failed) {
      if (mode === "delete") {
        agentsFileCache.delete(resolved);
        const key = await canonicalPathKey(resolved);
        contextSeen.delete(key);
        const parentDir = path.dirname(path.dirname(resolved));
        const existingParent = await resolveTargetToExistingDirectory(parentDir);
        return existingParent ? discoverFromDirectories([existingParent]) : [];
      }
      if (mode === "write") {
        agentsFileCache.delete(resolved);
      }
      const parentDir = await recordDirectAgentsFileAccess(resolved);
      if (!parentDir) {
        return [];
      }
      const existingParent = await resolveTargetToExistingDirectory(parentDir);
      return existingParent ? discoverFromDirectories([existingParent]) : [];
    }

    const dir = await resolveTargetToExistingDirectory(resolved);
    return dir ? discoverFromDirectories([dir]) : [];
  }

  return {
    async discoverForToolCall(
      input: NestedAgentsToolCallInput,
    ): Promise<readonly NestedAgentsNotification[]> {
      const req = asRecord(input.request);

      switch (input.toolName) {
        case "read_file":
          return handleSingleFileTool(readStringField(req, "path"), "read", input.failed);

        case "create_file":
        case "edit_file":
          return handleSingleFileTool(readStringField(req, "path"), "write", input.failed);

        case "delete_file":
          return handleSingleFileTool(readStringField(req, "path"), "delete", input.failed);

        case "apply_patch": {
          const op = asRecord(req?.operation);
          const opType = readStringField(op, "type");
          const opPath = readStringField(op, "path");
          const mode = opType === "delete_file" ? "delete" : "write";
          return handleSingleFileTool(opPath, mode, input.failed);
        }

        case "ls": {
          const inputPath = readStringField(req, "path");
          if (!inputPath) {
            return [];
          }
          const resolved = resolveUserPath(workspaceRoot, inputPath);
          if (!resolved) {
            return [];
          }
          const st = await tryStat(resolved);
          if (!st?.isDirectory()) {
            const fallbackDir = await resolveTargetToExistingDirectory(resolved);
            return fallbackDir ? discoverFromDirectories([fallbackDir]) : [];
          }
          return discoverFromDirectories([resolved], [resolved]);
        }

        case "glob": {
          const pattern = readStringField(req, "pattern");
          const matchedPaths = input.failed ? [] : parseGlobMatchedRelativePaths(input.rawOutput);
          const dirs = await resolveGlobOrGrepTargetDirs(pattern, matchedPaths, false);
          return discoverFromDirectories(dirs);
        }

        case "grep": {
          const glob = readStringField(req, "glob");
          const matchedPaths = input.failed ? [] : parseGrepMatchedRelativePaths(input.rawOutput);
          // Ripgrep emits matched file paths directly; skip per-hit stat verification.
          const dirs = await resolveGlobOrGrepTargetDirs(glob, matchedPaths, false);
          return discoverFromDirectories(dirs);
        }

        case "shell": {
          const command = readStringField(req, "command");
          if (!command) {
            return [];
          }
          const dirs = await extractDirectoriesFromShellCommand(command, workspaceRoot);
          return discoverFromDirectories(dirs);
        }

        case "get_diagnostics": {
          const rawPaths = req?.paths;
          if (!Array.isArray(rawPaths)) {
            return [];
          }
          const dirs: string[] = [];
          for (const item of rawPaths) {
            if (typeof item !== "string" || !item.trim()) {
              continue;
            }
            const resolved = resolveUserPath(workspaceRoot, item);
            if (!resolved) {
              continue;
            }
            const dir = await resolveTargetToExistingDirectory(resolved);
            if (dir) {
              dirs.push(dir);
            }
          }
          return discoverFromDirectories(dirs);
        }

        default:
          return [];
      }
    },

    async discoverForWorkspaceFiles(
      paths: readonly string[],
    ): Promise<readonly NestedAgentsNotification[]> {
      const dirs: string[] = [];
      for (const item of paths) {
        const resolved = resolveUserPath(workspaceRoot, item);
        if (!resolved) {
          continue;
        }
        if (isAgentsFilePath(resolved)) {
          const parentDir = await recordDirectAgentsFileAccess(resolved);
          if (parentDir) {
            const existingParent = await resolveTargetToExistingDirectory(parentDir);
            if (existingParent) {
              dirs.push(existingParent);
            }
          }
          continue;
        }
        const dir = await resolveTargetToExistingDirectory(resolved);
        if (dir) {
          dirs.push(dir);
        }
      }
      return discoverFromDirectories(dirs);
    },

    resetForCompaction(): void {
      contextSeen.clear();
    },

    snapshotState(): Record<string, string> {
      return Object.fromEntries(contextSeen.entries());
    },

    restoreState(state: Readonly<Record<string, string>>): void {
      contextSeen.clear();
      for (const [key, value] of Object.entries(state)) {
        if (typeof value === "string" && value.length > 0) {
          contextSeen.set(key, value);
        }
      }
    },
  };
}
