import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";

import ignore, { type Ignore } from "ignore";

// `ignore` exports a CommonJS factory function whose type declaration collides with ESM default import typing under NodeNext.
const createIgnore = ignore as unknown as (options?: { allowRelativePaths?: boolean }) => Ignore;

const IGNORE_FILE_NAMES = [".gitignore", ".ignore"] as const;

export interface WorkspaceExplorerIgnoreEntry {
  name: string;
  kind: "file" | "dir";
}

interface IgnoreMatcherEntry {
  baseRelPath: string;
  matcher: Ignore;
}

function joinWorkspaceRelativePath(parentRelPath: string, name: string): string {
  return parentRelPath ? `${parentRelPath}/${name}` : name;
}

function normalizeExplorerParent(parentRelPath: string): string {
  return parentRelPath.replace(/\\/gu, "/").trim();
}

function explorerEntryGitCheckIgnorePath(
  parentRelPath: string,
  entry: WorkspaceExplorerIgnoreEntry,
): string {
  const relativePath = joinWorkspaceRelativePath(parentRelPath, entry.name);
  return entry.kind === "dir" ? `${relativePath}/` : relativePath;
}

export interface ResolveWorkspaceExplorerIgnoreFlagsOptions {
  /** Explorer hot path: prefer in-process ignore matching to avoid spawning git check-ignore every time. */
  preferInProcess?: boolean;
}

export async function resolveWorkspaceExplorerIgnoreFlags(
  workspaceRoot: string,
  parentRelPath: string,
  entries: readonly WorkspaceExplorerIgnoreEntry[],
  options?: ResolveWorkspaceExplorerIgnoreFlagsOptions,
): Promise<boolean[]> {
  if (entries.length === 0) {
    return [];
  }

  if (options?.preferInProcess === true) {
    try {
      return await resolveViaIgnoreLibrary(workspaceRoot, parentRelPath, entries);
    } catch {
      // Non-blocking: fall back to git when in-process matching fails.
    }
    try {
      const viaGit = await resolveViaGitCheckIgnore(workspaceRoot, parentRelPath, entries);
      if (viaGit !== null) {
        return viaGit;
      }
    } catch {
      // Non-blocking
    }
    return entries.map(() => false);
  }

  try {
    const viaGit = await resolveViaGitCheckIgnore(workspaceRoot, parentRelPath, entries);
    if (viaGit !== null) {
      return viaGit;
    }
  } catch {
    // Non-blocking: fall back to the ignore library when git evaluation fails.
  }

  try {
    return await resolveViaIgnoreLibrary(workspaceRoot, parentRelPath, entries);
  } catch {
    return entries.map(() => false);
  }
}

async function resolveViaGitCheckIgnore(
  workspaceRoot: string,
  parentRelPath: string,
  entries: readonly WorkspaceExplorerIgnoreEntry[],
): Promise<boolean[] | null> {
  try {
    await stat(resolve(workspaceRoot, ".git"));
  } catch {
    return null;
  }

  const parent = normalizeExplorerParent(parentRelPath);
  const paths = entries.map((entry) => explorerEntryGitCheckIgnorePath(parent, entry));
  const stdin = `${paths.join("\0")}\0`;

  let stdout: string;
  try {
    stdout = await runGitCheckIgnoreStdin(workspaceRoot, stdin);
  } catch {
    return null;
  }

  const ignoredPaths = new Set(
    stdout
      .split("\0")
      .filter((entry) => entry.length > 0)
      .map((entry) => entry.replace(/\\/gu, "/")),
  );

  return paths.map((path) => ignoredPaths.has(path));
}

function runGitCheckIgnoreStdin(workspaceRoot: string, stdin: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("git", ["check-ignore", "-z", "--stdin"], {
      cwd: workspaceRoot,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0 || code === 1) {
        resolvePromise(stdout);
        return;
      }
      reject(new Error(stderr.trim() || `git check-ignore exited with code ${String(code)}`));
    });

    // If git exits without reading stdin (e.g. "not a git repository"), the
    // pending write raises EPIPE on the stdin stream. The promise outcome is
    // already owned by the close/error handlers above, so swallow it here to
    // keep the stream error from surfacing as an uncaught exception.
    child.stdin.on("error", () => {});
    child.stdin.write(stdin);
    child.stdin.end();
  });
}

async function resolveViaIgnoreLibrary(
  workspaceRoot: string,
  parentRelPath: string,
  entries: readonly WorkspaceExplorerIgnoreEntry[],
): Promise<boolean[]> {
  const matcherCache = new Map<string, IgnoreMatcherEntry[]>();
  const matchers = await cachedIgnoreMatchersForRelativeDir(
    workspaceRoot,
    parentRelPath,
    matcherCache,
  );
  if (matchers.length === 0) {
    return entries.map(() => false);
  }

  const parent = normalizeExplorerParent(parentRelPath);
  return entries.map((entry) => {
    const relativePath = joinWorkspaceRelativePath(parent, entry.name);
    return shouldIgnoreWorkspacePath(relativePath, entry.kind === "dir", matchers);
  });
}

export async function cachedIgnoreMatchersForRelativeDir(
  workspaceRoot: string,
  dirRelPath: string,
  cache?: Map<string, IgnoreMatcherEntry[]>,
): Promise<IgnoreMatcherEntry[]> {
  const normalizedRaw = dirRelPath.replace(/\\/gu, "/").trim();
  const segments = normalizedRaw
    ? normalizedRaw.split("/").filter((segment) => segment.length > 0)
    : [];
  const normalizedDirRelPath = segments.join("/");
  const cached = cache?.get(normalizedDirRelPath);
  if (cached) {
    return cached;
  }

  // Build ancestor chain from root ("") down to normalizedDirRelPath and reuse the deepest
  // cached ancestor instead of re-reading and recompiling root + parent ignore files O(D) times.
  const prefixes: string[] = [""];
  let current = "";
  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment;
    prefixes.push(current);
  }

  let inheritedIndex = prefixes.length - 1;
  let matchers: IgnoreMatcherEntry[] = [];
  while (inheritedIndex >= 0) {
    const existing = cache?.get(prefixes[inheritedIndex]!);
    if (existing !== undefined) {
      matchers = existing;
      break;
    }
    inheritedIndex -= 1;
  }

  const missingPrefixes = prefixes.slice(inheritedIndex + 1);
  if (missingPrefixes.length > 0) {
    const loaded = await Promise.all(
      missingPrefixes.map((prefix) => readIgnoreMatchers(workspaceRoot, prefix)),
    );
    for (let index = 0; index < missingPrefixes.length; index += 1) {
      const own = loaded[index]!;
      if (own.length > 0) {
        matchers = matchers.length > 0 ? [...matchers, ...own] : own;
      }
      cache?.set(missingPrefixes[index]!, matchers);
    }
  }

  return matchers;
}

async function readIgnoreMatchers(
  workspaceRoot: string,
  currentDirRelPath: string,
): Promise<IgnoreMatcherEntry[]> {
  const reads: Array<Promise<IgnoreMatcherEntry | undefined>> = [];

  if (!currentDirRelPath) {
    // Repository-local excludes have lower precedence than .gitignore rules.
    reads.push(readIgnoreMatcher(resolve(workspaceRoot, ".git", "info", "exclude"), ""));
  }

  const dirSegments = currentDirRelPath ? currentDirRelPath.split("/") : [];
  for (const ignoreFileName of IGNORE_FILE_NAMES) {
    const ignoreFileAbsolutePath =
      dirSegments.length > 0
        ? resolve(workspaceRoot, ...dirSegments, ignoreFileName)
        : resolve(workspaceRoot, ignoreFileName);
    reads.push(readIgnoreMatcher(ignoreFileAbsolutePath, currentDirRelPath));
  }

  const loaded = await Promise.all(reads);
  const matchers: IgnoreMatcherEntry[] = [];
  for (const matcher of loaded) {
    if (matcher) {
      matchers.push(matcher);
    }
  }

  return matchers;
}

async function readIgnoreMatcher(
  absolutePath: string,
  baseRelPath: string,
): Promise<IgnoreMatcherEntry | undefined> {
  let content: string;
  try {
    content = await readFile(absolutePath, "utf8");
  } catch {
    return undefined;
  }

  const patterns = content
    .split(/\r?\n/u)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
  if (patterns.length === 0) {
    return undefined;
  }

  return {
    baseRelPath,
    matcher: createIgnore({ allowRelativePaths: true }).add(patterns),
  };
}

export function shouldIgnoreWorkspacePath(
  relativePath: string,
  isDirectory: boolean,
  matchers: readonly IgnoreMatcherEntry[],
): boolean {
  let ignored = false;
  const pathWithDirectorySuffix = isDirectory ? `${relativePath}/` : relativePath;

  for (const entry of matchers) {
    const matcherRelativePath = relativePathFromMatcherBase(
      entry.baseRelPath,
      pathWithDirectorySuffix,
    );
    if (!matcherRelativePath) {
      continue;
    }

    const result = entry.matcher.test(matcherRelativePath);
    if (result.ignored) {
      ignored = true;
    }
    if (result.unignored) {
      ignored = false;
    }
  }

  return ignored;
}

export async function filterWorkspaceFilePathsByIgnore(
  workspaceRoot: string,
  relativePaths: readonly string[],
): Promise<string[]> {
  const matcherCache = new Map<string, IgnoreMatcherEntry[]>();
  const kept: string[] = [];

  for (const relativePath of relativePaths) {
    const normalized = relativePath.replace(/\\/gu, "/");
    const slashIndex = normalized.lastIndexOf("/");
    const parentDirRelPath = slashIndex >= 0 ? normalized.slice(0, slashIndex) : "";
    const matchers =
      matcherCache.get(parentDirRelPath) ??
      (await cachedIgnoreMatchersForRelativeDir(workspaceRoot, parentDirRelPath, matcherCache));
    if (!shouldIgnoreWorkspacePath(normalized, false, matchers)) {
      kept.push(normalized);
    }
  }

  return kept;
}

function relativePathFromMatcherBase(
  baseRelPath: string,
  targetRelativePath: string,
): string | undefined {
  if (!baseRelPath) {
    return targetRelativePath;
  }

  if (targetRelativePath === `${baseRelPath}/`) {
    return undefined;
  }

  if (!targetRelativePath.startsWith(`${baseRelPath}/`)) {
    return undefined;
  }

  return targetRelativePath.slice(baseRelPath.length + 1);
}
