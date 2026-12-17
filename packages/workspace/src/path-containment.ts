import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const MAX_SYMLINK_HOPS = 40;
const AGENTS_DIR_NAME = ".agents";
const RULE_FILE_NAME = "AGENTS.md";
const SKILLS_DIR_NAME = "skills";

export interface PathContainmentOptions {
  /** Defaults to true on Windows and false on POSIX. */
  caseInsensitive?: boolean;
}

export interface IsWithinRootOptions extends PathContainmentOptions {
  /** Resolve both paths, including dangling links and existing ancestors. Defaults to true. */
  canonicalize?: boolean;
}

export interface SpiritManagedUserAreaContext {
  spiritDataDir: string;
  /** Defaults to ~/.agents. */
  userAgentsDir?: string | undefined;
}

function isWindowsStylePath(inputPath: string): boolean {
  return (
    /^[\\/]{2}\?[\\/]/u.test(inputPath) ||
    inputPath.startsWith("\\\\") ||
    /^[a-zA-Z]:[\\/]/u.test(inputPath)
  );
}

function stripWindowsExtendedPrefix(winSlashed: string): string {
  if (/^\\\\\?\\unc\\/iu.test(winSlashed)) {
    return `\\\\${winSlashed.slice("\\\\?\\UNC\\".length)}`;
  }
  if (winSlashed.startsWith("\\\\?\\")) {
    return winSlashed.slice("\\\\?\\".length);
  }
  return winSlashed;
}

function createEloopError(target: string): NodeJS.ErrnoException {
  const error = new Error(
    `ELOOP: too many symbolic links encountered, realpath '${target}'`,
  ) as NodeJS.ErrnoException;
  error.code = "ELOOP";
  error.path = target;
  return error;
}

/** Includes absolute and cross-drive results from path.relative. */
export function isRelativePathEscape(relative: string): boolean {
  return (
    relative === ".." ||
    relative.startsWith("../") ||
    relative.startsWith("..\\") ||
    path.isAbsolute(relative) ||
    /^[a-zA-Z]:[\\/]/u.test(relative)
  );
}

/**
 * Produces a normalized comparison key for an absolute or relative path.
 * Normalizes separators to `/`, resolves `.` / `..`, strips Windows `\\?\` and
 * `\\?\UNC\` extended prefixes, removes trailing slashes, and folds case when
 * `caseInsensitive` is enabled (default on `win32`).
 */
export function pathCompareKey(inputPath: string, options: PathContainmentOptions = {}): string {
  let normalized: string;
  if (isWindowsStylePath(inputPath)) {
    const winInput = stripWindowsExtendedPrefix(inputPath.replace(/\//gu, "\\"));
    normalized = path.win32.resolve(winInput).replace(/\\/gu, "/");
  } else {
    normalized = path.resolve(inputPath).replace(/\\/gu, "/");
  }

  normalized = normalized.replace(/\/+$/u, "");
  const caseInsensitive = options.caseInsensitive ?? process.platform === "win32";
  return caseInsensitive ? normalized.toLowerCase() : normalized;
}

/** Compare normalized paths lexically, including the prefix itself. */
export function pathHasPrefix(
  candidate: string,
  prefix: string,
  options: PathContainmentOptions = {},
): boolean {
  const candidateKey = pathCompareKey(candidate, options);
  const prefixKey = pathCompareKey(prefix, options);
  return candidateKey === prefixKey || candidateKey.startsWith(`${prefixKey}/`);
}

/** Follow dangling links and existing ancestors. Only missing paths tolerate resolution errors. */
export function canonicalizePath(target: string, depth = 0): string {
  const resolved = path.resolve(target);
  try {
    return realpathSync(resolved);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") {
      throw error;
    }
    let linkTarget: string | undefined;
    try {
      if (lstatSync(resolved).isSymbolicLink()) {
        linkTarget = readlinkSync(resolved);
      }
    } catch (statError) {
      if (!(statError instanceof Error) || !("code" in statError) || statError.code !== "ENOENT") {
        throw statError;
      }
    }
    if (linkTarget !== undefined) {
      if (depth >= MAX_SYMLINK_HOPS) {
        throw createEloopError(resolved);
      }
      const linkDir = realpathSync(path.dirname(resolved));
      return canonicalizePath(path.resolve(linkDir, linkTarget), depth + 1);
    }
    const parent = path.dirname(resolved);
    if (parent === resolved) {
      throw error;
    }
    return path.join(canonicalizePath(parent, depth), path.basename(resolved));
  }
}

/** Fall back to lexical resolution if filesystem traversal fails. */
export function canonicalPathOrResolved(inputPath: string): string {
  const resolved = path.resolve(inputPath);
  try {
    return canonicalizePath(resolved);
  } catch {
    return resolved;
  }
}

/** Resolve symlinks by default and deny access if canonicalization fails. */
export function isWithinRoot(
  candidate: string,
  root: string,
  options: IsWithinRootOptions = {},
): boolean {
  const canonicalize = options.canonicalize ?? true;
  if (!canonicalize) {
    return pathHasPrefix(candidate, root, options);
  }
  try {
    const resolvedCandidate = canonicalizePath(candidate);
    const resolvedRoot = canonicalizePath(root);
    return pathHasPrefix(resolvedCandidate, resolvedRoot, options);
  } catch {
    return false;
  }
}

/** User rules and skills managed by Spirit. */
export function resolveSpiritManagedUserAreaPaths(context: SpiritManagedUserAreaContext): string[] {
  const userAgentsDir = context.userAgentsDir ?? path.join(homedir(), AGENTS_DIR_NAME);
  return [
    path.join(context.spiritDataDir, RULE_FILE_NAME),
    path.join(userAgentsDir, RULE_FILE_NAME),
    path.join(context.spiritDataDir, SKILLS_DIR_NAME),
    path.join(userAgentsDir, SKILLS_DIR_NAME),
  ];
}

/** Apply the same symlink policy as isWithinRoot to all managed user areas. */
export function isInsideSpiritManagedUserArea(
  candidatePath: string,
  context: SpiritManagedUserAreaContext,
  options: IsWithinRootOptions = {},
): boolean {
  const canonicalize = options.canonicalize ?? true;
  if (!canonicalize) {
    return resolveSpiritManagedUserAreaPaths(context).some((allowed) =>
      pathHasPrefix(candidatePath, allowed, options),
    );
  }
  let resolvedCandidate: string;
  try {
    resolvedCandidate = canonicalizePath(candidatePath);
  } catch {
    return false;
  }
  return resolveSpiritManagedUserAreaPaths(context).some((allowed) => {
    try {
      const resolvedAllowed = canonicalizePath(allowed);
      return pathHasPrefix(resolvedCandidate, resolvedAllowed, options);
    } catch {
      return false;
    }
  });
}
