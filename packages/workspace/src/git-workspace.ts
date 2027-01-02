import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, rmdir, stat } from "node:fs/promises";
import path from "node:path";
import { locks } from "node:worker_threads";

import type { DesktopGitSnapshot, WorkLocationKind } from "@spiritagent/api/types";

import { runGit } from "./git-runner.js";
import {
  normalizeWorkspacePathForMatch,
  resolveWorkspaceGroupingRoot as resolveBrowserWorkspaceGroupingRoot,
} from "./grouping.js";

const BINARY_SNIFF_BYTES = 8_000;
const LINE_COUNT_CHUNK_BYTES = 64 * 1024;
const LINE_COUNT_CONCURRENCY = 8;
export const MAX_UNTRACKED_LINE_COUNT_BYTES = 1024 * 1024;
const GIT_METADATA_CACHE_MAX_REPOS = 64;
const UNTRACKED_LINE_COUNT_CACHE_MAX_ENTRIES = 2048;
const MAX_REFS_HEADS_DIRS = 256;
const BASE_SENSITIVITY_COLLATOR = new Intl.Collator(undefined, { sensitivity: "base" });

export interface GitCheckoutOptions {
  discardLocalChanges?: boolean;
}

export interface GitWorkspaceSnapshot {
  isRepository: boolean;
  hasChanges: boolean;
  /** Hash of the `git status` output. Differs when a path or its staged state changes. */
  statusFingerprint?: string;
  workingTreeLineDelta?: GitWorkingTreeLineDelta;
  branch?: string;
  branches: string[];
  upstreamRemote?: string;
  upstreamBranch?: string;
  aheadCount: number;
  behindCount: number;
  /** Remote used for `git push -u` (upstream remote, else origin, else first remote). */
  pushRemote?: string;
  needsPush: boolean;
}

export interface GitWorkingTreeLineDelta {
  added: number;
  removed: number;
}

export function resolveGitPushRemote(
  remotes: readonly string[],
  upstreamRemote?: string,
): string | undefined {
  if (upstreamRemote && remotes.includes(upstreamRemote)) {
    return upstreamRemote;
  }
  if (remotes.includes("origin")) {
    return "origin";
  }
  return remotes[0];
}

export function computeGitNeedsPush(input: {
  hasUpstream: boolean;
  aheadCount: number;
  hasCommit: boolean;
  pushRemote?: string;
}): boolean {
  if (!input.pushRemote) {
    return false;
  }
  if (input.hasUpstream) {
    return input.aheadCount > 0;
  }
  return input.hasCommit;
}

export interface PushGitBranchOptions {
  remote?: string;
  branch?: string;
}

export function isGitCheckoutBlockedByLocalChanges(message: string): boolean {
  return (
    /local changes to the following files would be overwritten by checkout/i.test(message) ||
    /please commit your changes or stash them before you switch branches/i.test(message)
  );
}

export class GitCheckoutBlockedError extends Error {
  readonly code = "GIT_CHECKOUT_LOCAL_CHANGES";

  constructor(message: string) {
    super(message);
    this.name = "GitCheckoutBlockedError";
  }
}

export function isGitCheckoutBlockedError(error: unknown): error is GitCheckoutBlockedError {
  return (
    error instanceof GitCheckoutBlockedError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "GIT_CHECKOUT_LOCAL_CHANGES")
  );
}

export async function readBranchName(workspaceRoot: string): Promise<string | undefined> {
  const { stdout } = await runGit(workspaceRoot, ["branch", "--show-current"]);
  const branch = stdout.trim();
  return branch || undefined;
}

/** Current branch for session metadata; non-Git workspaces and detached HEAD have no label. */
export async function readCurrentGitBranch(workspaceRoot: string): Promise<string | undefined> {
  try {
    return await readBranchName(workspaceRoot);
  } catch {
    return undefined;
  }
}

export const NOT_A_GIT_REPOSITORY_BASIC_INFO_LABEL = "Current workspace is not a Git repository";

export const DETACHED_GIT_HEAD_BASIC_INFO_LABEL = "detached HEAD";

export function gitBranchLabelForBasicInfo(
  snapshot: Pick<GitWorkspaceSnapshot, "isRepository" | "branch">,
): string {
  if (!snapshot.isRepository) {
    return NOT_A_GIT_REPOSITORY_BASIC_INFO_LABEL;
  }
  return snapshot.branch?.trim() || DETACHED_GIT_HEAD_BASIC_INFO_LABEL;
}

export function isInsideDotGitPath(workspaceRoot: string): boolean {
  const segments = path.resolve(workspaceRoot).split(path.sep);
  return segments.includes(".git");
}

export async function readGitBranchLabelForBasicInfo(workspaceRoot: string): Promise<string> {
  if (!process.env.GIT_DIR && !isInsideDotGitPath(workspaceRoot)) {
    const gitDirInfo = await resolveGitDirInfo(workspaceRoot);
    if (!gitDirInfo) {
      return NOT_A_GIT_REPOSITORY_BASIC_INFO_LABEL;
    }
    try {
      const head = (await readFile(path.join(gitDirInfo.gitDir, "HEAD"), "utf8")).trim();
      if (head.startsWith("ref: refs/heads/")) {
        const branch = head.slice("ref: refs/heads/".length).trim();
        return branch || DETACHED_GIT_HEAD_BASIC_INFO_LABEL;
      }
      if (/^[0-9a-f]{40,64}$/iu.test(head)) {
        return DETACHED_GIT_HEAD_BASIC_INFO_LABEL;
      }
    } catch {
      // Fall back to git subprocesses for unusual repository layouts.
    }
  }
  try {
    const { stdout: repoFlag } = await runGit(workspaceRoot, [
      "rev-parse",
      "--is-inside-work-tree",
    ]);
    if (repoFlag.trim() !== "true") {
      return NOT_A_GIT_REPOSITORY_BASIC_INFO_LABEL;
    }
    const branch = (await readBranchName(workspaceRoot))?.trim();
    return branch || DETACHED_GIT_HEAD_BASIC_INFO_LABEL;
  } catch {
    return NOT_A_GIT_REPOSITORY_BASIC_INFO_LABEL;
  }
}

function sortBranches(branches: readonly string[], currentBranch?: string): string[] {
  const unique = [...new Set(branches.map((branch) => branch.trim()).filter(Boolean))];
  unique.sort(BASE_SENSITIVITY_COLLATOR.compare);
  if (!currentBranch) {
    return unique;
  }
  const currentIndex = unique.indexOf(currentBranch);
  if (currentIndex <= 0) {
    return unique;
  }
  const sorted = [...unique];
  const removed = sorted.splice(currentIndex, 1)[0];
  if (removed) {
    sorted.unshift(removed);
  }
  return sorted;
}

export interface GitDirInfo {
  gitDir: string;
  commonDir: string;
  primaryRepoRoot: string;
}

interface CachedGitMetadataEntry {
  primaryRepoRoot: string;
  worktrees?: { fingerprint: string; entries: GitWorktreeEntry[] };
  branchesFingerprint?: string;
  branches?: string[];
  remotesFingerprint?: string;
  remotes?: string[];
  defaultBranchFingerprint?: string;
  defaultBranch?: string;
}

interface CachedUntrackedLineCountEntry {
  fingerprint: string;
  lines: number;
}

const gitMetadataCache = new Map<string, CachedGitMetadataEntry>();
const untrackedLineCountCache = new Map<string, CachedUntrackedLineCountEntry>();

function getCachedUntrackedLineCount(
  absolutePath: string,
  fingerprint: string,
): number | undefined {
  const existing = untrackedLineCountCache.get(absolutePath);
  if (!existing || existing.fingerprint !== fingerprint) {
    return undefined;
  }
  untrackedLineCountCache.delete(absolutePath);
  untrackedLineCountCache.set(absolutePath, existing);
  return existing.lines;
}

function setCachedUntrackedLineCount(
  absolutePath: string,
  fingerprint: string,
  lines: number,
): void {
  untrackedLineCountCache.delete(absolutePath);
  untrackedLineCountCache.set(absolutePath, { fingerprint, lines });
  while (untrackedLineCountCache.size > UNTRACKED_LINE_COUNT_CACHE_MAX_ENTRIES) {
    const oldestKey = untrackedLineCountCache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    untrackedLineCountCache.delete(oldestKey);
  }
}

function getOrCreateGitMetadataCacheEntry(gitDirInfo: GitDirInfo): CachedGitMetadataEntry {
  const cacheKey = gitDirInfo.gitDir;
  const existing = gitMetadataCache.get(cacheKey);
  if (existing) {
    gitMetadataCache.delete(cacheKey);
    gitMetadataCache.set(cacheKey, existing);
    return existing;
  }
  const entry: CachedGitMetadataEntry = {
    primaryRepoRoot: gitDirInfo.primaryRepoRoot,
  };
  gitMetadataCache.set(cacheKey, entry);
  while (gitMetadataCache.size > GIT_METADATA_CACHE_MAX_REPOS) {
    const oldestKey = gitMetadataCache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    gitMetadataCache.delete(oldestKey);
  }
  return entry;
}

async function canonicalPath(targetPath: string): Promise<string> {
  const resolved = path.resolve(targetPath);
  try {
    return await realpath(resolved);
  } catch {
    return resolved;
  }
}

async function statFingerprint(targetPath: string): Promise<string> {
  try {
    const info = await stat(targetPath);
    return `${info.mtimeMs}:${info.ctimeMs}:${info.size}:${info.ino}`;
  } catch {
    return "missing";
  }
}

export function parseGitDirFileContent(content: string, baseDir: string): string | undefined {
  const firstLine = content.split(/\r?\n/u, 1)[0] ?? "";
  if (!firstLine.startsWith("gitdir:")) {
    return undefined;
  }
  const rawGitDir = firstLine.slice("gitdir:".length).replace(/^[ \t]+/u, "");
  if (!rawGitDir) {
    return undefined;
  }
  return path.resolve(baseDir, rawGitDir);
}

export function parseGitCommonDirContent(content: string, gitDir: string): string | undefined {
  const firstLine = content.split(/\r?\n/u, 1)[0] ?? "";
  const rawCommonDir = firstLine.replace(/^[ \t]+/u, "");
  if (!rawCommonDir) {
    return undefined;
  }
  return path.resolve(gitDir, rawCommonDir);
}

async function isValidGitMetadataDir(gitDir: string, commonDir: string = gitDir): Promise<boolean> {
  try {
    const headStat = await stat(path.join(gitDir, "HEAD"));
    if (!headStat.isFile()) {
      return false;
    }
    const [headContent, objectsStat, refsStat, reftableStat] = await Promise.all([
      readFile(path.join(gitDir, "HEAD"), "utf8").catch(() => undefined),
      stat(path.join(commonDir, "objects")).catch(() => undefined),
      stat(path.join(commonDir, "refs")).catch(() => undefined),
      stat(path.join(commonDir, "reftable")).catch(() => undefined),
    ]);
    if (!headContent || !objectsStat?.isDirectory()) {
      return false;
    }
    if (!refsStat?.isDirectory() && !reftableStat?.isDirectory()) {
      return false;
    }
    const firstLine = headContent.split(/\r?\n/u, 1)[0]?.trim() ?? "";
    return firstLine.startsWith("ref:") || /^[0-9a-f]{40,64}$/iu.test(firstLine);
  } catch {
    return false;
  }
}

export async function resolveGitDirInfo(workspaceRoot: string): Promise<GitDirInfo | undefined> {
  let currentDir = await canonicalPath(workspaceRoot);

  while (true) {
    const dotGitPath = path.join(currentDir, ".git");
    try {
      const info = await stat(dotGitPath);
      if (info.isDirectory()) {
        if (await isValidGitMetadataDir(dotGitPath)) {
          const gitDir = await canonicalPath(dotGitPath);
          return {
            gitDir,
            commonDir: gitDir,
            primaryRepoRoot: path.dirname(gitDir),
          };
        }
      } else if (info.isFile()) {
        const content = await readFile(dotGitPath, "utf8");
        const resolvedGitDir = parseGitDirFileContent(content, currentDir);
        if (!resolvedGitDir) {
          return undefined;
        }
        const gitDir = await canonicalPath(resolvedGitDir);
        let commonDir = gitDir;
        try {
          const commonDirContent = await readFile(path.join(gitDir, "commondir"), "utf8");
          const resolvedCommonDir = parseGitCommonDirContent(commonDirContent, gitDir);
          if (resolvedCommonDir) {
            commonDir = await canonicalPath(resolvedCommonDir);
          }
        } catch {
          // Non-worktree gitdir files (e.g. submodules) have no commondir file.
        }
        if (!(await isValidGitMetadataDir(gitDir, commonDir))) {
          return undefined;
        }
        const basename = path.basename(commonDir).toLowerCase();
        const primaryRepoRoot = basename === ".git" ? path.dirname(commonDir) : commonDir;
        return {
          gitDir,
          commonDir,
          primaryRepoRoot,
        };
      }
    } catch {
      // No .git at this level; check whether this directory itself is a bare repo before walking up.
    }

    // Stop walking if we hit a bare repository root (including one nested inside another repo).
    if (await isValidGitMetadataDir(currentDir)) {
      return undefined;
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      return undefined;
    }
    currentDir = parentDir;
  }
}

async function fingerprintRefsHeadsTree(refsHeadsDir: string): Promise<string | undefined> {
  const parts: string[] = [];
  const queue: Array<{ dir: string; prefix: string }> = [{ dir: refsHeadsDir, prefix: "" }];
  let visitedDirs = 0;

  while (queue.length > 0) {
    visitedDirs += 1;
    if (visitedDirs > MAX_REFS_HEADS_DIRS) {
      return undefined;
    }
    const current = queue.shift()!;
    let dirStat: string;
    let entries: Dirent[];
    try {
      const [info, dirents] = await Promise.all([
        stat(current.dir),
        readdir(current.dir, { withFileTypes: true }),
      ]);
      dirStat = `${info.mtimeMs}:${info.ctimeMs}:${info.size}:${info.ino}`;
      entries = dirents;
    } catch {
      parts.push(`${current.prefix}=missing`);
      continue;
    }

    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    const names: string[] = [];
    for (const entry of entries) {
      names.push(entry.isDirectory() ? `${entry.name}/` : entry.name);
      if (entry.isDirectory()) {
        queue.push({
          dir: path.join(current.dir, entry.name),
          prefix: current.prefix ? `${current.prefix}/${entry.name}` : entry.name,
        });
      }
    }
    parts.push(`${current.prefix}=${dirStat}[${names.join(",")}]`);
  }

  return parts.join("|");
}

export async function readCommonBranchesFingerprint(
  commonDir: string,
): Promise<string | undefined> {
  const [packedRefsFp, reftableFp, refsHeadsFp] = await Promise.all([
    statFingerprint(path.join(commonDir, "packed-refs")),
    statFingerprint(path.join(commonDir, "reftable", "tables.list")),
    fingerprintRefsHeadsTree(path.join(commonDir, "refs", "heads")),
  ]);
  if (refsHeadsFp === undefined) {
    return undefined;
  }
  return `${packedRefsFp}|${reftableFp}|${refsHeadsFp}`;
}

async function readBranchesFingerprint(
  gitDirInfo: GitDirInfo,
  commonBranchesFpPromise?: Promise<string | undefined>,
): Promise<string | undefined> {
  const [headFp, commonFp] = await Promise.all([
    statFingerprint(path.join(gitDirInfo.gitDir, "HEAD")),
    commonBranchesFpPromise ?? readCommonBranchesFingerprint(gitDirInfo.commonDir),
  ]);
  if (commonFp === undefined) {
    return undefined;
  }
  return `${headFp}|${commonFp}`;
}

async function readRemotesFingerprint(gitDirInfo: GitDirInfo): Promise<string> {
  const [configFp, worktreeConfigFp] = await Promise.all([
    statFingerprint(path.join(gitDirInfo.commonDir, "config")),
    gitDirInfo.gitDir !== gitDirInfo.commonDir
      ? statFingerprint(path.join(gitDirInfo.gitDir, "config.worktree"))
      : Promise.resolve("same"),
  ]);
  return `${configFp}|${worktreeConfigFp}`;
}

async function readLocalBranchRefs(workspaceRoot: string): Promise<string[]> {
  const { stdout } = await runGit(workspaceRoot, [
    "for-each-ref",
    // Keep names identical to worktree HEADs even when a tag shares the name.
    "--format=%(refname:strip=2)",
    "refs/heads",
  ]);
  return stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

interface DeferredCachedResult<T> {
  value: T;
  commit?: () => void;
}

async function readCachedLocalBranchRefsWithCommit(
  workspaceRoot: string,
  gitDirInfo: GitDirInfo | undefined,
  commonBranchesFpPromise?: Promise<string | undefined>,
): Promise<DeferredCachedResult<string[]>> {
  if (!gitDirInfo) {
    return { value: await readLocalBranchRefs(workspaceRoot) };
  }
  const fingerprint = await readBranchesFingerprint(gitDirInfo, commonBranchesFpPromise);
  if (fingerprint === undefined) {
    return { value: await readLocalBranchRefs(workspaceRoot) };
  }
  const cacheEntry = getOrCreateGitMetadataCacheEntry(gitDirInfo);
  if (cacheEntry.branches && cacheEntry.branchesFingerprint === fingerprint) {
    return { value: cacheEntry.branches };
  }
  const branches = await readLocalBranchRefs(workspaceRoot);
  return {
    value: branches,
    commit: () => {
      cacheEntry.branchesFingerprint = fingerprint;
      cacheEntry.branches = branches;
    },
  };
}

async function readCachedLocalBranchRefs(
  workspaceRoot: string,
  gitDirInfo: GitDirInfo | undefined,
  commonBranchesFpPromise?: Promise<string | undefined>,
): Promise<string[]> {
  const result = await readCachedLocalBranchRefsWithCommit(
    workspaceRoot,
    gitDirInfo,
    commonBranchesFpPromise,
  );
  result.commit?.();
  return result.value;
}

async function readCachedGitRemotesWithCommit(
  workspaceRoot: string,
  gitDirInfo: GitDirInfo | undefined,
): Promise<DeferredCachedResult<string[]>> {
  if (!gitDirInfo) {
    return { value: await listGitRemotes(workspaceRoot) };
  }
  const fingerprint = await readRemotesFingerprint(gitDirInfo);
  const cacheEntry = getOrCreateGitMetadataCacheEntry(gitDirInfo);
  if (cacheEntry.remotes && cacheEntry.remotesFingerprint === fingerprint) {
    return { value: cacheEntry.remotes };
  }
  const remotes = await listGitRemotes(workspaceRoot);
  return {
    value: remotes,
    commit: () => {
      cacheEntry.remotesFingerprint = fingerprint;
      cacheEntry.remotes = remotes;
    },
  };
}

async function readCachedGitRemotes(
  workspaceRoot: string,
  gitDirInfo: GitDirInfo | undefined,
): Promise<string[]> {
  const result = await readCachedGitRemotesWithCommit(workspaceRoot, gitDirInfo);
  result.commit?.();
  return result.value;
}

export interface GitWorkingTreeChange {
  path: string;
  indexStatus: string;
  worktreeStatus: string;
  /** Display code such as `M`, `A`, `??`, `D`. */
  code: string;
  previousPath?: string;
}

export interface GitWorkingTreeSnapshot {
  isRepository: boolean;
  changes: GitWorkingTreeChange[];
}

export interface ParsedGitStatusPorcelainV2 {
  hasCommit: boolean;
  branch?: string;
  upstream?: string;
  aheadCount: number;
  behindCount: number;
  changes: GitWorkingTreeChange[];
}

function sliceAfterNthSpace(record: string, spaceCount: number): string | undefined {
  let cursor = -1;
  for (let count = 0; count < spaceCount; count += 1) {
    cursor = record.indexOf(" ", cursor + 1);
    if (cursor < 0) {
      return undefined;
    }
  }
  return record.slice(cursor + 1);
}

export interface ParseGitStatusOptions {
  /** Sort `changes` case-insensitively by path (default: true). Pass false when callers discard order. */
  sortChanges?: boolean;
}

/** Parses `git status --porcelain=v2 --branch -z` without unquoting or trimming paths. */
export function parseGitStatusPorcelainV2(
  stdout: string,
  options?: ParseGitStatusOptions,
): ParsedGitStatusPorcelainV2 {
  let hasCommit = false;
  let branch: string | undefined;
  let upstream: string | undefined;
  let aheadCount = 0;
  let behindCount = 0;
  const changes: GitWorkingTreeChange[] = [];

  const records = stdout.split("\0");
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!;
    if (record.length === 0) {
      continue;
    }

    if (record.startsWith("# ")) {
      if (record.startsWith("# branch.oid ")) {
        const oid = record.slice("# branch.oid ".length).trim();
        hasCommit = oid.length > 0 && oid !== "(initial)";
      } else if (record.startsWith("# branch.head ")) {
        const head = record.slice("# branch.head ".length).trim();
        branch = head.length > 0 && head !== "(detached)" ? head : undefined;
      } else if (record.startsWith("# branch.upstream ")) {
        const value = record.slice("# branch.upstream ".length).trim();
        upstream = value || undefined;
      } else if (record.startsWith("# branch.ab ")) {
        const match = /^\+(\d+)\s+-(\d+)$/u.exec(record.slice("# branch.ab ".length).trim());
        if (match) {
          aheadCount = Number(match[1]);
          behindCount = Number(match[2]);
        }
      }
      continue;
    }

    const recordType = record[0];
    if (recordType === "1" && record.length >= 5) {
      const filePath = sliceAfterNthSpace(record, 8);
      if (filePath === undefined) {
        continue;
      }
      const indexStatus = record[2] === "." ? " " : record[2]!;
      const worktreeStatus = record[3] === "." ? " " : record[3]!;
      changes.push({
        path: filePath,
        indexStatus,
        worktreeStatus,
        code: `${indexStatus}${worktreeStatus}`.trim() || " ",
      });
      continue;
    }

    if (recordType === "2" && record.length >= 5) {
      const filePath = sliceAfterNthSpace(record, 9);
      const previousPath = records[++index];
      if (filePath === undefined) {
        continue;
      }
      const indexStatus = record[2] === "." ? " " : record[2]!;
      const worktreeStatus = record[3] === "." ? " " : record[3]!;
      changes.push({
        path: filePath,
        indexStatus,
        worktreeStatus,
        code: `${indexStatus}${worktreeStatus}`.trim() || " ",
        ...(previousPath ? { previousPath } : {}),
      });
      continue;
    }

    if (recordType === "u" && record.length >= 5) {
      const filePath = sliceAfterNthSpace(record, 10);
      if (filePath === undefined) {
        continue;
      }
      const indexStatus = record[2] === "." ? " " : record[2]!;
      const worktreeStatus = record[3] === "." ? " " : record[3]!;
      changes.push({
        path: filePath,
        indexStatus,
        worktreeStatus,
        code: `${indexStatus}${worktreeStatus}`.trim() || " ",
      });
      continue;
    }

    if (recordType === "?" && record.startsWith("? ")) {
      changes.push({
        path: record.slice(2),
        indexStatus: "?",
        worktreeStatus: "?",
        code: "??",
      });
    }
  }

  if (options?.sortChanges !== false && changes.length > 1) {
    changes.sort((left, right) => BASE_SENSITIVITY_COLLATOR.compare(left.path, right.path));
  }
  return {
    hasCommit,
    ...(branch ? { branch } : {}),
    ...(upstream ? { upstream } : {}),
    aheadCount,
    behindCount,
    changes,
  };
}

function splitUpstreamRef(
  upstream: string | undefined,
  remotes: readonly string[],
): { upstreamRemote?: string; upstreamBranch?: string } {
  if (!upstream) {
    return {};
  }

  let bestRemote: string | undefined;
  for (const remote of remotes) {
    if (upstream.startsWith(`${remote}/`) && (!bestRemote || remote.length > bestRemote.length)) {
      bestRemote = remote;
    }
  }
  if (bestRemote) {
    const upstreamBranch = upstream.slice(bestRemote.length + 1) || undefined;
    return {
      upstreamRemote: bestRemote,
      ...(upstreamBranch ? { upstreamBranch } : {}),
    };
  }

  const slash = upstream.indexOf("/");
  if (slash < 0) {
    return {};
  }
  const upstreamRemote = upstream.slice(0, slash) || undefined;
  const upstreamBranch = upstream.slice(slash + 1) || undefined;
  return {
    ...(upstreamRemote ? { upstreamRemote } : {}),
    ...(upstreamBranch ? { upstreamBranch } : {}),
  };
}

export async function readGitWorkingTreeChanges(repoRoot: string): Promise<GitWorkingTreeSnapshot> {
  try {
    const { stdout: statusOutput } = await runGit(repoRoot, [
      "status",
      "--porcelain=v2",
      "-z",
      "--untracked-files=all",
    ]);

    return {
      isRepository: true,
      changes: parseGitStatusPorcelainV2(statusOutput).changes,
    };
  } catch {
    return { isRepository: false, changes: [] };
  }
}

async function listGitRemotes(workspaceRoot: string): Promise<string[]> {
  try {
    const { stdout } = await runGit(workspaceRoot, ["remote"]);
    return stdout
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  } catch {
    return [];
  }
}

export function parseGitDiffNumstat(stdout: string): GitWorkingTreeLineDelta {
  let added = 0;
  let removed = 0;
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const line = rawLine.trimEnd();
    if (!line) {
      continue;
    }
    const tabIndex = line.indexOf("\t");
    if (tabIndex < 0) {
      continue;
    }
    const addedRaw = line.slice(0, tabIndex).trim();
    const rest = line.slice(tabIndex + 1);
    const secondTab = rest.indexOf("\t");
    if (secondTab < 0) {
      continue;
    }
    const removedRaw = rest.slice(0, secondTab).trim();
    if (addedRaw === "-" || removedRaw === "-") {
      continue;
    }
    const parsedAdded = Number.parseInt(addedRaw, 10);
    const parsedRemoved = Number.parseInt(removedRaw, 10);
    if (Number.isFinite(parsedAdded)) {
      added += parsedAdded;
    }
    if (Number.isFinite(parsedRemoved)) {
      removed += parsedRemoved;
    }
  }
  return { added, removed };
}

function sumGitWorkingTreeLineDelta(
  left: GitWorkingTreeLineDelta,
  right: GitWorkingTreeLineDelta,
): GitWorkingTreeLineDelta {
  return {
    added: left.added + right.added,
    removed: left.removed + right.removed,
  };
}

async function countTextFileLines(absolutePath: string): Promise<number> {
  try {
    const info = await stat(absolutePath);
    if (!info.isFile() || info.size === 0 || info.size > MAX_UNTRACKED_LINE_COUNT_BYTES) {
      untrackedLineCountCache.delete(absolutePath);
      return 0;
    }

    const fingerprint = `${info.mtimeMs}:${info.ctimeMs}:${info.size}:${info.ino}`;
    const cached = getCachedUntrackedLineCount(absolutePath, fingerprint);
    if (cached !== undefined) {
      return cached;
    }

    const handle = await open(absolutePath, "r");
    try {
      const headerLength = Math.min(info.size, BINARY_SNIFF_BYTES);
      const buffer = Buffer.allocUnsafe(Math.min(info.size, LINE_COUNT_CHUNK_BYTES));
      const firstRead = await handle.read(buffer, 0, headerLength, 0);
      if (firstRead.bytesRead === 0) {
        setCachedUntrackedLineCount(absolutePath, fingerprint, 0);
        return 0;
      }

      const headerSlice = buffer.subarray(0, firstRead.bytesRead);
      // Git's default binary detection checks the first 8,000 bytes for NUL.
      if (headerSlice.includes(0)) {
        setCachedUntrackedLineCount(absolutePath, fingerprint, 0);
        return 0;
      }

      let lines = 0;
      let lastByte = headerSlice[headerSlice.length - 1]!;
      for (let i = 0; i < headerSlice.length; i += 1) {
        if (headerSlice[i] === 10) {
          lines += 1;
        }
      }

      let position = firstRead.bytesRead;
      while (position < info.size) {
        const toRead = Math.min(buffer.length, info.size - position);
        const { bytesRead } = await handle.read(buffer, 0, toRead, position);
        if (bytesRead === 0) {
          break;
        }
        for (let i = 0; i < bytesRead; i += 1) {
          if (buffer[i] === 10) {
            lines += 1;
          }
        }
        lastByte = buffer[bytesRead - 1]!;
        position += bytesRead;
      }

      if (lastByte !== 10) {
        lines += 1;
      }
      setCachedUntrackedLineCount(absolutePath, fingerprint, lines);
      return lines;
    } finally {
      await handle.close();
    }
  } catch {
    untrackedLineCountCache.delete(absolutePath);
    return 0;
  }
}

function shouldPrioritizeCachedUntrackedFiles(repoRoot: string, pathCount: number): boolean {
  const cacheSize = untrackedLineCountCache.size;
  if (cacheSize === 0 || cacheSize + pathCount <= UNTRACKED_LINE_COUNT_CACHE_MAX_ENTRIES) {
    return false;
  }
  // For large cold scans it is cheaper to rule out the entire repository
  // than to look up and defer every path. Keep small scans proportional to their input.
  if (pathCount < cacheSize || !path.isAbsolute(repoRoot)) return true;
  const prefix = path.join(repoRoot, path.sep);
  for (const cachedPath of untrackedLineCountCache.keys()) {
    if (cachedPath.startsWith(prefix)) return true;
  }
  return false;
}

async function sumUntrackedFileLines(
  repoRoot: string,
  untrackedPaths: readonly string[],
): Promise<number> {
  if (untrackedPaths.length === 0) {
    return 0;
  }
  // An early miss can evict the next path in Git's stable order. Give cached
  // paths a chance to validate before admitting a new batch of files.
  if (!shouldPrioritizeCachedUntrackedFiles(repoRoot, untrackedPaths.length)) {
    return countUntrackedLines(untrackedPaths, repoRoot);
  }
  const deferred: string[] = [];
  const total = await countUntrackedLines(untrackedPaths, repoRoot, deferred);
  return deferred.length ? total + (await countUntrackedLines(deferred)) : total;
}

async function countUntrackedLines(
  untrackedPaths: readonly string[],
  repoRoot?: string,
  deferred?: string[],
): Promise<number> {
  let nextIndex = 0;
  let total = 0;
  const workerCount = Math.min(LINE_COUNT_CONCURRENCY, untrackedPaths.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < untrackedPaths.length) {
        const file = untrackedPaths[nextIndex++]!;
        const absolutePath = repoRoot === undefined ? file : path.join(repoRoot, file);
        // Bound synchronous lookahead on a long run of misses. Once the queue
        // fills, resume ordinary streaming reads and reuse the joined paths later.
        if (
          deferred &&
          deferred.length < UNTRACKED_LINE_COUNT_CACHE_MAX_ENTRIES &&
          !untrackedLineCountCache.has(absolutePath)
        ) {
          deferred.push(absolutePath);
          continue;
        }
        const lines = await countTextFileLines(absolutePath);
        total += lines;
      }
    }),
  );
  return total;
}

export async function readGitWorkingTreeLineDelta(
  repoRoot: string,
  options: {
    statusOutput: string;
    hasCommit: boolean;
    untrackedPaths?: readonly string[];
    hasTrackedChanges?: boolean;
  },
): Promise<GitWorkingTreeLineDelta> {
  const shouldDiffTracked = options.hasTrackedChanges ?? true;
  const untrackedPaths =
    options.untrackedPaths ??
    parseGitStatusPorcelainV2(options.statusOutput, { sortChanges: false })
      .changes.filter((change) => change.code === "??")
      .map((change) => change.path);

  const trackedDeltaPromise: Promise<GitWorkingTreeLineDelta> = !shouldDiffTracked
    ? Promise.resolve({ added: 0, removed: 0 })
    : options.hasCommit
      ? runGit(repoRoot, ["diff", "--numstat", "HEAD"]).then(({ stdout }) =>
          parseGitDiffNumstat(stdout),
        )
      : Promise.all([
          runGit(repoRoot, ["diff", "--numstat"]),
          runGit(repoRoot, ["diff", "--cached", "--numstat"]),
        ]).then(([{ stdout: unstaged }, { stdout: staged }]) =>
          sumGitWorkingTreeLineDelta(parseGitDiffNumstat(unstaged), parseGitDiffNumstat(staged)),
        );

  const [delta, untrackedAdded] = await Promise.all([
    trackedDeltaPromise,
    sumUntrackedFileLines(repoRoot, untrackedPaths),
  ]);

  return {
    added: delta.added + untrackedAdded,
    removed: delta.removed,
  };
}

export interface ReadGitWorkspaceSnapshotOptions {
  /** Pre-resolved `.git` directory info to avoid repeated filesystem walks. */
  gitDirInfo?: GitDirInfo;
  /** Shared promise for `readCommonBranchesFingerprint(gitDirInfo.commonDir)`. */
  commonBranchesFpPromise?: Promise<string | undefined>;
}

export async function readGitWorkspaceSnapshot(
  repoRoot: string,
  options?: ReadGitWorkspaceSnapshotOptions,
): Promise<GitWorkspaceSnapshot> {
  const emptySnapshot = (): GitWorkspaceSnapshot => ({
    isRepository: false,
    hasChanges: false,
    branches: [],
    aheadCount: 0,
    behindCount: 0,
    needsPush: false,
  });

  try {
    let gitDirInfo: GitDirInfo | undefined = options?.gitDirInfo;
    let statusOutput: string;
    let rawBranches: string[];
    let remotes: string[];

    if (!process.env.GIT_DIR) {
      if (isInsideDotGitPath(repoRoot)) {
        return emptySnapshot();
      }
      gitDirInfo ??= await resolveGitDirInfo(repoRoot);
      if (!gitDirInfo) {
        return emptySnapshot();
      }
      const statusArgs = ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"];
      const [statusResult, branchesResult, remotesResult] = await Promise.all([
        runGit(repoRoot, statusArgs),
        readCachedLocalBranchRefsWithCommit(repoRoot, gitDirInfo, options?.commonBranchesFpPromise),
        readCachedGitRemotesWithCommit(repoRoot, gitDirInfo),
      ]);
      // Commit metadata cache only after `git status` confirms this is a valid work tree.
      branchesResult.commit?.();
      remotesResult.commit?.();
      statusOutput = statusResult.stdout;
      rawBranches = branchesResult.value;
      remotes = remotesResult.value;
    } else {
      let statusResult: { stdout: string };
      [statusResult, gitDirInfo] = await Promise.all([
        runGit(repoRoot, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"]),
        gitDirInfo ? Promise.resolve(gitDirInfo) : resolveGitDirInfo(repoRoot),
      ]);
      statusOutput = statusResult.stdout;
      [rawBranches, remotes] = await Promise.all([
        readCachedLocalBranchRefs(repoRoot, gitDirInfo, options?.commonBranchesFpPromise),
        readCachedGitRemotes(repoRoot, gitDirInfo),
      ]);
    }

    const parsedStatus = parseGitStatusPorcelainV2(statusOutput, { sortChanges: false });

    const branch = parsedStatus.branch;
    const branches = sortBranches(rawBranches, branch);
    const { upstreamRemote, upstreamBranch } = splitUpstreamRef(parsedStatus.upstream, remotes);
    const aheadCount = parsedStatus.aheadCount;
    const behindCount = parsedStatus.behindCount;
    const hasCommit = parsedStatus.hasCommit;
    const hasUpstream = Boolean(upstreamRemote && upstreamBranch);
    const pushRemote = resolveGitPushRemote(remotes, upstreamRemote);
    const needsPush = computeGitNeedsPush({
      hasUpstream,
      aheadCount,
      hasCommit,
      ...(pushRemote ? { pushRemote } : {}),
    });
    const hasChanges = parsedStatus.changes.length > 0;
    let workingTreeLineDelta: GitWorkingTreeLineDelta | undefined;
    if (hasChanges) {
      const untrackedPaths: string[] = [];
      let hasTrackedChanges = false;
      for (const change of parsedStatus.changes) {
        if (change.code === "??") {
          untrackedPaths.push(change.path);
        } else {
          hasTrackedChanges = true;
        }
      }
      workingTreeLineDelta = await readGitWorkingTreeLineDelta(repoRoot, {
        statusOutput,
        hasCommit,
        untrackedPaths,
        hasTrackedChanges,
      });
    }

    return {
      isRepository: true,
      hasChanges,
      statusFingerprint: createHash("sha256").update(statusOutput, "utf8").digest("base64url"),
      ...(workingTreeLineDelta ? { workingTreeLineDelta } : {}),
      branches,
      aheadCount,
      behindCount,
      needsPush,
      ...(branch ? { branch } : {}),
      ...(upstreamRemote ? { upstreamRemote } : {}),
      ...(upstreamBranch ? { upstreamBranch } : {}),
      ...(pushRemote ? { pushRemote } : {}),
    };
  } catch {
    return emptySnapshot();
  }
}

export interface GitPushPrecheckResult {
  isRepository: boolean;
  branch?: string;
  pushRemote?: string;
}

export async function readGitPushPrecheck(
  workspaceRoot: string,
  options: { needBranch: boolean; needRemote: boolean },
): Promise<GitPushPrecheckResult> {
  if (!process.env.GIT_DIR && !isInsideDotGitPath(workspaceRoot)) {
    const gitDirInfo = await resolveGitDirInfo(workspaceRoot);
    if (!gitDirInfo) {
      return { isRepository: false };
    }

    const rawHead = await readFile(path.join(gitDirInfo.gitDir, "HEAD"), "utf8").catch(
      () => undefined,
    );

    if (rawHead !== undefined) {
      const trimmedHead = rawHead.trim();
      let branch: string | undefined;
      if (options.needBranch) {
        if (trimmedHead.startsWith("ref: refs/heads/")) {
          branch = trimmedHead.slice("ref: refs/heads/".length).trim() || undefined;
        } else if (/^[0-9a-f]{40,64}$/iu.test(trimmedHead)) {
          branch = undefined;
        } else {
          branch = await readBranchName(workspaceRoot).catch(() => undefined);
        }
        if (!branch) {
          return { isRepository: true };
        }
      }

      let pushRemote: string | undefined;
      if (options.needRemote) {
        const remotes = await readCachedGitRemotes(workspaceRoot, gitDirInfo);
        if (remotes.length === 1) {
          pushRemote = remotes[0];
        } else if (remotes.length > 1) {
          const upstream = await runGit(workspaceRoot, [
            "rev-parse",
            "--abbrev-ref",
            "--symbolic-full-name",
            "@{upstream}",
          ])
            .then(({ stdout }) => stdout.trim() || undefined)
            .catch(() => undefined);
          const { upstreamRemote } = splitUpstreamRef(upstream, remotes);
          pushRemote = resolveGitPushRemote(remotes, upstreamRemote);
        }
      }

      return {
        isRepository: true,
        ...(branch ? { branch } : {}),
        ...(pushRemote ? { pushRemote } : {}),
      };
    }
  }

  try {
    const [{ stdout: statusOutput }, gitDirInfo] = await Promise.all([
      runGit(workspaceRoot, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=no"]),
      options.needRemote ? resolveGitDirInfo(workspaceRoot) : Promise.resolve(undefined),
    ]);
    const parsed = parseGitStatusPorcelainV2(statusOutput, { sortChanges: false });
    let pushRemote: string | undefined;
    if (options.needRemote) {
      const remotes = await readCachedGitRemotes(workspaceRoot, gitDirInfo);
      const { upstreamRemote } = splitUpstreamRef(parsed.upstream, remotes);
      pushRemote = resolveGitPushRemote(remotes, upstreamRemote);
    }
    return {
      isRepository: true,
      ...(parsed.branch ? { branch: parsed.branch } : {}),
      ...(pushRemote ? { pushRemote } : {}),
    };
  } catch {
    return { isRepository: false };
  }
}

export interface GitMergePrecheckResult {
  isRepository: boolean;
  hasChanges: boolean;
  branch?: string;
  gitDirInfo?: GitDirInfo;
}

export async function readGitMergePrecheck(repoRoot: string): Promise<GitMergePrecheckResult> {
  try {
    let gitDirInfo: GitDirInfo | undefined;
    if (!process.env.GIT_DIR) {
      if (isInsideDotGitPath(repoRoot)) {
        return { isRepository: false, hasChanges: false };
      }
      gitDirInfo = await resolveGitDirInfo(repoRoot);
      if (!gitDirInfo) {
        return { isRepository: false, hasChanges: false };
      }
    }
    const { stdout } = await runGit(repoRoot, [
      "status",
      "--porcelain=v2",
      "--branch",
      "-z",
      "--untracked-files=normal",
    ]);
    const parsed = parseGitStatusPorcelainV2(stdout, { sortChanges: false });
    return {
      isRepository: true,
      hasChanges: parsed.changes.length > 0,
      ...(parsed.branch ? { branch: parsed.branch } : {}),
      ...(gitDirInfo ? { gitDirInfo } : {}),
    };
  } catch {
    return { isRepository: false, hasChanges: false };
  }
}

export function normalizeWorkLocationKind(value: unknown): WorkLocationKind {
  return value === "worktree" ? "worktree" : "local";
}

const SPIRIT_WORKTREE_NAME_PATTERN = /^spirit-[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const SPIRIT_BRANCH_NAME_PATTERN = /^spirit\/[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export interface GitWorktreeEntry {
  path: string;
  branch?: string;
  head?: string;
  isBare?: boolean;
}

export interface WorktreeContext {
  isWorktree: boolean;
  repoRoot?: string;
  worktreeName?: string;
  branch?: string;
}

export interface AddGitWorktreeOptions {
  worktreePath: string;
  branchName: string;
  baseBranch: string;
}

export interface RemoveGitWorktreeOptions {
  force?: boolean;
}

export function isSpiritWorktreeName(name: string): boolean {
  return SPIRIT_WORKTREE_NAME_PATTERN.test(name.trim());
}

export function isSpiritBranchName(name: string): boolean {
  return SPIRIT_BRANCH_NAME_PATTERN.test(name.trim());
}

export function buildWorktreeRootPath(repoRoot: string, worktreeName: string): string {
  const normalizedName = worktreeName.trim();
  if (!normalizedName) {
    throw new Error("Worktree name cannot be empty.");
  }
  return path.join(`${repoRoot}.worktrees`, normalizedName);
}

/** Map a linked worktree path back to its primary repository root for UI grouping. */
export function resolveWorkspaceGroupingRoot(workspaceRoot: string): string {
  const normalized = path.resolve(workspaceRoot);
  const grouped = resolveBrowserWorkspaceGroupingRoot(normalized);
  if (grouped === normalizeWorkspacePathForMatch(normalized)) {
    return normalized;
  }
  return path.resolve(grouped);
}

export async function resolvePrimaryRepoRoot(workspaceRoot: string): Promise<string> {
  const gitDirInfo = await resolveGitDirInfo(workspaceRoot);
  if (gitDirInfo) {
    return gitDirInfo.primaryRepoRoot;
  }
  const { stdout } = await runGit(workspaceRoot, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  const commonDir = stdout.trim();
  if (!commonDir) {
    throw new Error("Unable to resolve primary repository root.");
  }
  const normalizedCommonDir = path.resolve(commonDir);
  const basename = path.basename(normalizedCommonDir).toLowerCase();
  if (basename === ".git") {
    return path.dirname(normalizedCommonDir);
  }
  return normalizedCommonDir;
}

export interface ResolveDefaultBranchOptions {
  /** Pre-resolved `.git` directory info for `repoRoot`. */
  gitDirInfo?: GitDirInfo;
  /** Shared promise for `readCommonBranchesFingerprint(gitDirInfo.commonDir)`. */
  commonBranchesFpPromise?: Promise<string | undefined>;
}

export async function resolveDefaultBranch(
  repoRoot: string,
  options?: ResolveDefaultBranchOptions,
): Promise<string> {
  const gitDirInfo = options?.gitDirInfo ?? (await resolveGitDirInfo(repoRoot));
  let defaultBranchFingerprint: string | undefined;
  let cacheEntry: CachedGitMetadataEntry | undefined;

  if (gitDirInfo) {
    const [branchesFp, originHeadFp] = await Promise.all([
      readBranchesFingerprint(gitDirInfo, options?.commonBranchesFpPromise),
      statFingerprint(path.join(gitDirInfo.commonDir, "refs", "remotes", "origin", "HEAD")),
    ]);
    if (branchesFp !== undefined) {
      defaultBranchFingerprint = `${branchesFp}|${originHeadFp}`;
      cacheEntry = getOrCreateGitMetadataCacheEntry(gitDirInfo);
      if (
        cacheEntry.defaultBranch &&
        cacheEntry.defaultBranchFingerprint === defaultBranchFingerprint
      ) {
        return cacheEntry.defaultBranch;
      }
    }
  }

  let resolved: string | undefined;
  try {
    const { stdout } = await runGit(repoRoot, ["symbolic-ref", "refs/remotes/origin/HEAD"]);
    const match = stdout.trim().match(/^refs\/remotes\/origin\/(.+)$/u);
    if (match?.[1]) {
      resolved = match[1];
    }
  } catch {
    // fall through to local defaults
  }

  if (!resolved) {
    const branches = await readCachedLocalBranchRefs(
      repoRoot,
      gitDirInfo,
      options?.commonBranchesFpPromise,
    );
    if (branches.includes("main")) {
      resolved = "main";
    } else if (branches.includes("master")) {
      resolved = "master";
    } else {
      const current = await readBranchName(repoRoot);
      if (current) {
        resolved = current;
      } else if (branches.length > 0) {
        resolved = sortBranches(branches)[0]!;
      }
    }
  }

  if (!resolved) {
    throw new Error("Unable to resolve default branch.");
  }

  if (cacheEntry && defaultBranchFingerprint) {
    cacheEntry.defaultBranchFingerprint = defaultBranchFingerprint;
    cacheEntry.defaultBranch = resolved;
  }
  return resolved;
}

function parseGitWorktreeListLine(line: string): GitWorktreeEntry | undefined {
  if (line.startsWith("worktree ")) {
    return { path: path.resolve(line.slice("worktree ".length)) };
  }

  if (line === "bare") {
    return { path: "", isBare: true };
  }

  const branchMatch = line.match(/^branch refs\/heads\/(.+)$/u);
  if (branchMatch?.[1]) {
    return { path: "", branch: branchMatch[1] };
  }

  const headMatch = line.match(/^HEAD ([0-9a-f]+)$/iu);
  if (headMatch?.[1]) {
    return { path: "", head: headMatch[1] };
  }

  return undefined;
}

export async function listGitWorktrees(repoRoot: string): Promise<GitWorktreeEntry[]> {
  const { stdout } = await runGit(repoRoot, ["worktree", "list", "--porcelain", "-z"]);
  const entries: GitWorktreeEntry[] = [];
  let current: GitWorktreeEntry | undefined;

  for (const line of stdout.split("\0")) {
    const parsed = parseGitWorktreeListLine(line);
    if (!parsed) {
      continue;
    }
    if (parsed.path) {
      if (current) {
        entries.push(current);
      }
      current = { path: parsed.path };
      continue;
    }
    if (!current) {
      continue;
    }
    if (parsed.branch) {
      current.branch = parsed.branch;
    }
    if (parsed.head) {
      current.head = parsed.head;
    }
    if (parsed.isBare) {
      current.isBare = true;
    }
  }

  if (current) {
    entries.push(current);
  }

  return entries;
}

async function mapWorktreeMetadata<T, R>(items: T[], read: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  const batchSize = 16;
  for (let i = 0; i < items.length; i += batchSize) {
    results.push(...(await Promise.all(items.slice(i, i + batchSize).map(read))));
  }
  return results;
}

// A checkout in a sibling can change its HEAD without touching any shared branch refs.
// Keep the warm status path to one Git process, including in linked worktrees.
async function readRegisteredWorktrees(root: string, info?: GitDirInfo) {
  if (!info) return listGitWorktrees(root);
  const dir = path.join(info.commonDir, "worktrees");
  const names = await readdir(dir).catch(() => []);
  if (!names.length) return [];
  const files = [
    path.join(info.commonDir, "HEAD"),
    path.join(info.commonDir, "reftable", "tables.list"),
  ];
  for (const name of names.sort()) {
    files.push(
      path.join(dir, name, "HEAD"),
      path.join(dir, name, "gitdir"),
      path.join(dir, name, "reftable", "tables.list"),
    );
  }
  const fingerprint = JSON.stringify([names, await mapWorktreeMetadata(files, statFingerprint)]);
  const cache = getOrCreateGitMetadataCacheEntry(info);
  if (cache.worktrees?.fingerprint === fingerprint) return cache.worktrees.entries;
  const entries = await listGitWorktrees(root);
  cache.worktrees = { fingerprint, entries };
  return entries;
}

async function readWorktreePointer(file: string): Promise<string> {
  const info = await lstat(file);
  if (!info.isFile() || info.size > 64 * 1024) return "";
  return readFile(file, "utf8");
}

// Never walk up from a stale registration: a replacement directory might be inside
// the main checkout, or its .git file might belong to another linked worktree.
async function matchesWorktreeRegistration(root: string, commonDir: string, isMain: boolean) {
  const dotGit = path.join(root, ".git");
  if (path.relative(await realpath(root), root) !== "") return false;
  if (isMain && dotGit === commonDir) return (await lstat(dotGit)).isDirectory();
  const gitDir = parseGitDirFileContent(await readWorktreePointer(dotGit), root);
  if (!gitDir) return false;
  if (isMain) return gitDir === commonDir;
  if (
    path.dirname(gitDir) !== path.join(commonDir, "worktrees") ||
    path.relative(await realpath(gitDir), gitDir) !== ""
  ) {
    return false;
  }
  const [common, backlink] = await Promise.all([
    readWorktreePointer(path.join(gitDir, "commondir")),
    readWorktreePointer(path.join(gitDir, "gitdir")),
  ]);
  return (
    parseGitCommonDirContent(common, gitDir) === commonDir &&
    path.resolve(gitDir, backlink.replace(/\r?\n$/u, "")) === dotGit
  );
}

export async function readWorkspaceCheckouts(
  workspaceRoot: string,
  info?: GitDirInfo,
): Promise<DesktopGitSnapshot["worktrees"]> {
  const entries = await readRegisteredWorktrees(workspaceRoot, info);
  if (entries.length < 2) return;
  const root = await canonicalPath(workspaceRoot);
  const commonDir = info?.commonDir ?? (await resolveGitDirInfo(root))?.commonDir;
  if (!commonDir) return;
  const trees = await mapWorktreeMetadata(
    entries.filter((entry) => !entry.isBare),
    async (entry) => {
      const isMain = entry === entries[0];
      const valid = await matchesWorktreeRegistration(entry.path, commonDir, isMain).catch(
        () => false,
      );
      return {
        path: entry.path,
        ...(entry.branch ? { branch: entry.branch } : {}),
        isMain,
        isCurrent: false,
        ...(!valid ? { missing: true } : {}),
      };
    },
  );
  // Nested working trees share a prefix. The closest enclosing checkout owns this workspace.
  const current = trees
    .filter((tree) => !tree.missing && isPathInsideWorktree(root, tree.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (!current) return;
  current.isCurrent = true;
  return trees;
}

/** Claim an existing local branch, returning false only if another worktree owns it. */
export async function tryAddGitWorktreeForBranch(
  repoRoot: string,
  worktreePath: string,
  branch: string,
): Promise<boolean> {
  if (!branch || branch.startsWith("-")) {
    throw new Error(`Invalid local branch: ${branch}`);
  }

  // Two simultaneous Git processes can both pass Git's own checkout check before either
  // writes HEAD. Serialize just the claim, never the potentially slow naming request.
  return locks.request(`spirit:worktree:${repoRoot}:${branch}`, async () => {
    const ref = `refs/heads/${branch}`;
    const { stdout } = await runGit(repoRoot, [
      "for-each-ref",
      "--format=%(refname)%00%(objectname)%00%(worktreepath)",
      "--",
      ref,
    ]);
    // A pattern can match descendants. A tag or remote of the same name isn't a local branch.
    const [localRef, expectedHead, checkout] = stdout.trimEnd().split("\0");
    if (localRef !== ref) throw new Error(`Local branch not found: ${branch}`);
    if (checkout) return false;

    const parent = path.dirname(worktreePath);
    await mkdir(parent, { recursive: true });
    const target = path.join(await realpath(parent), path.basename(worktreePath));
    await mkdir(target);
    const created = await lstat(target, { bigint: true });
    const ownsDirectory = async () => {
      const now = await lstat(target, { bigint: true });
      return (
        now.isDirectory() && now.ino !== 0n && now.dev === created.dev && now.ino === created.ino
      );
    };
    let added = false;
    try {
      await runGit(repoRoot, ["worktree", "add", "--no-guess-remote", "--", target, branch]);
      added = true;
      // A branch deleted between the probe and add can resolve to a same-named tag instead.
      if ((await readBranchName(target)) !== branch) {
        throw new Error(`Worktree did not check out local branch: ${branch}`);
      }
      return true;
    } catch (error) {
      const entries = await listGitWorktrees(repoRoot).catch(() => undefined);
      const entry = entries?.find((tree) => path.relative(tree.path, target) === "");
      if (entries && !entry) {
        if (await ownsDirectory().catch(() => false)) await rmdir(target).catch(() => undefined);
        if (!added && entries.some((tree) => tree.branch === branch)) return false;
        throw error;
      }

      // A failing post-checkout hook can leave the branch registered. Git's normal
      // worktree remove protects tracked edits but can silently discard ignored files.
      const rollback = async () => {
        if (
          !expectedHead ||
          entry?.head !== expectedHead ||
          entry.branch !== (added ? undefined : branch)
        ) {
          return false;
        }
        if (!(await ownsDirectory())) return false;
        const info = await resolveGitDirInfo(repoRoot);
        if (!info || !(await matchesWorktreeRegistration(target, info.commonDir, false))) {
          return false;
        }
        const status = await runGit(target, [
          "status",
          "--porcelain",
          "--ignored",
          "--untracked-files=all",
          "--ignore-submodules=none",
        ]);
        if (status.stdout || status.stderr || !(await ownsDirectory())) return false;
        await runGit(repoRoot, ["worktree", "remove", "--", target]);
        return true;
      };
      if (await rollback().catch(() => false)) throw error;
      throw new Error(
        `${error instanceof Error ? error.message : error}\nWorktree ${entry ? "remains" : "may be"} registered at ${target}. Inspect it and save any files before using git worktree remove <path> to retry.`,
        { cause: error },
      );
    }
  });
}

export async function addGitWorktree(
  repoRoot: string,
  options: AddGitWorktreeOptions,
): Promise<void> {
  const worktreePath = path.resolve(options.worktreePath.trim());
  const branchName = options.branchName.trim();
  const baseBranch = options.baseBranch.trim();

  if (!branchName) {
    throw new Error("Branch name cannot be empty.");
  }
  if (!baseBranch) {
    throw new Error("Base branch cannot be empty.");
  }
  if (!isSpiritBranchName(branchName)) {
    throw new Error(`Branch name must match spirit/... format: ${branchName}`);
  }

  await mkdir(path.dirname(worktreePath), { recursive: true });
  await runGit(repoRoot, ["worktree", "add", "-b", branchName, "--", worktreePath, baseBranch]);
}

export async function removeGitWorktree(
  repoRoot: string,
  worktreePath: string,
  options: RemoveGitWorktreeOptions = {},
): Promise<void> {
  const resolvedPath = path.resolve(worktreePath.trim());
  if (!resolvedPath) {
    throw new Error("Worktree path cannot be empty.");
  }

  const args = ["worktree", "remove", resolvedPath];
  if (options.force === true) {
    args.push("--force");
  }
  await runGit(repoRoot, args);
}

export interface ReadWorktreeContextOptions {
  /** Reuse an already-known current branch instead of spawning `git branch --show-current`. */
  knownBranch?: string | null;
  /** Reuse pre-resolved `.git` directory info instead of walking the filesystem again. */
  gitDirInfo?: GitDirInfo;
}

export async function readWorktreeContext(
  workspaceRoot: string,
  options?: ReadWorktreeContextOptions,
): Promise<WorktreeContext> {
  try {
    const repoRootPromise = options?.gitDirInfo
      ? Promise.resolve(options.gitDirInfo.primaryRepoRoot)
      : resolvePrimaryRepoRoot(workspaceRoot);
    const branchPromise =
      options && "knownBranch" in options
        ? Promise.resolve(options.knownBranch ?? undefined)
        : readBranchName(workspaceRoot);
    const [repoRoot, branch, resolvedWorkspace] = await Promise.all([
      repoRootPromise,
      branchPromise,
      canonicalPath(workspaceRoot),
    ]);
    const resolvedRepoRoot = await canonicalPath(repoRoot);
    const isWorktree = resolvedWorkspace !== resolvedRepoRoot;

    if (!isWorktree) {
      return {
        isWorktree: false,
        repoRoot: resolvedRepoRoot,
        ...(branch ? { branch } : {}),
      };
    }

    const worktreeName = path.basename(resolvedWorkspace);
    return {
      isWorktree: true,
      repoRoot: resolvedRepoRoot,
      worktreeName,
      ...(branch ? { branch } : {}),
    };
  } catch {
    return { isWorktree: false };
  }
}

export function isGitMergeConflictError(message: string): boolean {
  return (
    /fix conflicts and then commit the result/i.test(message) ||
    /Automatic merge failed/i.test(message) ||
    /CONFLICT/i.test(message)
  );
}

export interface GitStatusSummary {
  isRepository: boolean;
  branch?: string;
  upstreamRemote?: string;
  upstreamBranch?: string;
  aheadCount: number;
  behindCount: number;
  hasChanges: boolean;
  needsPush: boolean;
  workingTreeLineDelta?: GitWorkingTreeLineDelta;
  isWorktree: boolean;
  worktreeName?: string;
  primaryRepoRoot?: string;
  changes: GitWorkingTreeChange[];
}

export interface GitWorktreeSummaryEntry extends GitWorktreeEntry {
  isMain: boolean;
  isBare: boolean;
}

export interface GitWorktreesSummary {
  isRepository: boolean;
  primaryRepoRoot?: string;
  currentWorkspaceRoot: string;
  worktrees: GitWorktreeSummaryEntry[];
}

function isPathInsideWorktree(canonicalWorkspace: string, canonicalWorktree: string): boolean {
  if (canonicalWorkspace === canonicalWorktree) {
    return true;
  }
  const prefix = canonicalWorktree.endsWith(path.sep)
    ? canonicalWorktree
    : `${canonicalWorktree}${path.sep}`;
  return canonicalWorkspace.startsWith(prefix);
}

/** Lightweight status summary for host RPCs: single porcelain v2 pass without branch enumeration. */
export async function readGitStatusSummary(workspaceRoot: string): Promise<GitStatusSummary> {
  const nonRepoStatus: GitStatusSummary = {
    isRepository: false,
    hasChanges: false,
    aheadCount: 0,
    behindCount: 0,
    needsPush: false,
    isWorktree: false,
    changes: [],
  };

  let gitDirInfo: GitDirInfo | undefined;
  if (!process.env.GIT_DIR) {
    const canonicalRoot = await canonicalPath(workspaceRoot);
    if (isInsideDotGitPath(canonicalRoot)) {
      return nonRepoStatus;
    }
    gitDirInfo = await resolveGitDirInfo(canonicalRoot);
    if (!gitDirInfo) {
      return nonRepoStatus;
    }
  }

  let statusOutput: string;
  let remotes: string[];
  let worktreeContext: WorktreeContext;
  try {
    const [statusResult, fetchedRemotes, fetchedWorktree] = await Promise.all([
      runGit(workspaceRoot, [
        "status",
        "--porcelain=v2",
        "--branch",
        "-z",
        "--untracked-files=all",
      ]),
      readCachedGitRemotes(workspaceRoot, gitDirInfo),
      readWorktreeContext(workspaceRoot, { knownBranch: null }),
    ]);
    statusOutput = statusResult.stdout;
    remotes = fetchedRemotes;
    worktreeContext = fetchedWorktree;
  } catch {
    return nonRepoStatus;
  }

  const parsedStatus = parseGitStatusPorcelainV2(statusOutput);
  const branch = parsedStatus.branch;
  const { upstreamRemote, upstreamBranch } = splitUpstreamRef(parsedStatus.upstream, remotes);
  const aheadCount = parsedStatus.aheadCount;
  const behindCount = parsedStatus.behindCount;
  const hasCommit = parsedStatus.hasCommit;
  const hasUpstream = Boolean(upstreamRemote && upstreamBranch);
  const pushRemote = resolveGitPushRemote(remotes, upstreamRemote);
  const needsPush = computeGitNeedsPush({
    hasUpstream,
    aheadCount,
    hasCommit,
    ...(pushRemote ? { pushRemote } : {}),
  });
  const hasChanges = parsedStatus.changes.length > 0;
  let workingTreeLineDelta: GitWorkingTreeLineDelta | undefined;
  if (hasChanges) {
    const untrackedPaths: string[] = [];
    let hasTrackedChanges = false;
    for (const change of parsedStatus.changes) {
      if (change.code === "??") {
        untrackedPaths.push(change.path);
      } else {
        hasTrackedChanges = true;
      }
    }
    workingTreeLineDelta = await readGitWorkingTreeLineDelta(workspaceRoot, {
      statusOutput,
      hasCommit,
      untrackedPaths,
      hasTrackedChanges,
    });
  }

  return {
    isRepository: true,
    ...(branch !== undefined ? { branch } : {}),
    ...(upstreamRemote !== undefined ? { upstreamRemote } : {}),
    ...(upstreamBranch !== undefined ? { upstreamBranch } : {}),
    aheadCount,
    behindCount,
    hasChanges,
    needsPush,
    ...(workingTreeLineDelta !== undefined ? { workingTreeLineDelta } : {}),
    isWorktree: worktreeContext.isWorktree,
    ...(worktreeContext.worktreeName !== undefined
      ? { worktreeName: worktreeContext.worktreeName }
      : {}),
    ...(worktreeContext.repoRoot !== undefined
      ? { primaryRepoRoot: worktreeContext.repoRoot }
      : {}),
    changes: parsedStatus.changes,
  };
}

/** Lightweight worktrees summary for host RPCs without building a full workspace snapshot. */
export async function readGitWorktreesSummary(workspaceRoot: string): Promise<GitWorktreesSummary> {
  const nonRepoWorktrees: GitWorktreesSummary = {
    isRepository: false,
    currentWorkspaceRoot: workspaceRoot,
    worktrees: [],
  };

  const canonicalRoot = await canonicalPath(workspaceRoot);
  if (!process.env.GIT_DIR) {
    if (isInsideDotGitPath(canonicalRoot) || !(await resolveGitDirInfo(canonicalRoot))) {
      return nonRepoWorktrees;
    }
  }

  try {
    if (process.env.GIT_DIR) {
      const { stdout: insideWorkTree } = await runGit(workspaceRoot, [
        "rev-parse",
        "--is-inside-work-tree",
      ]);
      if (insideWorkTree.trim() !== "true") {
        return nonRepoWorktrees;
      }
    }
    const primaryRepoRoot = await resolvePrimaryRepoRoot(workspaceRoot);
    const resolvedPrimaryRoot = path.resolve(primaryRepoRoot);
    const rawWorktrees = await listGitWorktrees(primaryRepoRoot);
    if (!process.env.GIT_DIR) {
      const canonicalWorktrees = await Promise.all(
        rawWorktrees.filter((entry) => !entry.isBare).map((entry) => canonicalPath(entry.path)),
      );
      if (!canonicalWorktrees.some((wt) => isPathInsideWorktree(canonicalRoot, wt))) {
        return nonRepoWorktrees;
      }
    }
    const worktrees = rawWorktrees.map((entry) => ({
      ...entry,
      isMain: path.resolve(entry.path) === resolvedPrimaryRoot,
      isBare: Boolean(entry.isBare),
    }));
    return {
      isRepository: true,
      primaryRepoRoot,
      currentWorkspaceRoot: workspaceRoot,
      worktrees,
    };
  } catch {
    return nonRepoWorktrees;
  }
}
