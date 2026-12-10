import { execFile } from "node:child_process";
import { readFileSync, realpathSync, statSync, type Dirent } from "node:fs";
import { mkdir, open, readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const GIT_MAX_BUFFER = 4 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8_000;
const LINE_COUNT_CHUNK_BYTES = 64 * 1024;
const LINE_COUNT_CONCURRENCY = 8;
export const MAX_UNTRACKED_LINE_COUNT_BYTES = 1024 * 1024;
const GIT_METADATA_CACHE_MAX_REPOS = 64;
const MAX_REFS_HEADS_DIRS = 256;
const BASE_SENSITIVITY_COLLATOR = new Intl.Collator(undefined, { sensitivity: "base" });

import type { WorkLocationKind } from "@spiritagent/api/types";

export interface GitCheckoutOptions {
  discardLocalChanges?: boolean;
}

export interface GitWorkspaceSnapshot {
  isRepository: boolean;
  hasChanges: boolean;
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

/** Parsed from the first line of `git status -sb` (`## …`). */
export interface ParsedGitStatusBranchLine {
  localBranch?: string;
  upstreamRemote?: string;
  upstreamBranch?: string;
  aheadCount: number;
  behindCount: number;
}

export function parseGitShortBranchLine(line: string): ParsedGitStatusBranchLine | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("## ")) {
    return null;
  }

  let branchPart = trimmed.slice(3).trim();
  let bracketPart = "";
  const bracketStart = branchPart.indexOf(" [");
  if (bracketStart >= 0) {
    bracketPart = branchPart.slice(bracketStart + 2);
    if (bracketPart.endsWith("]")) {
      bracketPart = bracketPart.slice(0, -1);
    }
    branchPart = branchPart.slice(0, bracketStart).trim();
  }

  let localBranch: string | undefined;
  let upstreamRemote: string | undefined;
  let upstreamBranch: string | undefined;
  const ellipsis = branchPart.indexOf("...");
  if (ellipsis >= 0) {
    localBranch = branchPart.slice(0, ellipsis) || undefined;
    const upstream = branchPart.slice(ellipsis + 3);
    const slash = upstream.indexOf("/");
    if (slash >= 0) {
      upstreamRemote = upstream.slice(0, slash) || undefined;
      upstreamBranch = upstream.slice(slash + 1) || undefined;
    }
  } else {
    localBranch = branchPart || undefined;
  }

  let aheadCount = 0;
  let behindCount = 0;
  for (const segment of bracketPart
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)) {
    const aheadMatch = /^ahead (\d+)$/u.exec(segment);
    const behindMatch = /^behind (\d+)$/u.exec(segment);
    if (aheadMatch) {
      aheadCount = Number(aheadMatch[1]);
    }
    if (behindMatch) {
      behindCount = Number(behindMatch[1]);
    }
  }

  return {
    ...(localBranch ? { localBranch } : {}),
    ...(upstreamRemote ? { upstreamRemote } : {}),
    ...(upstreamBranch ? { upstreamBranch } : {}),
    aheadCount,
    behindCount,
  };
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

function renderGitError(error: unknown): string {
  if (typeof error !== "object" || error === null) {
    return String(error);
  }

  const stdout =
    typeof (error as { stdout?: unknown }).stdout === "string"
      ? (error as { stdout: string }).stdout.trim()
      : "";
  const stderr =
    typeof (error as { stderr?: unknown }).stderr === "string"
      ? (error as { stderr: string }).stderr.trim()
      : "";
  const message = error instanceof Error ? error.message.trim() : String(error);
  return stderr || stdout || message;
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

async function runGit(
  workspaceRoot: string,
  args: string[],
): Promise<{ stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync("git", args, {
      cwd: workspaceRoot,
      windowsHide: true,
      maxBuffer: GIT_MAX_BUFFER,
    });
    return {
      stdout: result.stdout,
      stderr: result.stderr,
    };
  } catch (error) {
    const message = renderGitError(error);
    throw new Error(`git ${args.join(" ")} failed: ${message}`, { cause: error });
  }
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

export async function readGitBranchLabelForBasicInfo(workspaceRoot: string): Promise<string> {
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

interface GitDirInfo {
  gitDir: string;
  commonDir: string;
  primaryRepoRoot: string;
}

interface CachedGitMetadataEntry {
  primaryRepoRoot: string;
  branchesFingerprint?: string;
  branches?: string[];
  remotesFingerprint?: string;
  remotes?: string[];
  defaultBranchFingerprint?: string;
  defaultBranch?: string;
}

const gitMetadataCache = new Map<string, CachedGitMetadataEntry>();

export function clearGitMetadataCache(repoPath?: string): void {
  if (!repoPath) {
    gitMetadataCache.clear();
    return;
  }
  const resolved = path.resolve(repoPath);
  const addTarget = (targets: Set<string>, candidate: string): void => {
    const abs = path.resolve(candidate);
    targets.add(abs);
    try {
      targets.add(realpathSync(abs));
    } catch {
      // Path may not exist yet or was already deleted.
    }
  };
  const targets = new Set<string>();
  addTarget(targets, resolved);
  const dotGitPath = path.join(resolved, ".git");
  addTarget(targets, dotGitPath);
  try {
    if (statSync(dotGitPath).isFile()) {
      const firstLine = readFileSync(dotGitPath, "utf8").split(/\r?\n/u, 1)[0] ?? "";
      if (firstLine.startsWith("gitdir:")) {
        const rawGitDir = firstLine.slice("gitdir:".length).replace(/^[ \t]+/u, "");
        if (rawGitDir) {
          const resolvedGitDir = path.resolve(resolved, rawGitDir);
          addTarget(targets, resolvedGitDir);
          try {
            const commonLine =
              readFileSync(path.join(resolvedGitDir, "commondir"), "utf8").split(/\r?\n/u, 1)[0] ??
              "";
            const rawCommonDir = commonLine.replace(/^[ \t]+/u, "");
            if (rawCommonDir) {
              const resolvedCommonDir = path.resolve(resolvedGitDir, rawCommonDir);
              addTarget(targets, resolvedCommonDir);
              if (path.basename(resolvedCommonDir).toLowerCase() === ".git") {
                addTarget(targets, path.dirname(resolvedCommonDir));
              }
            }
          } catch {
            // Submodule or non-worktree gitdir file without commondir.
          }
        }
      }
    }
  } catch {
    // `.git` missing or unreadable.
  }
  for (const [key, entry] of gitMetadataCache) {
    if (targets.has(key) || targets.has(entry.primaryRepoRoot)) {
      gitMetadataCache.delete(key);
    }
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

async function resolveGitDirInfo(workspaceRoot: string): Promise<GitDirInfo | undefined> {
  let currentDir = path.resolve(workspaceRoot);

  while (true) {
    const dotGitPath = path.join(currentDir, ".git");
    try {
      const info = await stat(dotGitPath);
      if (info.isDirectory()) {
        const gitDir = await canonicalPath(dotGitPath);
        return {
          gitDir,
          commonDir: gitDir,
          primaryRepoRoot: path.dirname(gitDir),
        };
      }
      if (info.isFile()) {
        const content = await readFile(dotGitPath, "utf8");
        const firstLine = content.split(/\r?\n/u, 1)[0] ?? "";
        if (!firstLine.startsWith("gitdir:")) {
          return undefined;
        }
        const rawGitDir = firstLine.slice("gitdir:".length).replace(/^[ \t]+/u, "");
        if (!rawGitDir) {
          return undefined;
        }
        const gitDir = await canonicalPath(path.resolve(currentDir, rawGitDir));
        let commonDir = gitDir;
        try {
          const commonDirContent = await readFile(path.join(gitDir, "commondir"), "utf8");
          const rawCommonDir = (commonDirContent.split(/\r?\n/u, 1)[0] ?? "").replace(
            /^[ \t]+/u,
            "",
          );
          if (rawCommonDir) {
            commonDir = await canonicalPath(path.resolve(gitDir, rawCommonDir));
          }
        } catch {
          // Non-worktree gitdir files (e.g. submodules) have no commondir file.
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
      // No .git at this level; walk up.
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

async function readBranchesFingerprint(gitDirInfo: GitDirInfo): Promise<string | undefined> {
  const [headFp, packedRefsFp, reftableFp, refsHeadsFp] = await Promise.all([
    statFingerprint(path.join(gitDirInfo.gitDir, "HEAD")),
    statFingerprint(path.join(gitDirInfo.commonDir, "packed-refs")),
    statFingerprint(path.join(gitDirInfo.commonDir, "reftable", "tables.list")),
    fingerprintRefsHeadsTree(path.join(gitDirInfo.commonDir, "refs", "heads")),
  ]);
  if (refsHeadsFp === undefined) {
    return undefined;
  }
  return `${headFp}|${packedRefsFp}|${reftableFp}|${refsHeadsFp}`;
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
    "--format=%(refname:short)",
    "refs/heads",
  ]);
  return stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

async function readCachedLocalBranchRefs(
  workspaceRoot: string,
  gitDirInfo: GitDirInfo | undefined,
): Promise<string[]> {
  if (!gitDirInfo) {
    return readLocalBranchRefs(workspaceRoot);
  }
  const fingerprint = await readBranchesFingerprint(gitDirInfo);
  if (fingerprint === undefined) {
    return readLocalBranchRefs(workspaceRoot);
  }
  const cacheEntry = getOrCreateGitMetadataCacheEntry(gitDirInfo);
  if (cacheEntry.branches && cacheEntry.branchesFingerprint === fingerprint) {
    return cacheEntry.branches;
  }
  const branches = await readLocalBranchRefs(workspaceRoot);
  cacheEntry.branchesFingerprint = fingerprint;
  cacheEntry.branches = branches;
  return branches;
}

async function readCachedGitRemotes(
  workspaceRoot: string,
  gitDirInfo: GitDirInfo | undefined,
): Promise<string[]> {
  if (!gitDirInfo) {
    return listGitRemotes(workspaceRoot);
  }
  const fingerprint = await readRemotesFingerprint(gitDirInfo);
  const cacheEntry = getOrCreateGitMetadataCacheEntry(gitDirInfo);
  if (cacheEntry.remotes && cacheEntry.remotesFingerprint === fingerprint) {
    return cacheEntry.remotes;
  }
  const remotes = await listGitRemotes(workspaceRoot);
  cacheEntry.remotesFingerprint = fingerprint;
  cacheEntry.remotes = remotes;
  return remotes;
}

export async function listGitBranches(workspaceRoot: string): Promise<string[]> {
  const [currentBranch, gitDirInfo] = await Promise.all([
    readBranchName(workspaceRoot),
    resolveGitDirInfo(workspaceRoot),
  ]);
  const branches = await readCachedLocalBranchRefs(workspaceRoot, gitDirInfo);
  return sortBranches(branches, currentBranch);
}

export async function checkoutGitBranch(
  workspaceRoot: string,
  branch: string,
  options: GitCheckoutOptions = {},
): Promise<void> {
  const normalized = branch.trim();
  if (!normalized) {
    throw new Error("Branch name cannot be empty.");
  }

  const args = options.discardLocalChanges
    ? ["checkout", "-f", normalized]
    : ["checkout", normalized];

  try {
    await runGit(workspaceRoot, args);
  } catch (error) {
    const message = renderGitError(error);
    if (!options.discardLocalChanges && isGitCheckoutBlockedByLocalChanges(message)) {
      throw new GitCheckoutBlockedError(message);
    }
    throw new Error(`git ${args.join(" ")} failed: ${message}`, { cause: error });
  }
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

/** Parses `git status --porcelain=v1 -z` without unquoting or trimming paths. */
export function parseGitStatusPorcelain(stdout: string): GitWorkingTreeChange[] {
  const changes: GitWorkingTreeChange[] = [];
  const records = stdout.split("\0");
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!;
    if (record.length < 4) {
      continue;
    }

    const indexStatus = record[0]!;
    const worktreeStatus = record[1]!;
    const path = record.slice(3);
    // In -z mode a rename or copy lists the destination before the source.
    const statuses = record.slice(0, 2);
    const previousPath = /[RC]/u.test(statuses) ? records[++index] : undefined;

    changes.push({
      path,
      indexStatus,
      worktreeStatus,
      code: statuses.trim() || " ",
      ...(previousPath ? { previousPath } : {}),
    });
  }

  changes.sort((left, right) => BASE_SENSITIVITY_COLLATOR.compare(left.path, right.path));
  return changes;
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

/** Parses `git status --porcelain=v2 --branch -z` without unquoting or trimming paths. */
export function parseGitStatusPorcelainV2(stdout: string): ParsedGitStatusPorcelainV2 {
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

  changes.sort((left, right) => BASE_SENSITIVITY_COLLATOR.compare(left.path, right.path));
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
      return 0;
    }

    const handle = await open(absolutePath, "r");
    try {
      const headerLength = Math.min(info.size, BINARY_SNIFF_BYTES);
      const buffer = Buffer.allocUnsafe(Math.min(info.size, LINE_COUNT_CHUNK_BYTES));
      const firstRead = await handle.read(buffer, 0, headerLength, 0);
      if (firstRead.bytesRead === 0) {
        return 0;
      }

      const headerSlice = buffer.subarray(0, firstRead.bytesRead);
      // Git's default binary detection checks the first 8,000 bytes for NUL.
      if (headerSlice.includes(0)) {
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
      return lines;
    } finally {
      await handle.close();
    }
  } catch {
    return 0;
  }
}

async function sumUntrackedFileLines(
  repoRoot: string,
  untrackedPaths: readonly string[],
): Promise<number> {
  if (untrackedPaths.length === 0) {
    return 0;
  }
  let nextIndex = 0;
  let total = 0;
  const workerCount = Math.min(LINE_COUNT_CONCURRENCY, untrackedPaths.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < untrackedPaths.length) {
        const currentIndex = nextIndex;
        nextIndex += 1;
        const lines = await countTextFileLines(path.join(repoRoot, untrackedPaths[currentIndex]!));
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
  let delta: GitWorkingTreeLineDelta = { added: 0, removed: 0 };

  const shouldDiffTracked = options.hasTrackedChanges ?? true;
  if (shouldDiffTracked) {
    if (options.hasCommit) {
      const { stdout } = await runGit(repoRoot, ["diff", "--numstat", "HEAD"]);
      delta = parseGitDiffNumstat(stdout);
    } else {
      const [{ stdout: unstaged }, { stdout: staged }] = await Promise.all([
        runGit(repoRoot, ["diff", "--numstat"]),
        runGit(repoRoot, ["diff", "--cached", "--numstat"]),
      ]);
      delta = sumGitWorkingTreeLineDelta(
        parseGitDiffNumstat(unstaged),
        parseGitDiffNumstat(staged),
      );
    }
  }

  const untrackedPaths =
    options.untrackedPaths ??
    parseGitStatusPorcelain(options.statusOutput)
      .filter((change) => change.code === "??")
      .map((change) => change.path);

  delta.added += await sumUntrackedFileLines(repoRoot, untrackedPaths);
  return delta;
}

export async function readGitWorkspaceSnapshot(repoRoot: string): Promise<GitWorkspaceSnapshot> {
  const emptySnapshot = (): GitWorkspaceSnapshot => ({
    isRepository: false,
    hasChanges: false,
    branches: [],
    aheadCount: 0,
    behindCount: 0,
    needsPush: false,
  });

  try {
    const [{ stdout: statusOutput }, gitDirInfo] = await Promise.all([
      runGit(repoRoot, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"]),
      resolveGitDirInfo(repoRoot),
    ]);

    const parsedStatus = parseGitStatusPorcelainV2(statusOutput);
    const [rawBranches, remotes] = await Promise.all([
      readCachedLocalBranchRefs(repoRoot, gitDirInfo),
      readCachedGitRemotes(repoRoot, gitDirInfo),
    ]);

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

export async function pushGitBranch(
  workspaceRoot: string,
  options: PushGitBranchOptions = {},
): Promise<void> {
  const snapshot = await readGitWorkspaceSnapshot(workspaceRoot);
  if (!snapshot.isRepository) {
    throw new Error("Not a git repository");
  }

  const branch = options.branch?.trim() || snapshot.branch;
  if (!branch) {
    throw new Error("No branch to push");
  }

  const remote = options.remote?.trim() || snapshot.pushRemote;
  if (!remote) {
    throw new Error("No git remote configured");
  }

  await runGit(workspaceRoot, ["push", "-u", remote, branch]);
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
  const asPosix = normalized.replace(/\\/g, "/");
  const match = asPosix.match(/^(.+)\.worktrees\/[^/]+$/u);
  if (match?.[1]) {
    return path.resolve(match[1]);
  }
  return normalized;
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

export async function resolveDefaultBranch(repoRoot: string): Promise<string> {
  const gitDirInfo = await resolveGitDirInfo(repoRoot);
  let defaultBranchFingerprint: string | undefined;
  let cacheEntry: CachedGitMetadataEntry | undefined;

  if (gitDirInfo) {
    const [branchesFp, originHeadFp] = await Promise.all([
      readBranchesFingerprint(gitDirInfo),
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
    const branches = await readCachedLocalBranchRefs(repoRoot, gitDirInfo);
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
  await runGit(repoRoot, ["worktree", "add", "-b", branchName, worktreePath, baseBranch]);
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
}

export async function readWorktreeContext(
  workspaceRoot: string,
  options?: ReadWorktreeContextOptions,
): Promise<WorktreeContext> {
  try {
    const repoRoot = await resolvePrimaryRepoRoot(workspaceRoot);
    const branch =
      options && "knownBranch" in options
        ? (options.knownBranch ?? undefined)
        : await readBranchName(workspaceRoot);
    const resolvedWorkspace = await canonicalPath(workspaceRoot);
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

export async function mergeSpiritBranchToMain(repoRoot: string, branchName: string): Promise<void> {
  const normalizedBranch = branchName.trim();
  if (!normalizedBranch) {
    throw new Error("Branch name cannot be empty.");
  }
  if (!isSpiritBranchName(normalizedBranch)) {
    throw new Error(`Branch name must match spirit/... format: ${normalizedBranch}`);
  }

  const snapshot = await readGitWorkspaceSnapshot(repoRoot);
  if (!snapshot.isRepository) {
    throw new Error("Primary repository is not a Git repository.");
  }
  if (snapshot.hasChanges) {
    throw new Error("Primary repository has uncommitted changes. Commit or stash before merging.");
  }

  const defaultBranch = await resolveDefaultBranch(repoRoot);
  if (snapshot.branch !== defaultBranch) {
    await checkoutGitBranch(repoRoot, defaultBranch);
  }

  try {
    await runGit(repoRoot, ["merge", "--no-edit", normalizedBranch]);
  } catch (error) {
    const message = renderGitError(error);
    if (isGitMergeConflictError(message)) {
      try {
        await runGit(repoRoot, ["merge", "--abort"]);
      } catch {
        // best effort
      }
      throw new Error(`Merge failed due to conflicts: ${message}`, { cause: error });
    }
    throw new Error(`git merge ${normalizedBranch} failed: ${message}`, { cause: error });
  }
}
