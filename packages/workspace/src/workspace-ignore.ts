import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";

import { createIgnoreMatcherBatch, type IgnoreMatcherEntry } from "./workspace-ignore-cache.js";

export interface WorkspaceExplorerIgnoreEntry {
  name: string;
  kind: "file" | "dir";
}

function joinWorkspaceRelativePath(parentRelPath: string, name: string): string {
  const normalizedParent = parentRelPath.replace(/\\/gu, "/").trim();
  if (!normalizedParent) {
    return name;
  }
  return `${normalizedParent}/${name}`;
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

  const paths = entries.map((entry) => explorerEntryGitCheckIgnorePath(parentRelPath, entry));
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
  return entries.map((entry) => {
    const relativePath = joinWorkspaceRelativePath(parentRelPath, entry.name);
    return shouldIgnoreWorkspacePath(relativePath, entry.kind === "dir", matchers);
  });
}

export async function cachedIgnoreMatchersForRelativeDir(
  workspaceRoot: string,
  dirRelPath: string,
  cache?: Map<string, IgnoreMatcherEntry[]>,
): Promise<IgnoreMatcherEntry[]> {
  const batch = createIgnoreMatcherBatch(workspaceRoot, cache);
  const directory = batch.add(dirRelPath);
  const matchers = await batch.load();
  return matchers.get(directory)!;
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
  const batch = createIgnoreMatcherBatch(workspaceRoot);
  const parents: string[] = [];
  const paths = relativePaths.map((path) => {
    const normalized = path.replace(/\\/gu, "/");
    const slashIndex = normalized.lastIndexOf("/");
    const parent = slashIndex >= 0 ? normalized.slice(0, slashIndex) : "";
    // Resolve the key in input order. A later nested path can introduce a
    // verbatim ancestor whose name ends in whitespace.
    parents.push(batch.has(parent) ? parent : batch.add(parent));
    return normalized;
  });
  const cache = await batch.load();
  return paths.filter(
    (path, index) => !shouldIgnoreWorkspacePath(path, false, cache.get(parents[index]!)!),
  );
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
