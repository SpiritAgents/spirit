/**
 * Pure permission evaluation: no I/O, no side effects, callable from any
 * layer. Rules come from `config.json` (`permission` field) already
 * normalized by config-io.ts.
 *
 * Rule priority is order-INDEPENDENT: all rules matching a value are
 * collected, then any deny wins over any ask wins over any allow. This is a
 * deliberate anti-goal against last-match-wins semantics: with rules
 * `{ "rm -rf *": "deny", "*": "allow" }` (in that JSON order), `rm -rf /`
 * must deny. `matched` reports the most specific (longest) pattern at the
 * winning priority, breaking ties by config order, so results are stable
 * regardless of evaluation strategy.
 */
import path from "node:path";

import type { PermissionDomainRules, PermissionRuleAction } from "@spiritagent/config";
import { isRelativePathEscape } from "@spiritagent/workspace/path-containment";
import { isAbsolutePathPattern } from "./config-io.js";
import { matchPermissionPattern } from "./matcher.js";
import { analyzeSimpleCommand, type CanonicalStage } from "./shell-canonicalize.js";
import { splitShellCommandLine } from "./shell-split.js";

export type PermissionVerdict = "allow" | "ask" | "deny";

export interface PermissionMatch {
  pattern: string;
  action: PermissionRuleAction;
}

export interface SegmentResult {
  segment: string;
  verdict: PermissionVerdict;
  matched?: PermissionMatch;
}

export interface PermissionEvalResult {
  verdict: PermissionVerdict;
  /** The rule that determined the verdict; undefined when nothing matched. */
  matched?: PermissionMatch;
  /** Shell only: per-simple-command detail. */
  segments?: SegmentResult[];
}

const MAX_SHELL_EVAL_DEPTH = 8;

/** deny > ask > allow over every matching rule; no match at all is a fail-safe ask. */
function pickVerdict(matches: PermissionMatch[]): PermissionEvalResult {
  const deny = mostSpecific(matches, "deny");
  if (deny) {
    return { verdict: "deny", matched: deny };
  }
  const ask = mostSpecific(matches, "ask");
  if (ask) {
    return { verdict: "ask", matched: ask };
  }
  const allow = mostSpecific(matches, "allow");
  if (allow) {
    return { verdict: "allow", matched: allow };
  }
  return { verdict: "ask" };
}

/**
 * Among matches at the winning action, report the longest (most specific)
 * pattern; ties keep config order, so results stay deterministic.
 */
function mostSpecific(
  matches: PermissionMatch[],
  action: PermissionRuleAction,
): PermissionMatch | undefined {
  let winner: PermissionMatch | undefined;
  for (const match of matches) {
    if (match.action !== action) {
      continue;
    }
    if (!winner || match.pattern.length > winner.pattern.length) {
      winner = match;
    }
  }
  return winner;
}

type ShellRuleEntries = readonly [string, PermissionRuleAction][];

function collectStageMatches(stage: CanonicalStage, rules: ShellRuleEntries): PermissionMatch[] {
  const matches: PermissionMatch[] = [];
  for (const [pattern, action] of rules) {
    if (matchPermissionPattern(pattern, stage.raw)) {
      matches.push({ pattern, action });
      continue;
    }
    // Canonical forms (dequoted, env/redirection-stripped, path basename)
    // contribute deny and ask matches so obfuscation or wrappers cannot evade
    // restrictions, without letting canonicalization grant an allow that the
    // raw stage did not earn (e.g. `LD_PRELOAD=/evil.so ls` or `/tmp/fake/ls`
    // must not be auto-allowed by `"ls *": "allow"`).
    if (
      (action === "deny" || action === "ask") &&
      stage.canonicalForms.some((form) => matchPermissionPattern(pattern, form))
    ) {
      matches.push({ pattern, action });
    }
  }
  return matches;
}

function combineSubResults(
  subResults: readonly PermissionEvalResult[],
  forceNoAllow: boolean,
): PermissionEvalResult {
  const denyMatches = subResults
    .filter((r) => r.verdict === "deny")
    .map((r) => r.matched)
    .filter((m): m is PermissionMatch => m !== undefined);
  if (subResults.some((r) => r.verdict === "deny")) {
    const winner = mostSpecific(denyMatches, "deny");
    return {
      verdict: "deny",
      ...(winner ? { matched: winner } : {}),
    };
  }

  const askResults = subResults.filter((r) => r.verdict === "ask");
  if (askResults.length > 0) {
    const askMatches = askResults
      .map((r) => r.matched)
      .filter((m): m is PermissionMatch => m !== undefined);
    const winner = mostSpecific(askMatches, "ask");
    return {
      verdict: "ask",
      ...(winner ? { matched: winner } : {}),
    };
  }

  if (forceNoAllow) {
    return { verdict: "ask" };
  }

  const allowMatch = subResults.find((r) => r.matched !== undefined)?.matched;
  return {
    verdict: "allow",
    ...(allowMatch ? { matched: allowMatch } : {}),
  };
}

function evaluateSegment(
  segment: string,
  getRules: () => ShellRuleEntries,
  depth: number,
  posixSubshell: boolean,
): SegmentResult {
  const analysis = analyzeSimpleCommand(
    segment,
    posixSubshell ? { posixSubshell: true } : undefined,
  );
  if (!analysis.ok) {
    return { segment, verdict: "ask" };
  }

  const subResults: PermissionEvalResult[] = [];

  for (const stage of analysis.stages) {
    subResults.push(pickVerdict(collectStageMatches(stage, getRules())));
  }

  for (const nested of analysis.nestedTargets) {
    if (depth >= MAX_SHELL_EVAL_DEPTH) {
      subResults.push({ verdict: "ask" });
      continue;
    }
    subResults.push(
      evaluateShellPermissionDepth(
        nested.script,
        getRules,
        depth + 1,
        nested.posixSubshell ?? posixSubshell,
      ),
    );
  }

  const combined = combineSubResults(subResults, analysis.forceNoAllow);
  return {
    segment,
    verdict: combined.verdict,
    ...(combined.matched ? { matched: combined.matched } : {}),
  };
}

/**
 * Splits `command` into the simple commands that would execute and evaluates
 * each segment (including canonical forms, unwrapped wrappers, nested shell /
 * eval / xargs / find -exec targets, and unsafe output redirections) against
 * the rules. Aggregation: any segment deny -> overall deny; else any segment
 * ask (including no-rule-match, which for shell is a fail-safe ask) -> overall
 * ask; all allow -> overall allow. A split parse failure yields
 * `{ verdict: "ask" }`: fail-safe, never an auto-allow and never a spurious
 * deny.
 */
export function evaluateShellPermission(
  command: string,
  rules: PermissionDomainRules,
): PermissionEvalResult {
  // Share the ordered entries across stages, leaving empty or unparseable commands cheap.
  let entries: ShellRuleEntries | undefined;
  const getRules = () => (entries ??= Object.entries(rules));
  return evaluateShellPermissionDepth(command, getRules, 0, false);
}

function evaluateShellPermissionDepth(
  command: string,
  getRules: () => ShellRuleEntries,
  depth: number,
  posixSubshell: boolean,
): PermissionEvalResult {
  const split = splitShellCommandLine(command);
  if (!split.ok) {
    return { verdict: "ask" };
  }
  if (split.segments.length === 0) {
    // Empty / comment-only command line: no rule can meaningfully match, so
    // do not vacuously allow it.
    return { verdict: "ask", segments: [] };
  }

  const segments: SegmentResult[] = split.segments.map((segment) =>
    evaluateSegment(segment, getRules, depth, posixSubshell),
  );

  const denySegment = segments.find((s) => s.verdict === "deny");
  if (denySegment) {
    return {
      verdict: "deny",
      ...(denySegment.matched ? { matched: denySegment.matched } : {}),
      segments,
    };
  }
  const askSegment = segments.find((s) => s.verdict === "ask");
  if (askSegment) {
    return {
      verdict: "ask",
      ...(askSegment.matched ? { matched: askSegment.matched } : {}),
      segments,
    };
  }
  const allowSegment = segments.find((s) => s.matched !== undefined);
  return {
    verdict: "allow",
    ...(allowSegment?.matched ? { matched: allowSegment.matched } : {}),
    segments,
  };
}

interface CompiledReadFileRule {
  readonly pattern: string;
  readonly action: PermissionRuleAction;
  readonly isAbsolute: boolean;
  readonly matchKey: string;
}

export interface CompileReadFileRulesOptions {
  /** Defaults to true on win32/darwin and false elsewhere. */
  caseInsensitive?: boolean;
}

export interface CompiledReadFileRules {
  readonly hasDenyRules: boolean;
  readonly hasAskRules: boolean;
  readonly hasAllowRules: boolean;
  /** Full read_file permission evaluation with exact parity to `evaluateReadFilePermission`. */
  evaluate(filePath: string): PermissionEvalResult;
  /**
   * Fast path for search/glob exclusion predicates where `allow` rules never
   * override `deny` or explicit `ask` and never trigger exclusion.
   */
  matchDenyOrAsk(filePath: string, includeAsk: boolean): PermissionMatch | undefined;
}

function matchFirstRuleInBucket(
  bucket: readonly CompiledReadFileRule[],
  fileKey: string,
  getRelative: () => string | undefined,
): PermissionMatch | undefined {
  for (let index = 0; index < bucket.length; index += 1) {
    const rule = bucket[index]!;
    if (rule.isAbsolute) {
      if (matchPermissionPattern(rule.matchKey, fileKey)) {
        return { pattern: rule.pattern, action: rule.action };
      }
    } else {
      const relative = getRelative();
      if (relative !== undefined && matchPermissionPattern(rule.matchKey, relative)) {
        return { pattern: rule.pattern, action: rule.action };
      }
    }
  }
  return undefined;
}

/**
 * Pre-compiles `read_file` rules for a fixed `workspaceRoot` so repeated
 * evaluations (such as filtering search/glob results) normalize patterns and
 * `workspaceRoot` once, partition rules into deny/ask/allow buckets sorted by
 * specificity (length descending, config order on ties), short-circuit on the
 * first winning match, and compute `fileKey` / `relativePath` at most once per
 * evaluated file.
 */
export function compileReadFileRules(
  rules: PermissionDomainRules,
  workspaceRoot: string,
  options?: CompileReadFileRulesOptions,
): CompiledReadFileRules {
  const caseInsensitive =
    options?.caseInsensitive ?? (process.platform === "win32" || process.platform === "darwin");
  const workspaceRootKey = pathMatchKey(workspaceRoot, caseInsensitive);

  const denyRules: CompiledReadFileRule[] = [];
  const askRules: CompiledReadFileRule[] = [];
  const allowRules: CompiledReadFileRule[] = [];

  for (const [pattern, action] of Object.entries(rules)) {
    const compiled: CompiledReadFileRule = {
      pattern,
      action,
      isAbsolute: isAbsolutePathPattern(pattern),
      matchKey: pathMatchKey(pattern, caseInsensitive),
    };
    if (action === "deny") {
      denyRules.push(compiled);
    } else if (action === "ask") {
      askRules.push(compiled);
    } else {
      allowRules.push(compiled);
    }
  }

  // Stable descending sort by pattern length matches `mostSpecific` (longest wins, config order on ties).
  const bySpecificityDesc = (left: CompiledReadFileRule, right: CompiledReadFileRule): number =>
    right.pattern.length - left.pattern.length;
  denyRules.sort(bySpecificityDesc);
  askRules.sort(bySpecificityDesc);
  allowRules.sort(bySpecificityDesc);

  const createRelativeResolver = (fileKey: string): (() => string | undefined) => {
    let computed = false;
    let cachedRelative: string | undefined;
    return () => {
      if (!computed) {
        computed = true;
        const relative = path.posix.relative(workspaceRootKey, fileKey);
        cachedRelative = isRelativePathEscape(relative) ? undefined : relative;
      }
      return cachedRelative;
    };
  };

  return {
    hasDenyRules: denyRules.length > 0,
    hasAskRules: askRules.length > 0,
    hasAllowRules: allowRules.length > 0,
    evaluate(filePath: string): PermissionEvalResult {
      if (denyRules.length === 0 && askRules.length === 0 && allowRules.length === 0) {
        return { verdict: "ask" };
      }
      const fileKey = pathMatchKey(filePath, caseInsensitive);
      const getRelative = createRelativeResolver(fileKey);

      const deny = matchFirstRuleInBucket(denyRules, fileKey, getRelative);
      if (deny) {
        return { verdict: "deny", matched: deny };
      }
      const ask = matchFirstRuleInBucket(askRules, fileKey, getRelative);
      if (ask) {
        return { verdict: "ask", matched: ask };
      }
      const allow = matchFirstRuleInBucket(allowRules, fileKey, getRelative);
      if (allow) {
        return { verdict: "allow", matched: allow };
      }
      return { verdict: "ask" };
    },
    matchDenyOrAsk(filePath: string, includeAsk: boolean): PermissionMatch | undefined {
      if (denyRules.length === 0 && (!includeAsk || askRules.length === 0)) {
        return undefined;
      }
      const fileKey = pathMatchKey(filePath, caseInsensitive);
      const getRelative = createRelativeResolver(fileKey);

      const deny = matchFirstRuleInBucket(denyRules, fileKey, getRelative);
      if (deny) {
        return deny;
      }
      if (includeAsk) {
        return matchFirstRuleInBucket(askRules, fileKey, getRelative);
      }
      return undefined;
    },
  };
}

/**
 * Evaluates a canonical (realpath'd) absolute `filePath` — resolved by the
 * caller — against read_file rules normalized at config-load time.
 *
 * - Absolute patterns match against the canonical path directly.
 * - Relative patterns have workspace-relative semantics: the path is
 *   expressed relative to `ctx.workspaceRoot`; if it escapes the workspace
 *   (`..` prefix or absolute), the pattern never matches. Otherwise the
 *   pattern is matched against the workspace-relative form with `/`
 *   separators.
 * - Path separators are normalized to `/` on both sides, and on Windows
 *   (NTFS) and macOS (default APFS/HFS+) both sides are lowercased because
 *   those filesystems are case-insensitive (akin to `pathCompareKey` in
 *   tools.ts); Linux and other POSIX platforms stay case-sensitive.
 *
 * No-match contract: when no rule matched, the result is
 * `{ verdict: "ask" }` with `matched` undefined. The CALLER distinguishes
 * this "ask from fallback" from "ask from rule" via `matched === undefined`
 * and substitutes its built-in location fallback.
 */
export function evaluateReadFilePermission(
  filePath: string,
  rules: PermissionDomainRules,
  ctx: { workspaceRoot: string },
): PermissionEvalResult {
  const entries = Object.entries(rules);
  if (entries.length === 0) {
    return { verdict: "ask" };
  }
  const caseInsensitive = process.platform === "win32" || process.platform === "darwin";
  const fileKey = pathMatchKey(filePath, caseInsensitive);
  const workspaceRootKey = pathMatchKey(ctx.workspaceRoot, caseInsensitive);
  let relativeComputed = false;
  let cachedRelative: string | undefined;

  const matches: PermissionMatch[] = [];
  for (const [pattern, action] of entries) {
    if (isAbsolutePathPattern(pattern)) {
      if (matchPermissionPattern(pathMatchKey(pattern, caseInsensitive), fileKey)) {
        matches.push({ pattern, action });
      }
    } else {
      if (!relativeComputed) {
        relativeComputed = true;
        const relative = path.posix.relative(workspaceRootKey, fileKey);
        cachedRelative = isRelativePathEscape(relative) ? undefined : relative;
      }
      if (
        cachedRelative !== undefined &&
        matchPermissionPattern(pathMatchKey(pattern, caseInsensitive), cachedRelative)
      ) {
        matches.push({ pattern, action });
      }
    }
  }
  return pickVerdict(matches);
}

/**
 * Low-level read_file pattern match with explicit case handling, exported so
 * case-insensitive (win32/darwin) and case-sensitive (linux) semantics can be
 * exercised on any platform. Prefer `evaluateReadFilePermission`, which derives
 * `caseInsensitive` from the current platform.
 */
export function matchReadFilePattern(
  pattern: string,
  filePath: string,
  workspaceRoot: string,
  caseInsensitive: boolean,
): boolean {
  if (isAbsolutePathPattern(pattern)) {
    return matchPermissionPattern(
      pathMatchKey(pattern, caseInsensitive),
      pathMatchKey(filePath, caseInsensitive),
    );
  }
  const relative = path.posix.relative(
    pathMatchKey(workspaceRoot, caseInsensitive),
    pathMatchKey(filePath, caseInsensitive),
  );
  if (isRelativePathEscape(relative)) {
    return false; // escapes the workspace: relative patterns never match
  }
  return matchPermissionPattern(pathMatchKey(pattern, caseInsensitive), relative);
}

function pathMatchKey(value: string, caseInsensitive: boolean): string {
  const key = value.replace(/\\/gu, "/");
  return caseInsensitive ? key.toLowerCase() : key;
}
