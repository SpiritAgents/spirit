import { spawn } from "node:child_process";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

import { resolveBundledRipgrepPath } from "@spiritagent/process/bundled-ripgrep-env";
import type { GrepToolOutputMode } from "@spiritagent/api/tools";

const MAX_SEARCH_FILE_SIZE = "1M";

/** Maximum number of matches returned by workspace content search (Desktop file panel) */
export const WORKSPACE_CONTENT_SEARCH_MAX_MATCHES = 5000;

/** .git directories at any path are excluded from search (including --hidden full-text mode) */
const RIPGREP_EXCLUDED_GLOBS = ["!**/.git/**"] as const;

export type RipgrepSearchOptions = {
  workspaceRoot: string;
  query: string;
  isRegexp?: boolean;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  globPattern?: string | null;
  maxMatches?: number;
  beforeContext?: number;
  afterContext?: number;
  context?: number;
  fileType?: string;
  includeIgnored?: boolean;
  multiline?: boolean;
  /** Optional predicate to exclude matched paths (e.g., permission.read_file deny rules) before capping. */
  isPathExcluded?: (relativePath: string) => boolean;
};

export type RipgrepSearchResult = {
  matches: RipgrepMatch[];
  truncated: boolean;
};

export type RipgrepSubmatch = {
  start: number;
  end: number;
};

export type RipgrepMatch = {
  relativePath: string;
  lineNumber: number;
  lineText: string;
  submatches: RipgrepSubmatch[];
  /** "context" entries only appear when context options are set; absent means a real match. */
  kind?: "match" | "context";
};

type RipgrepMatchLine = {
  path: { text: string };
  lines: { text?: string; bytes?: string };
  line_number: number;
  submatches?: Array<{ start: number; end: number }>;
};

type RipgrepJsonLine =
  | {
      type: "match" | "context";
      data: RipgrepMatchLine;
    }
  | {
      type: string;
      data?: unknown;
    };

/** Strip the trailing newline from rg JSON lines; keep leading indentation so submatch byte offsets stay aligned with lineText. */
export function normalizeSearchLine(line: string): string {
  return line.replace(/\r?\n$/u, "");
}

function readRipgrepMatchLineText(lines: RipgrepMatchLine["lines"]): string | undefined {
  if (typeof lines.text === "string") {
    return lines.text;
  }
  // Binary matches only have lines.bytes; workspace text search skips them
  return undefined;
}

function appendQueryArgs(args: string[], options: RipgrepSearchOptions): void {
  const { query, isRegexp = false, caseSensitive = false, wholeWord = false } = options;

  if (wholeWord) {
    args.push("-w");
  }

  if (isRegexp) {
    if (!caseSensitive) {
      args.push("-i");
    }
    args.push("--regexp", query);
    return;
  }

  args.push("-F");
  if (!caseSensitive) {
    args.push("-i");
  }

  if (query.startsWith("-")) {
    args.push("--", query);
  } else {
    args.push(query);
  }
}

function appendCommonSearchFilterArgs(
  args: string[],
  options: RipgrepSearchOptions,
  includeContext: boolean,
): void {
  const { globPattern } = options;

  args.push("--no-config", "--color=never", "--max-filesize", MAX_SEARCH_FILE_SIZE);

  // Always pass --hidden so dot-directories like .github/ or .spec/ are searchable consistently
  // with or without a glob filter; .gitignore rules remain in effect unless includeIgnored is true.
  args.push("--hidden");

  if (globPattern !== null && globPattern !== undefined) {
    args.push("-g", globPattern);
  }

  // Place .git exclusions AFTER any caller glob because ripgrep evaluates -g rules in order
  // (last match wins), ensuring .git is always excluded even when glob matches dotfiles.
  for (const excludedGlob of RIPGREP_EXCLUDED_GLOBS) {
    args.push("-g", excludedGlob);
  }

  if (includeContext) {
    if (options.context !== undefined) {
      args.push("--context", String(options.context));
    }
    if (options.beforeContext !== undefined) {
      args.push("--before-context", String(options.beforeContext));
    }
    if (options.afterContext !== undefined) {
      args.push("--after-context", String(options.afterContext));
    }
  }

  if (options.fileType) {
    args.push("--type", options.fileType);
  }
  if (options.includeIgnored === true) {
    args.push("--no-ignore");
  }
  if (options.multiline === true) {
    args.push("--multiline", "--multiline-dotall");
  }

  appendQueryArgs(args, options);
  // Search "." (cwd is already workspaceRoot): with an absolute path arg, rg matches
  // workspace-relative -g globs like "src/**/*.ts" against the absolute file path,
  // so they never match. With "." the reported paths are cwd-relative and globs work.
  args.push(".");
}

export function buildRipgrepArgs(options: RipgrepSearchOptions): string[] {
  const args: string[] = ["--json", "--no-heading", "--line-number"];
  appendCommonSearchFilterArgs(args, options, true);
  return args;
}

export function buildRipgrepFilesWithMatchesArgs(options: RipgrepSearchOptions): string[] {
  const args: string[] = ["--files-with-matches", "-0"];
  appendCommonSearchFilterArgs(args, options, false);
  return args;
}

export function buildRipgrepCountMatchesArgs(options: RipgrepSearchOptions): string[] {
  const args: string[] = ["--count", "-H", "-0"];
  appendCommonSearchFilterArgs(args, options, false);
  return args;
}

function toRelativePath(workspaceRoot: string, filePath: string): string {
  // rg prefixes cwd-relative results with "./" (or ".\" on Windows).
  const stripped =
    filePath.startsWith("./") || filePath.startsWith(".\\") ? filePath.slice(2) : filePath;
  const rel = path.isAbsolute(stripped) ? path.relative(workspaceRoot, stripped) : stripped;
  return rel.replace(/\\/gu, "/") || ".";
}

function mapRipgrepRegexError(stderr: string): Error {
  const trimmed = stderr.trim();
  if (!trimmed) {
    return new Error("Invalid regex");
  }
  const message = trimmed.split(/\r?\n/u).find((line) => line.trim().length > 0) ?? trimmed;
  return new Error(`Invalid regex: ${message}`);
}

type RipgrepRecord = {
  relativePath: string;
  text: string;
  data: RipgrepMatchLine;
  type: "match" | "context";
};

function parseRipgrepJsonMatchLine(line: string, workspaceRoot: string): RipgrepRecord | null {
  if (!line.trim()) {
    return null;
  }

  let parsed: RipgrepJsonLine;
  try {
    parsed = JSON.parse(line) as RipgrepJsonLine;
  } catch {
    return null;
  }

  if (parsed.type !== "match" && parsed.type !== "context") {
    return null;
  }

  const matchData = (parsed as { type: "match" | "context"; data: RipgrepMatchLine }).data;
  const rawLineText = readRipgrepMatchLineText(matchData.lines);
  if (rawLineText === undefined || !matchData.path?.text) {
    return null;
  }

  return {
    relativePath: toRelativePath(workspaceRoot, matchData.path.text),
    text: rawLineText,
    data: matchData,
    type: parsed.type,
  };
}

function toRipgrepMatch(record: RipgrepRecord, includeSubmatches: boolean): RipgrepMatch {
  return {
    relativePath: record.relativePath,
    lineNumber: record.data.line_number,
    lineText: normalizeSearchLine(record.text),
    submatches: includeSubmatches
      ? (record.data.submatches ?? []).map(({ start, end }) => ({ start, end }))
      : [],
    ...(record.type === "context" ? { kind: "context" as const } : {}),
  };
}

type RipgrepCollector = {
  count: number;
  append: (record: RipgrepRecord) => void;
};

function appendMatchWithinLimit(
  matches: RipgrepCollector,
  record: RipgrepRecord,
  maxMatches: number | undefined,
): boolean {
  matches.append(record);
  matches.count += 1;
  return maxMatches !== undefined && matches.count >= maxMatches;
}

function waitForChildClose(child: ReturnType<typeof spawn>): Promise<number | null> {
  return new Promise((resolve, reject) => {
    child.once("error", (error: Error) => {
      reject(error);
    });
    child.once("close", (code) => {
      resolve(code);
    });
  });
}

function throwOnRipgrepExitError(
  exitCode: number | null,
  stderr: string,
  isRegexp: boolean | undefined,
): void {
  if (exitCode === 2) {
    const fileTypeError = /unrecognized file type:\s*(?<type>\S+)/u.exec(stderr);
    if (fileTypeError?.groups?.type) {
      throw new Error(`Invalid file type: ${fileTypeError.groups.type}`);
    }
    if (isRegexp) {
      throw mapRipgrepRegexError(stderr);
    }
    throw new Error(stderr.trim() || `ripgrep failed with exit code ${exitCode}`);
  }

  if (exitCode !== 0 && exitCode !== 1) {
    throw new Error(stderr.trim() || `ripgrep failed with exit code ${exitCode}`);
  }
}

function consumeRipgrepStdoutLines(params: {
  stdoutBuffer: string;
  workspaceRoot: string;
  matches: RipgrepCollector;
  maxMatches: number | undefined;
  isPathExcluded?: (relativePath: string) => boolean;
}): { stdoutBuffer: string; limitReached: boolean } {
  const { stdoutBuffer, workspaceRoot, matches, maxMatches, isPathExcluded } = params;
  let limitReached = false;
  let start = 0;
  let newlineIndex = stdoutBuffer.indexOf("\n", start);

  while (newlineIndex >= 0) {
    const line = stdoutBuffer.slice(start, newlineIndex);
    start = newlineIndex + 1;
    const parsed = parseRipgrepJsonMatchLine(line, workspaceRoot);
    if (
      parsed &&
      !isPathExcluded?.(parsed.relativePath) &&
      appendMatchWithinLimit(matches, parsed, maxMatches)
    ) {
      limitReached = true;
      break;
    }
    newlineIndex = stdoutBuffer.indexOf("\n", start);
  }

  return {
    stdoutBuffer: start === 0 ? stdoutBuffer : stdoutBuffer.slice(start),
    limitReached,
  };
}

export async function runRipgrepSearch(
  options: RipgrepSearchOptions,
): Promise<RipgrepSearchResult> {
  const matches: RipgrepMatch[] = [];
  const truncated = await streamRipgrepSearch(options, (record) => {
    matches.push(toRipgrepMatch(record, true));
  });
  return { matches, truncated };
}

async function streamRipgrepSearch(
  options: RipgrepSearchOptions,
  append: RipgrepCollector["append"],
): Promise<boolean> {
  const rgExecutable = resolveBundledRipgrepPath();
  if (!rgExecutable) {
    throw new Error("Could not resolve bundled ripgrep executable");
  }

  const args = buildRipgrepArgs(options);
  const child = spawn(rgExecutable, args, {
    cwd: options.workspaceRoot,
    windowsHide: true,
  });

  const matches: RipgrepCollector = { count: 0, append };
  const stdoutDecoder = new StringDecoder("utf8");
  const stderrDecoder = new StringDecoder("utf8");
  let stderr = "";
  let stdoutBuffer = "";
  let limitReached = false;
  const maxMatches = options.maxMatches;

  child.stdout.on("data", (chunk: Buffer | string) => {
    if (limitReached) {
      return;
    }
    stdoutBuffer += typeof chunk === "string" ? chunk : stdoutDecoder.write(chunk);
    const consumed = consumeRipgrepStdoutLines({
      stdoutBuffer,
      workspaceRoot: options.workspaceRoot,
      matches,
      maxMatches,
      ...(options.isPathExcluded ? { isPathExcluded: options.isPathExcluded } : {}),
    });
    stdoutBuffer = consumed.stdoutBuffer;
    if (consumed.limitReached) {
      limitReached = true;
      child.kill();
    }
  });

  child.stderr.on("data", (chunk: Buffer | string) => {
    stderr += typeof chunk === "string" ? chunk : stderrDecoder.write(chunk);
  });

  const exitCode = await waitForChildClose(child);
  stderr += stderrDecoder.end();

  if (!limitReached) {
    stdoutBuffer += stdoutDecoder.end();
    const trailing = parseRipgrepJsonMatchLine(stdoutBuffer, options.workspaceRoot);
    if (
      trailing &&
      !options.isPathExcluded?.(trailing.relativePath) &&
      appendMatchWithinLimit(matches, trailing, maxMatches)
    ) {
      limitReached = true;
    }
  }

  if (limitReached) {
    return true;
  }

  throwOnRipgrepExitError(exitCode, stderr, options.isRegexp);
  return false;
}

export type RipgrepFilesWithMatchesResult = {
  files: string[];
  truncated: boolean;
};

export type RipgrepFileMatchCount = {
  file: string;
  count: number;
};

export type RipgrepCountMatchesResult = {
  counts: RipgrepFileMatchCount[];
  truncated: boolean;
};

export async function runRipgrepFilesWithMatches(
  options: RipgrepSearchOptions,
): Promise<RipgrepFilesWithMatchesResult> {
  const rgExecutable = resolveBundledRipgrepPath();
  if (!rgExecutable) {
    throw new Error("Could not resolve bundled ripgrep executable");
  }

  const args = buildRipgrepFilesWithMatchesArgs(options);
  const child = spawn(rgExecutable, args, {
    cwd: options.workspaceRoot,
    windowsHide: true,
  });

  const files: string[] = [];
  const stdoutDecoder = new StringDecoder("utf8");
  const stderrDecoder = new StringDecoder("utf8");
  let stderr = "";
  let stdoutBuffer = "";
  let limitReached = false;
  const maxMatches = options.maxMatches;

  const recordPath = (rawPath: string): boolean => {
    if (!rawPath) {
      return false;
    }
    const relativePath = toRelativePath(options.workspaceRoot, rawPath);
    if (options.isPathExcluded?.(relativePath)) {
      return false;
    }
    files.push(relativePath);
    return maxMatches !== undefined && files.length >= maxMatches;
  };

  child.stdout.on("data", (chunk: Buffer | string) => {
    if (limitReached) {
      return;
    }
    stdoutBuffer += typeof chunk === "string" ? chunk : stdoutDecoder.write(chunk);
    let start = 0;
    let nulIndex = stdoutBuffer.indexOf("\0", start);
    while (nulIndex >= 0) {
      const rawPath = stdoutBuffer.slice(start, nulIndex);
      start = nulIndex + 1;
      if (recordPath(rawPath)) {
        limitReached = true;
        child.kill();
        break;
      }
      nulIndex = stdoutBuffer.indexOf("\0", start);
    }
    stdoutBuffer = start === 0 ? stdoutBuffer : stdoutBuffer.slice(start);
  });

  child.stderr.on("data", (chunk: Buffer | string) => {
    stderr += typeof chunk === "string" ? chunk : stderrDecoder.write(chunk);
  });

  const exitCode = await waitForChildClose(child);
  stderr += stderrDecoder.end();

  if (!limitReached) {
    stdoutBuffer += stdoutDecoder.end();
    if (stdoutBuffer.length > 0 && recordPath(stdoutBuffer)) {
      limitReached = true;
    }
  }

  if (limitReached) {
    return { files, truncated: true };
  }

  throwOnRipgrepExitError(exitCode, stderr, options.isRegexp);
  return { files, truncated: false };
}

export async function runRipgrepCountMatches(
  options: RipgrepSearchOptions,
): Promise<RipgrepCountMatchesResult> {
  const rgExecutable = resolveBundledRipgrepPath();
  if (!rgExecutable) {
    throw new Error("Could not resolve bundled ripgrep executable");
  }

  const args = buildRipgrepCountMatchesArgs(options);
  const child = spawn(rgExecutable, args, {
    cwd: options.workspaceRoot,
    windowsHide: true,
  });

  const counts: RipgrepFileMatchCount[] = [];
  const stdoutDecoder = new StringDecoder("utf8");
  const stderrDecoder = new StringDecoder("utf8");
  let stderr = "";
  let stdoutBuffer = "";
  let limitReached = false;
  const maxMatches = options.maxMatches;

  const recordCountEntry = (rawPath: string, rawCount: string): boolean => {
    if (!rawPath) {
      return false;
    }
    const count = Number.parseInt(rawCount.trim(), 10);
    if (!Number.isFinite(count) || count <= 0) {
      return false;
    }
    const relativePath = toRelativePath(options.workspaceRoot, rawPath);
    if (options.isPathExcluded?.(relativePath)) {
      return false;
    }
    counts.push({ file: relativePath, count });
    return maxMatches !== undefined && counts.length >= maxMatches;
  };

  child.stdout.on("data", (chunk: Buffer | string) => {
    if (limitReached) {
      return;
    }
    stdoutBuffer += typeof chunk === "string" ? chunk : stdoutDecoder.write(chunk);
    // `rg --count -H -0` writes `<path>\0<line-count>\n` per matching file.
    let start = 0;
    while (start < stdoutBuffer.length) {
      const nulIndex = stdoutBuffer.indexOf("\0", start);
      if (nulIndex < 0) {
        break;
      }
      const newlineIndex = stdoutBuffer.indexOf("\n", nulIndex + 1);
      if (newlineIndex < 0) {
        break;
      }
      const rawPath = stdoutBuffer.slice(start, nulIndex);
      const rawCount = stdoutBuffer.slice(nulIndex + 1, newlineIndex);
      start = newlineIndex + 1;
      if (recordCountEntry(rawPath, rawCount)) {
        limitReached = true;
        child.kill();
        break;
      }
    }
    stdoutBuffer = start === 0 ? stdoutBuffer : stdoutBuffer.slice(start);
  });

  child.stderr.on("data", (chunk: Buffer | string) => {
    stderr += typeof chunk === "string" ? chunk : stderrDecoder.write(chunk);
  });

  const exitCode = await waitForChildClose(child);
  stderr += stderrDecoder.end();

  if (!limitReached) {
    stdoutBuffer += stdoutDecoder.end();
    if (stdoutBuffer.length > 0) {
      const nulIndex = stdoutBuffer.indexOf("\0");
      if (nulIndex > 0) {
        const rawPath = stdoutBuffer.slice(0, nulIndex);
        const rawCount = stdoutBuffer.slice(nulIndex + 1);
        if (recordCountEntry(rawPath, rawCount)) {
          limitReached = true;
        }
      }
    }
  }

  if (limitReached) {
    return { counts, truncated: true };
  }

  throwOnRipgrepExitError(exitCode, stderr, options.isRegexp);
  return { counts, truncated: false };
}

/** Default entry cap for the grep tool; page further results with offset. */
export const GREP_TOOL_DEFAULT_HEAD_LIMIT = 250;

/** Hard internal cap on collected matches for one grep tool call. */
export const GREP_TOOL_MAX_MATCHES = 10_000;

export type FormatGrepToolOutputOptions = {
  mode?: GrepToolOutputMode;
  /** Content mode only: prefix lines with line numbers. Defaults to true. */
  lineNumbers?: boolean;
  offset?: number;
  headLimit?: number;
  /** Content mode only: insert a `--` separator between non-contiguous blocks (used with context options). */
  blockSeparators?: boolean;
  /** True when the search hit GREP_TOOL_MAX_MATCHES and the real total is unknown. */
  truncated?: boolean;
};

function uniqueMatchPaths(matches: readonly RipgrepMatch[]): string[] {
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const match of matches) {
    if (!seen.has(match.relativePath)) {
      seen.add(match.relativePath);
      paths.push(match.relativePath);
    }
  }
  return paths;
}

export type GrepToolContentMatchEntry = {
  file: string;
  line?: number;
  text: string;
  kind: "match" | "context";
};

export type GrepToolJsonOutput =
  | {
      mode: "content";
      matches: GrepToolContentMatchEntry[];
      totalMatches: number;
      offset: number;
      truncated: boolean;
      nextOffset?: number;
      internalLimitHit?: boolean;
    }
  | {
      mode: "files_with_matches";
      files: string[];
      totalFiles: number;
      offset: number;
      truncated: boolean;
      nextOffset?: number;
      internalLimitHit?: boolean;
    }
  | {
      mode: "count_matches";
      counts: Array<{ file: string; count: number }>;
      totalFiles: number;
      offset: number;
      truncated: boolean;
      nextOffset?: number;
      internalLimitHit?: boolean;
    };

export function formatGrepFilesWithMatchesOutput(
  allFiles: readonly string[],
  options: Pick<FormatGrepToolOutputOptions, "offset" | "headLimit" | "truncated"> = {},
): string {
  const offset = options.offset ?? 0;
  const headLimit = options.headLimit ?? GREP_TOOL_DEFAULT_HEAD_LIMIT;
  const internalLimitHit = options.truncated === true;
  const page = allFiles.slice(offset, offset + headLimit);
  const hasMore = offset + page.length < allFiles.length;
  const payload: GrepToolJsonOutput = {
    mode: "files_with_matches",
    files: page,
    totalFiles: allFiles.length,
    offset,
    truncated: hasMore || internalLimitHit,
    ...(hasMore ? { nextOffset: offset + page.length } : {}),
    ...(internalLimitHit ? { internalLimitHit: true } : {}),
  };
  return JSON.stringify(payload);
}

export function formatGrepCountMatchesOutput(
  allCounts: readonly RipgrepFileMatchCount[],
  options: Pick<FormatGrepToolOutputOptions, "offset" | "headLimit" | "truncated"> = {},
): string {
  const offset = options.offset ?? 0;
  const headLimit = options.headLimit ?? GREP_TOOL_DEFAULT_HEAD_LIMIT;
  const internalLimitHit = options.truncated === true;
  const page = allCounts.slice(offset, offset + headLimit);
  const hasMore = offset + page.length < allCounts.length;
  const payload: GrepToolJsonOutput = {
    mode: "count_matches",
    counts: page,
    totalFiles: allCounts.length,
    offset,
    truncated: hasMore || internalLimitHit,
    ...(hasMore ? { nextOffset: offset + page.length } : {}),
    ...(internalLimitHit ? { internalLimitHit: true } : {}),
  };
  return JSON.stringify(payload);
}

export async function runGrepContentSearch(
  search: RipgrepSearchOptions,
  options: Pick<FormatGrepToolOutputOptions, "mode" | "offset" | "headLimit" | "lineNumbers">,
): Promise<string> {
  const output = {
    mode: options.mode ?? "content",
    offset: options.offset ?? 0,
    headLimit: options.headLimit ?? GREP_TOOL_DEFAULT_HEAD_LIMIT,
    lineNumbers: options.lineNumbers ?? true,
  };
  const { offset, headLimit } = output;
  // Direct callers may request file grouping or bypass pagination validation.
  // Only valid content pages can discard rows before formatting.
  if (
    output.mode !== "content" ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(headLimit) ||
    headLimit < 1
  ) {
    const { matches, truncated } = await runRipgrepSearch(search);
    return formatGrepToolOutput(matches, { ...output, truncated });
  }

  const end = offset + headLimit;
  const page: RipgrepMatch[] = [];
  let totalMatches = 0;
  const truncated = await streamRipgrepSearch(search, (record) => {
    // Keep context between the preceding and following matches. The formatter trims
    // disconnected lines at both edges after permission filtering.
    const context = record.type === "context";
    if (totalMatches >= offset && (context ? totalMatches <= end : totalMatches < end)) {
      page.push(toRipgrepMatch(record, false));
    }
    if (!context) totalMatches += 1;
  });
  return formatGrepResult(page, { ...output, truncated }, totalMatches);
}

export function formatGrepToolOutput(
  matches: readonly RipgrepMatch[],
  options: FormatGrepToolOutputOptions = {},
): string {
  return formatGrepResult(matches, options);
}

function formatGrepResult(
  matches: readonly RipgrepMatch[],
  options: FormatGrepToolOutputOptions,
  pagedTotal?: number,
): string {
  const realMatches = matches.filter((entry) => entry.kind !== "context");
  const mode = options.mode ?? "content";
  const offset = options.offset ?? 0;
  const headLimit = options.headLimit ?? GREP_TOOL_DEFAULT_HEAD_LIMIT;
  const internalLimitHit = options.truncated === true;

  if (mode === "content") {
    const lineNumbers = options.lineNumbers !== false;
    const totalMatches = pagedTotal ?? realMatches.length;
    const pageMatches =
      pagedTotal === undefined ? realMatches.slice(offset, offset + headLimit) : realMatches;
    const entries: GrepToolContentMatchEntry[] = [];
    if (pageMatches.length > 0) {
      let startIndex = matches.indexOf(pageMatches[0]!);
      // Leading context lines belong to the first shown match only when they form a
      // contiguous block directly above it; a stray context line from an earlier match
      // is not this match's before-context.
      while (
        startIndex > 0 &&
        matches[startIndex - 1]!.kind === "context" &&
        matches[startIndex - 1]!.relativePath === matches[startIndex]!.relativePath &&
        matches[startIndex - 1]!.lineNumber === matches[startIndex]!.lineNumber - 1
      ) {
        startIndex -= 1;
      }
      let endIndex = matches.indexOf(pageMatches[pageMatches.length - 1]!);
      // Trailing context lines belong to the last shown match, so keep them on the page.
      while (
        endIndex + 1 < matches.length &&
        matches[endIndex + 1]!.kind === "context" &&
        matches[endIndex + 1]!.relativePath === matches[endIndex]!.relativePath &&
        matches[endIndex + 1]!.lineNumber === matches[endIndex]!.lineNumber + 1
      ) {
        endIndex += 1;
      }
      for (let index = startIndex; index <= endIndex; index += 1) {
        const entry = matches[index]!;
        entries.push({
          file: entry.relativePath,
          ...(lineNumbers ? { line: entry.lineNumber } : {}),
          text: entry.lineText,
          kind: entry.kind === "context" ? "context" : "match",
        });
      }
    }
    const hasMore = offset + pageMatches.length < totalMatches;
    const payload: GrepToolJsonOutput = {
      mode: "content",
      matches: entries,
      totalMatches,
      offset,
      truncated: hasMore || internalLimitHit,
      ...(hasMore ? { nextOffset: offset + pageMatches.length } : {}),
      ...(internalLimitHit ? { internalLimitHit: true } : {}),
    };
    return JSON.stringify(payload);
  }

  if (mode === "files_with_matches") {
    return formatGrepFilesWithMatchesOutput(uniqueMatchPaths(realMatches), {
      offset,
      headLimit,
      truncated: internalLimitHit,
    });
  }

  const countsMap = new Map<string, number>();
  for (const match of realMatches) {
    countsMap.set(match.relativePath, (countsMap.get(match.relativePath) ?? 0) + 1);
  }
  const allCounts = [...countsMap.entries()].map(([file, count]) => ({ file, count }));
  return formatGrepCountMatchesOutput(allCounts, {
    offset,
    headLimit,
    truncated: internalLimitHit,
  });
}
