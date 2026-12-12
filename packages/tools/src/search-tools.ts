import { lstat, readdir } from "node:fs/promises";
import path from "node:path";

import { glob as globPaths } from "glob";

import type { GrepToolOutputMode } from "@spiritagent/api/tools";
import { filterWorkspaceFilePathsByIgnore } from "@spiritagent/workspace/workspace-ignore";

import { resolveExistingAbsoluteDirectory } from "./fs-tools.js";
import { GREP_TOOL_MAX_MATCHES, formatGrepToolOutput, runRipgrepSearch } from "./ripgrep-search.js";
import type { ToolServiceContext } from "./tool-service-context.js";

const SEARCH_IGNORE_DIR_NAMES = new Set([".git", "target", "node_modules"]);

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

  for (const entry of entries) {
    let fileType;
    try {
      fileType = await lstat(path.join(root, entry.name));
    } catch {
      continue;
    }
    const entryPath = path.join(root, entry.name);
    if (fileType.isSymbolicLink()) {
      skippedSymlinks += 1;
    } else if (fileType.isDirectory()) {
      directories.push(entryPath);
    } else if (fileType.isFile()) {
      files.push(entryPath);
    }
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

export async function executeGlob(
  ctx: Pick<ToolServiceContext, "workspaceRoot">,
  inputPattern: string,
  createReadFileExclusionPredicate: ReadFileExclusionPredicateFactory,
): Promise<string> {
  const pattern = normalizeWorkspaceGlobPattern(inputPattern);
  const rawMatches = (
    await globPaths(pattern, {
      cwd: ctx.workspaceRoot,
      absolute: false,
      nodir: true,
      dot: true,
      windowsPathsNoEscape: true,
      ignore: [...SEARCH_IGNORE_DIR_NAMES].map((name) => `**/${name}/**`),
    })
  )
    .map((value) => value.replace(/\\/gu, "/"))
    .sort((left, right) => left.localeCompare(right));
  const nonIgnoredMatches = await filterWorkspaceFilePathsByIgnore(ctx.workspaceRoot, rawMatches);
  const isExcluded = createReadFileExclusionPredicate({ excludeExplicitAsk: false });
  const matches = isExcluded
    ? nonIgnoredMatches.filter((relativePath) => !isExcluded(relativePath))
    : nonIgnoredMatches;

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

  const { matches, truncated } = await runRipgrepSearch({
    workspaceRoot: ctx.workspaceRoot,
    query: needle,
    isRegexp: true,
    caseSensitive: options.caseInsensitive !== true,
    globPattern,
    maxMatches: GREP_TOOL_MAX_MATCHES,
    ...(options.contextLines !== undefined ? { context: options.contextLines } : {}),
    ...(options.beforeContext !== undefined ? { beforeContext: options.beforeContext } : {}),
    ...(options.afterContext !== undefined ? { afterContext: options.afterContext } : {}),
    ...(options.fileType ? { fileType: options.fileType } : {}),
    ...(options.includeIgnored !== undefined ? { includeIgnored: options.includeIgnored } : {}),
    ...(options.multiline !== undefined ? { multiline: options.multiline } : {}),
    ...(isPathExcluded ? { isPathExcluded } : {}),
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
