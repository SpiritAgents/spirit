import { spawn } from "node:child_process";
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

import { Ignore as GlobIgnore, glob as globPaths } from "glob";

import type { GrepToolOutputMode } from "@spiritagent/api/tools";
import { resolveBundledRipgrepPath } from "@spiritagent/process/bundled-ripgrep-env";
import { filterWorkspaceFilePathsByIgnore } from "@spiritagent/workspace/workspace-ignore";

import { resolveExistingAbsoluteDirectory } from "./fs-tools.js";
import {
  GREP_TOOL_MAX_MATCHES,
  formatGrepCountMatchesOutput,
  formatGrepFilesWithMatchesOutput,
  formatGrepToolOutput,
  runRipgrepCountMatches,
  runRipgrepFilesWithMatches,
  runRipgrepSearch,
} from "./ripgrep-search.js";
import type { ToolServiceContext } from "./tool-service-context.js";

const SEARCH_IGNORE_DIR_NAMES = new Set([".git", "target", "node_modules"]);
const LS_FALLBACK_LSTAT_CONCURRENCY = 32;

export type ReadFileExclusionPredicateFactory = (options: {
  excludeExplicitAsk: boolean;
}) => ((relativePath: string) => boolean) | undefined;

export interface SearchFilesOptions {
  caseInsensitive?: boolean;
  glob?: string;
  outputMode?: GrepToolOutputMode;
  headLimit?: number;
  offset?: number;
  lineNumbers?: boolean;
  afterContext?: number;
  beforeContext?: number;
  contextLines?: number;
  fileType?: string;
  includeIgnored?: boolean;
  multiline?: boolean;
}

export async function executeLs(inputPath: string): Promise<string> {
  const root = await resolveExistingAbsoluteDirectory(inputPath);
  const files: string[] = [];
  const directories: string[] = [];
  const skippedDirs = 0;
  let skippedSymlinks = 0;

  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    throw new Error(`Failed to read directory: ${root}`, { cause: error });
  }

  const unknownEntries: string[] = [];
  for (const entry of entries) {
    const entryPath = path.join(root, entry.name);
    if (entry.isSymbolicLink()) {
      skippedSymlinks += 1;
    } else if (entry.isDirectory()) {
      directories.push(entryPath);
    } else if (entry.isFile()) {
      files.push(entryPath);
    } else if (
      !entry.isBlockDevice() &&
      !entry.isCharacterDevice() &&
      !entry.isFIFO() &&
      !entry.isSocket()
    ) {
      // Filesystems without d_type support (DT_UNKNOWN) leave all Dirent predicates false.
      unknownEntries.push(entryPath);
    }
  }

  if (unknownEntries.length > 0) {
    let cursor = 0;
    const workerCount = Math.min(LS_FALLBACK_LSTAT_CONCURRENCY, unknownEntries.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < unknownEntries.length) {
          const entryPath = unknownEntries[cursor]!;
          cursor += 1;
          let fileType;
          try {
            fileType = await lstat(entryPath);
          } catch {
            continue;
          }
          if (fileType.isSymbolicLink()) {
            skippedSymlinks += 1;
          } else if (fileType.isDirectory()) {
            directories.push(entryPath);
          } else if (fileType.isFile()) {
            files.push(entryPath);
          }
        }
      }),
    );
  }

  directories.sort((left, right) => left.localeCompare(right));
  files.sort((left, right) => left.localeCompare(right));

  return JSON.stringify({
    path: root,
    directories,
    files,
    skippedDirs,
    skippedSymlinks,
  });
}

interface CompiledGlobMatcher {
  readonly match: (relativePath: string) => boolean;
  readonly maxDepth?: number;
}

/**
 * Compiles a workspace-relative glob pattern using `glob`'s own `Minimatch`
 * engine (via `GlobIgnore`) with the same options (`dot: true`,
 * `windowsPathsNoEscape: true`, platform case sensitivity) used by JS `glob`.
 */
function compileGlobMatcher(pattern: string): CompiledGlobMatcher | null {
  if (!pattern || pattern.endsWith("/")) {
    return null;
  }

  let matchers: GlobIgnore["relative"];
  try {
    const compiled = new GlobIgnore([pattern], {
      windowsPathsNoEscape: true,
      nocase: process.platform === "darwin" || process.platform === "win32",
    });
    matchers = compiled.relative;
  } catch {
    return null;
  }

  if (matchers.length === 0) {
    return null;
  }

  let maxDepth: number | undefined = 0;
  for (const matcher of matchers) {
    if (maxDepth === undefined) {
      break;
    }
    for (const parts of matcher.globParts) {
      if (parts.some((segment) => segment.includes("**"))) {
        maxDepth = undefined;
        break;
      }
      if (parts.length > maxDepth) {
        maxDepth = parts.length;
      }
    }
  }

  const match =
    matchers.length === 1
      ? (relativePath: string) => matchers[0]!.match(relativePath)
      : (relativePath: string) => matchers.some((matcher) => matcher.match(relativePath));

  return maxDepth !== undefined && maxDepth > 0 ? { match, maxDepth } : { match };
}

function normalizeRipgrepRelativePath(rawPath: string): string {
  const stripped =
    rawPath.startsWith("./") || rawPath.startsWith(".\\") ? rawPath.slice(2) : rawPath;
  return stripped.replace(/\\/gu, "/");
}

async function listWorkspaceFilesViaRipgrep(
  workspaceRoot: string,
  compiled: CompiledGlobMatcher,
): Promise<string[] | null> {
  const rgExecutable = resolveBundledRipgrepPath();
  if (!rgExecutable) {
    return null;
  }

  // Never pass a positive `-g <pattern>` to `rg --files`: ripgrep evaluates `-g`
  // overrides at higher precedence than `.gitignore`, which would un-ignore
  // gitignored files. Instead let `rg` prune ignored dirs natively and filter the
  // NUL-delimited file stream in-process.
  const args: string[] = [
    "--files",
    "--no-config",
    "--hidden",
    "--no-ignore-parent",
    "--no-ignore-global",
    "--no-require-git",
    "-0",
  ];
  for (const dirName of SEARCH_IGNORE_DIR_NAMES) {
    if (dirName === ".git") {
      // Exclude both `.git` files (Git worktrees/submodules) and `.git/` directories.
      args.push("-g", "!**/.git", "-g", "!**/.git/**");
    } else {
      // Only exclude directories (not regular files literally named e.g. `docs/target`).
      args.push("-g", `!**/${dirName}/`, "-g", `!**/${dirName}/**`);
    }
  }
  if (compiled.maxDepth !== undefined) {
    args.push("--max-depth", String(compiled.maxDepth));
  }
  args.push(".");

  return new Promise((resolve) => {
    const child = spawn(rgExecutable, args, {
      cwd: workspaceRoot,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const matches: string[] = [];
    const stdoutDecoder = new StringDecoder("utf8");
    let stdoutBuffer = "";
    let settled = false;

    const consumeEntry = (rawPath: string): void => {
      if (!rawPath) {
        return;
      }
      const relativePath = normalizeRipgrepRelativePath(rawPath);
      if (compiled.match(relativePath)) {
        matches.push(relativePath);
      }
    };

    child.stdout.on("data", (chunk: Buffer | string) => {
      stdoutBuffer += typeof chunk === "string" ? chunk : stdoutDecoder.write(chunk);
      let start = 0;
      let nulIndex = stdoutBuffer.indexOf("\0", start);
      while (nulIndex >= 0) {
        consumeEntry(stdoutBuffer.slice(start, nulIndex));
        start = nulIndex + 1;
        nulIndex = stdoutBuffer.indexOf("\0", start);
      }
      stdoutBuffer = start === 0 ? stdoutBuffer : stdoutBuffer.slice(start);
    });

    child.stderr.on("data", () => {
      // Drain stderr so the child process cannot block on a full pipe.
    });

    child.once("error", () => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    });

    child.once("close", (code) => {
      if (settled) {
        return;
      }
      settled = true;
      if (code !== 0 && code !== 1) {
        resolve(null);
        return;
      }
      stdoutBuffer += stdoutDecoder.end();
      if (stdoutBuffer.length > 0) {
        consumeEntry(stdoutBuffer);
      }
      resolve(matches);
    });
  });
}

export async function executeGlob(
  ctx: Pick<ToolServiceContext, "workspaceRoot">,
  inputPattern: string,
  createReadFileExclusionPredicate: ReadFileExclusionPredicateFactory,
): Promise<string> {
  const pattern = normalizeWorkspaceGlobPattern(inputPattern);
  const compiled = compileGlobMatcher(pattern);

  let nonIgnoredMatches: string[] | null = null;
  if (compiled !== null) {
    nonIgnoredMatches = await listWorkspaceFilesViaRipgrep(ctx.workspaceRoot, compiled);
  }

  if (nonIgnoredMatches === null) {
    // Skip symlinks consistently with `rg --files`, `grep`, and `ls`.
    const rawEntries = await globPaths(pattern, {
      cwd: ctx.workspaceRoot,
      nodir: true,
      dot: true,
      windowsPathsNoEscape: true,
      withFileTypes: true,
      ignore: [...SEARCH_IGNORE_DIR_NAMES].map((name) => `**/${name}/**`),
    });
    const rawMatches = rawEntries
      .filter((entry) => !entry.isSymbolicLink())
      .map((entry) => entry.relativePosix());
    nonIgnoredMatches = await filterWorkspaceFilePathsByIgnore(ctx.workspaceRoot, rawMatches);
  }

  const isExcluded = createReadFileExclusionPredicate({ excludeExplicitAsk: false });
  const matches = isExcluded
    ? nonIgnoredMatches.filter((relativePath) => !isExcluded(relativePath))
    : nonIgnoredMatches;
  matches.sort((left, right) => left.localeCompare(right));

  return JSON.stringify({
    pattern,
    matches,
    count: matches.length,
  });
}

export async function executeSearchFiles(
  ctx: Pick<ToolServiceContext, "workspaceRoot">,
  pattern: string,
  createReadFileExclusionPredicate: ReadFileExclusionPredicateFactory,
  options: SearchFilesOptions = {},
): Promise<string> {
  const needle = pattern.trim();
  if (!needle) {
    throw new Error("search pattern must not be empty");
  }

  const globPattern =
    options.glob !== undefined && options.glob.trim() !== ""
      ? normalizeWorkspaceGlobPattern(options.glob)
      : null;
  const isPathExcluded = createReadFileExclusionPredicate({ excludeExplicitAsk: true });

  const commonSearchOptions = {
    workspaceRoot: ctx.workspaceRoot,
    query: needle,
    isRegexp: true,
    caseSensitive: options.caseInsensitive !== true,
    globPattern,
    maxMatches: GREP_TOOL_MAX_MATCHES,
    ...(options.fileType ? { fileType: options.fileType } : {}),
    ...(options.includeIgnored !== undefined ? { includeIgnored: options.includeIgnored } : {}),
    ...(options.multiline !== undefined ? { multiline: options.multiline } : {}),
    ...(isPathExcluded ? { isPathExcluded } : {}),
  };

  if (options.outputMode === "files_with_matches") {
    const { files, truncated } = await runRipgrepFilesWithMatches(commonSearchOptions);
    return formatGrepFilesWithMatchesOutput(files, {
      ...(options.offset !== undefined ? { offset: options.offset } : {}),
      ...(options.headLimit !== undefined ? { headLimit: options.headLimit } : {}),
      truncated,
    });
  }

  if (options.outputMode === "count_matches") {
    const { counts, truncated } = await runRipgrepCountMatches(commonSearchOptions);
    return formatGrepCountMatchesOutput(counts, {
      ...(options.offset !== undefined ? { offset: options.offset } : {}),
      ...(options.headLimit !== undefined ? { headLimit: options.headLimit } : {}),
      truncated,
    });
  }

  const { matches, truncated } = await runRipgrepSearch({
    ...commonSearchOptions,
    ...(options.contextLines !== undefined ? { context: options.contextLines } : {}),
    ...(options.beforeContext !== undefined ? { beforeContext: options.beforeContext } : {}),
    ...(options.afterContext !== undefined ? { afterContext: options.afterContext } : {}),
  });

  const hasContext =
    (options.contextLines ?? 0) > 0 ||
    (options.beforeContext ?? 0) > 0 ||
    (options.afterContext ?? 0) > 0;

  return formatGrepToolOutput(matches, {
    ...(options.outputMode !== undefined ? { mode: options.outputMode } : {}),
    ...(options.lineNumbers !== undefined ? { lineNumbers: options.lineNumbers } : {}),
    ...(options.offset !== undefined ? { offset: options.offset } : {}),
    ...(options.headLimit !== undefined ? { headLimit: options.headLimit } : {}),
    blockSeparators: hasContext,
    truncated,
  });
}

export function normalizeWorkspaceGlobPattern(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("pattern must not be empty");
  }

  const normalized = trimmed.replace(/\\/gu, "/").replace(/^(?:\.\/)+/u, "");
  if (!normalized) {
    throw new Error("pattern must not be empty");
  }
  if (path.win32.isAbsolute(trimmed) || path.posix.isAbsolute(normalized)) {
    throw new Error(`glob only accepts workspace-relative patterns: ${trimmed}`);
  }
  if (normalized.split("/").some((segment) => segment === "..")) {
    throw new Error(`glob pattern must not escape the workspace: ${trimmed}`);
  }
  return normalized;
}
