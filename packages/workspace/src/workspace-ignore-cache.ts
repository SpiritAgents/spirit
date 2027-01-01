import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import ignore, { type Ignore } from "ignore";

// `ignore` exports a CommonJS factory function whose type declaration collides with ESM default import typing under NodeNext.
const createIgnore = ignore as unknown as (options?: { allowRelativePaths?: boolean }) => Ignore;

const IGNORE_FILE_NAMES = [".gitignore", ".ignore"] as const;

export interface IgnoreMatcherEntry {
  baseRelPath: string;
  matcher: Ignore;
}

type IgnoreMatcherRead = IgnoreMatcherEntry | { retryPath: string } | undefined;

export function createIgnoreMatcherBatch(
  workspaceRoot: string,
  cache = new Map<string, IgnoreMatcherEntry[]>(),
) {
  const pending = new Set<string>();
  const has = (dir: string) => cache.has(dir) || pending.has(dir);
  return {
    has,
    add(dirRelPath: string): string {
      const path = dirRelPath.replace(/\\/gu, "/").trim();
      if (has(path)) {
        return path;
      }
      const dir = path.split("/").filter(Boolean).join("/");
      queueIgnoreDirectories(dir, pending, cache);
      return dir;
    },
    async load(): Promise<Map<string, IgnoreMatcherEntry[]>> {
      await loadIgnoreDirectories(workspaceRoot, pending, cache);
      return cache;
    },
  };
}

function parentDirectory(relativePath: string): string {
  const slash = relativePath.lastIndexOf("/");
  return slash < 0 ? "" : relativePath.slice(0, slash);
}

// Queue parents before their children so rules can load concurrently but still
// inherit in order. Stop at an ancestor already queued or loaded for this scan.
function queueIgnoreDirectories(
  dir: string,
  pending: Set<string>,
  cache: Map<string, IgnoreMatcherEntry[]>,
): void {
  const missing: string[] = [];
  while (!cache.has(dir) && !pending.has(dir)) {
    missing.push(dir);
    if (!dir) {
      break;
    }
    dir = parentDirectory(dir);
  }
  for (let index = missing.length - 1; index >= 0; index -= 1) {
    pending.add(missing[index]!);
  }
}

async function loadIgnoreDirectories(
  workspaceRoot: string,
  pending: Set<string>,
  cache: Map<string, IgnoreMatcherEntry[]>,
): Promise<void> {
  // Each directory probes two files. Bound both open descriptors and pending
  // promises regardless of the total number of directories in a workspace.
  const batchSize = 16;
  const directories = Array.from(pending);
  for (let offset = 0; offset < directories.length; offset += batchSize) {
    const batch = directories.slice(offset, offset + batchSize);
    const loaded = await Promise.all(batch.map((dir) => readIgnoreMatchers(workspaceRoot, dir)));
    for (let index = 0; index < batch.length; index += 1) {
      const dir = batch[index]!;
      const inherited = cache.get(parentDirectory(dir)) ?? [];
      const own: IgnoreMatcherEntry[] = [];
      // The batch has released its descriptors. Retry exhausted reads once,
      // one file at a time, in the original rule precedence order.
      for (const read of loaded[index]!) {
        const entry =
          read && "retryPath" in read ? await readIgnoreMatcher(read.retryPath, dir) : read;
        if (entry && "matcher" in entry) {
          own.push(entry);
        }
      }
      cache.set(dir, own.length === 0 ? inherited : [...inherited, ...own]);
    }
  }
}

function readIgnoreMatchers(
  workspaceRoot: string,
  currentDirRelPath: string,
): Promise<IgnoreMatcherRead[]> {
  const reads: Array<Promise<IgnoreMatcherRead>> = [];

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

  return Promise.all(reads);
}

async function readIgnoreMatcher(
  absolutePath: string,
  baseRelPath: string,
): Promise<IgnoreMatcherRead> {
  let content: string;
  try {
    content = await readFile(absolutePath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "EMFILE" || code === "ENFILE") {
      return { retryPath: absolutePath };
    }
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
