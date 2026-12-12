/**
 * Single authoritative POSIX simple-command tokenizer, canonicalizer, wrapper
 * unwrapper, and nested-command extractor for shell permission evaluation.
 *
 * Responsibilities:
 * - Tokenizes a simple shell segment (already split by `shell-split.ts`) into
 *   words and redirections in one pass.
 * - Detects unsafe output redirections while allowing safe input redirections,
 *   fd-to-fd / fd-close (`2>&1`, `>&2`, `>&-`), and `/dev/null`, `/dev/stdout`,
 *   `/dev/stderr` output targets.
 * - Strips leading redirections and `VAR=val` env assignments, dequotes and
 *   unescapes words (including ANSI-C `$'...'` hex/octal/unicode escapes), and
 *   derives both full-path and basename canonical forms.
 * - Iteratively unwraps command wrappers (`env`, `command`, `builtin`, `exec`,
 *   `nice`, `nohup`, `time`, `timeout`, `sudo`, `doas`) and leading POSIX shell
 *   keywords (`!`, `{`, `if`, `then`, `else`, `elif`, `do`, `while`, `until`,
 *   `coproc`, `function`) in a bounded loop, preserving every stage so both
 *   wrapper rules (e.g. `sudo *`) and inner command rules (e.g. `rm -rf *`)
 *   are evaluated.
 * - Extracts nested commands from `sh`/`bash`/`zsh`/`dash`/`ksh`/`ash` `-c`,
 *   `eval`, `xargs`, `find -exec/-execdir/-ok/-okdir`, and `env -S` for
 *   recursive permission evaluation.
 */

import { MAX_SHELL_PARSE_DEPTH } from "./shell-split.js";
import {
  isIdentContinue,
  isIdentStart,
  isSafeArithmeticBody,
  LEADING_SHELL_KEYWORDS,
  SAFE_OUTPUT_TARGETS,
  tokenizeSimpleCommand,
  type ParsedWord,
  type TokenizeSimpleCommandResult,
} from "./shell-tokenize.js";

export { tokenizeSimpleCommand, type ParsedWord, type TokenizeSimpleCommandResult };

export interface CanonicalStage {
  /** Raw source text for this stage (full segment for stage 0; raw word slice for unwrapped stages). */
  raw: string;
  /** Canonical command forms (env/redirections stripped, dequoted, plus basename form if path-qualified). */
  canonicalForms: string[];
}

export interface NestedScriptTarget {
  /** Inner command or script text to evaluate recursively. */
  script: string;
  /**
   * When set, overrides whether standalone `(( ... ))` inside `script` must
   * also be evaluated as POSIX nested subshells `( ( ... ) )` (true for
   * `sh`/`dash`/`ash`, false for `bash`/`zsh`/`ksh`).
   */
  posixSubshell?: boolean;
}

export interface AnalyzeSegmentOptions {
  posixSubshell?: boolean;
}

export interface SegmentAnalysis {
  ok: boolean;
  stages: CanonicalStage[];
  nestedTargets: NestedScriptTarget[];
  forceNoAllow: boolean;
}

const SUDO_SHELL_ENV_ASSIGNMENT_RE = /^[^\s=;&|<>()]+=/u;

const SHELL_INTERPRETERS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash"]);
const POSIX_SUBSHELL_INTERPRETERS = new Set(["sh", "dash", "ash"]);
const SHELL_KNOWN_LONG_BOOL_FLAGS = new Set([
  "--norc",
  "--noprofile",
  "--posix",
  "--login",
  "--restricted",
  "--verbose",
  "--noediting",
]);
const COPROC_COMPOUND_KEYWORDS = new Set(["{", "if", "while", "until", "for", "case", "select"]);
const FIND_EXEC_FLAGS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);

const ENV_BOOL_FLAGS = new Set([
  "-i",
  "-0",
  "-v",
  "-",
  "--ignore-environment",
  "--null",
  "--debug",
  "--list-signal-handling",
]);
const ENV_VALUE_FLAGS = new Set(["-u", "-C", "-P", "-a", "--unset", "--chdir", "--argv0"]);
const ENV_LONG_EQ_PREFIXES = [
  "--unset=",
  "--chdir=",
  "--argv0=",
  "--block-signal=",
  "--default-signal=",
  "--ignore-signal=",
];

const SUDO_BOOL_FLAGS = new Set([
  "-A",
  "-b",
  "-B",
  "-E",
  "-e",
  "-H",
  "-i",
  "-K",
  "-k",
  "-l",
  "-n",
  "-N",
  "-P",
  "-S",
  "-s",
  "-V",
  "-v",
  "--askpass",
  "--background",
  "--bell",
  "--preserve-env",
  "--edit",
  "--set-home",
  "--login",
  "--remove-timestamp",
  "--reset-timestamp",
  "--list",
  "--non-interactive",
  "--no-update",
  "--preserve-groups",
  "--stdin",
  "--shell",
  "--version",
  "--validate",
]);
const SUDO_SHORT_BOOL_CHARS = new Set([
  "A",
  "b",
  "B",
  "E",
  "e",
  "H",
  "i",
  "K",
  "k",
  "l",
  "n",
  "N",
  "P",
  "S",
  "s",
  "V",
  "v",
]);
const SUDO_SHORT_VALUE_CHARS = new Set(["C", "D", "g", "h", "p", "R", "r", "T", "t", "U", "u"]);
const SUDO_LONG_VALUE_FLAGS = new Set([
  "--close-from",
  "--chdir",
  "--group",
  "--host",
  "--prompt",
  "--chroot",
  "--role",
  "--command-timeout",
  "--type",
  "--other-user",
  "--user",
]);
const SUDO_LONG_EQ_PREFIXES = [
  "--close-from=",
  "--chdir=",
  "--group=",
  "--host=",
  "--prompt=",
  "--chroot=",
  "--role=",
  "--command-timeout=",
  "--type=",
  "--other-user=",
  "--user=",
  "--preserve-env=",
];

const DOAS_BOOL_FLAGS = new Set(["-L", "-n", "-S", "-s"]);
const DOAS_VALUE_FLAGS = new Set(["-C", "-u"]);

const TIME_BOOL_FLAGS = new Set([
  "-p",
  "-v",
  "-l",
  "-h",
  "-a",
  "-q",
  "--portability",
  "--verbose",
  "--append",
  "--quiet",
]);
const TIME_SHORT_BOOL_CHARS = new Set(["p", "v", "l", "h", "a", "q"]);
const TIME_VALUE_FLAGS = new Set(["-f", "--format", "-o", "--output"]);

const TIMEOUT_BOOL_FLAGS = new Set([
  "-v",
  "--verbose",
  "--foreground",
  "--preserve-status",
  "--no-create-group",
]);
const TIMEOUT_VALUE_FLAGS = new Set(["-k", "--kill-after", "-s", "--signal"]);

const XARGS_BOOL_FLAGS = new Set([
  "-0",
  "-o",
  "-p",
  "-r",
  "-t",
  "-x",
  "--null",
  "--open-tty",
  "--interactive",
  "--no-run-if-empty",
  "--verbose",
  "--exit",
  "--show-limits",
  "--eof",
  "--replace",
  "--max-lines",
]);
const XARGS_SHORT_BOOL_CHARS = new Set(["0", "o", "p", "r", "t", "x"]);
const XARGS_SHORT_VALUE_CHARS = new Set(["a", "d", "E", "I", "J", "L", "n", "P", "R", "S", "s"]);
const XARGS_SHORT_OPTIONAL_VALUE_CHARS = new Set(["e", "i", "l"]);
const XARGS_LONG_VALUE_FLAGS = new Set([
  "--arg-file",
  "--delimiter",
  "--max-args",
  "--max-procs",
  "--max-chars",
  "--process-slot-var",
]);

/**
 * Analyzes a single simple shell command segment into canonical stages,
 * nested command targets, and safety flags.
 */
export function analyzeSimpleCommand(
  segment: string,
  options?: AnalyzeSegmentOptions,
): SegmentAnalysis {
  const tokenized = tokenizeSimpleCommand(segment);
  if (!tokenized.ok) {
    return { ok: false, stages: [], nestedTargets: [], forceNoAllow: true };
  }

  let forceNoAllow = tokenized.hasUnsafeOutputRedirection || tokenized.hasSuspiciousEscape;
  const stages: CanonicalStage[] = [];
  const nestedTargets: NestedScriptTarget[] = [];

  const { words } = tokenized;
  if (words.length === 0) {
    stages.push({ raw: segment, canonicalForms: [] });
    return { ok: true, stages, nestedTargets, forceNoAllow };
  }

  let cursor = 0;
  let depth = 0;
  let isFirstStage = true;

  while (cursor < words.length) {
    if (depth >= MAX_SHELL_PARSE_DEPTH) {
      forceNoAllow = true;
      break;
    }

    const stageRaw = isFirstStage
      ? segment
      : words
          .slice(cursor)
          .map((w) => w.raw)
          .join(" ");
    isFirstStage = false;

    // Strip leading `VAR=val` assignments for command-head identification.
    // Force `ask` (never auto-allow) on any bare leading assignment — matching
    // `unwrapEnv` and `unwrapSudo` — so loader/interpreter overrides (e.g.
    // `BASH_ENV=...`, `ENV=...`, `LD_PRELOAD=...`, `NODE_OPTIONS=...`, or
    // `FOO[expr]=1`) cannot inherit an allow rule, while `deny` still wins.
    let cmdIdx = cursor;
    while (cmdIdx < words.length && isEnvAssignmentWord(words[cmdIdx]!)) {
      forceNoAllow = true;
      cmdIdx += 1;
    }

    if (cmdIdx >= words.length) {
      // Assignment-only stage (e.g. `FOO=1`).
      stages.push({ raw: stageRaw, canonicalForms: [] });
      break;
    }

    const head = words[cmdIdx]!;
    if (head.isDynamic) {
      forceNoAllow = true;
    }

    const stageWords = words.slice(cmdIdx);
    const canonicalForms = buildCanonicalForms(stageWords);
    stages.push({ raw: stageRaw, canonicalForms });

    const headValue = stripZshLeadingEquals(head);
    const headName = getCommandBasename(headValue);

    if (
      headName === "[[" &&
      stageWords.slice(1).some((w) => w.raw.includes("[") || w.value.includes("["))
    ) {
      // `[[` evaluates array subscripts in arithmetic context where bash/zsh
      // can execute substitutions inside single quotes.
      forceNoAllow = true;
    }

    if (
      !head.wasQuoted &&
      head.raw.startsWith("((") &&
      head.raw.endsWith("))") &&
      head.raw.length >= 4
    ) {
      const body = head.raw.slice(2, -2);
      if (options?.posixSubshell || !isSafeArithmeticBody(body)) {
        // Under POSIX-only shells (`sh`/`dash`/`ash`), `(( ... ))` executes as
        // nested subshells `( ( ... ) )`; at top level, non-arithmetic bodies
        // (e.g. `((rm -rf /))`, `((echo pwn > /tmp/out))`) must also fail closed
        // and be evaluated as shell commands so deny rules and redirection checks win.
        forceNoAllow = true;
        nestedTargets.push({
          script: body,
          ...(options?.posixSubshell ? { posixSubshell: true } : {}),
        });
      }
      break;
    }

    // Check nested command / dynamic dispatch commands first.
    if (SHELL_INTERPRETERS.has(headName)) {
      const shellNested = extractShellDashC(headName, stageWords);
      if (shellNested.forceNoAllow) {
        forceNoAllow = true;
      }
      if (shellNested.script !== undefined) {
        nestedTargets.push({
          script: shellNested.script,
          posixSubshell: shellNested.posixSubshell,
        });
      }
      break;
    }

    if (headName === "eval") {
      const evalNested = extractEvalTarget(stageWords);
      if (evalNested) {
        if (evalNested.forceNoAllow) {
          forceNoAllow = true;
        }
        if (evalNested.script !== undefined) {
          nestedTargets.push({ script: evalNested.script });
        }
      }
      break;
    }

    if (headName === "xargs") {
      forceNoAllow = true;
      const xargsTarget = extractXargsTarget(stageWords);
      if (xargsTarget !== undefined) {
        nestedTargets.push({ script: xargsTarget });
      }
      break;
    }

    if (headName === "find") {
      const findTargets = extractFindExecTargets(stageWords);
      if (findTargets.hasExec) {
        forceNoAllow = true;
        for (const script of findTargets.scripts) {
          nestedTargets.push({ script });
        }
      }
      break;
    }

    // Check wrapper unwrapping.
    const unwrapped = unwrapCommandStage(headName, head.wasQuoted, stageWords, cmdIdx);
    if (unwrapped.forceNoAllow) {
      forceNoAllow = true;
    }
    if (unwrapped.nestedTargets) {
      nestedTargets.push(...unwrapped.nestedTargets);
    }
    if (unwrapped.nextCursor === undefined || unwrapped.nextCursor <= cursor) {
      break;
    }

    cursor = unwrapped.nextCursor;
    depth += 1;
  }

  return { ok: true, stages, nestedTargets, forceNoAllow };
}

function isEnvAssignmentWord(word: ParsedWord): boolean {
  const s = word.raw.replace(/\\\r?\n/gu, "");
  if (s.length === 0 || !isIdentStart(s[0]!)) {
    return false;
  }
  let i = 1;
  while (i < s.length && isIdentContinue(s[i]!)) {
    i += 1;
  }
  if (s[i] === "[") {
    let bracketDepth = 0;
    while (i < s.length) {
      const ch = s[i]!;
      if (ch === "[") {
        bracketDepth += 1;
      } else if (ch === "]") {
        bracketDepth -= 1;
        if (bracketDepth === 0) {
          i += 1;
          break;
        }
      }
      i += 1;
    }
    if (bracketDepth !== 0) {
      return false;
    }
  }
  if (s[i] === "+") {
    i += 1;
  }
  return s[i] === "=";
}

/**
 * Strips a zsh leading unquoted `=` command expansion (e.g. `=rm` -> `rm`)
 * so canonical deny/ask matching and wrapper unwrapping recognize it.
 */
function stripZshLeadingEquals(word: ParsedWord): string {
  if (word.raw.startsWith("=") && word.value.startsWith("=") && word.value.length > 1) {
    return word.value.slice(1);
  }
  return word.value;
}

/**
 * Returns the command basename when `commandHead` contains `/` or `\` path
 * separators; otherwise returns `commandHead` unchanged.
 */
function getCommandBasename(commandHead: string): string {
  const lastSlash = Math.max(commandHead.lastIndexOf("/"), commandHead.lastIndexOf("\\"));
  if (lastSlash === -1) {
    return commandHead;
  }
  const base = commandHead.slice(lastSlash + 1);
  return base !== "" ? base : commandHead;
}

function buildCanonicalForms(stageWords: readonly ParsedWord[]): string[] {
  if (stageWords.length === 0) {
    return [];
  }
  const values = stageWords.map((w) => w.value);
  const fullForm = values.join(" ");
  const forms = [fullForm];

  const headWord = stageWords[0]!;
  const head = values[0]!;
  const strippedHead = stripZshLeadingEquals(headWord);
  if (strippedHead !== head) {
    forms.push([strippedHead, ...values.slice(1)].join(" "));
  }

  const base = getCommandBasename(strippedHead);
  if (base !== strippedHead && base !== "") {
    forms.push([base, ...values.slice(1)].join(" "));
  }

  return forms;
}

interface UnwrapResult {
  nextCursor?: number;
  forceNoAllow?: boolean;
  nestedTargets?: NestedScriptTarget[];
}

function unwrapCommandStage(
  headName: string,
  headWasQuoted: boolean,
  stageWords: readonly ParsedWord[],
  cmdIdx: number,
): UnwrapResult {
  // Leading unquoted POSIX/zsh shell keywords and precommand modifiers.
  if (!headWasQuoted && LEADING_SHELL_KEYWORDS.has(headName)) {
    return stageWords.length > 1 ? { nextCursor: cmdIdx + 1 } : {};
  }
  if (!headWasQuoted && headName === "coproc") {
    let offset = 1;
    // Skip optional `coproc NAME` only when followed by `{` or a compound
    // keyword, so `coproc rm -rf /` still unwraps `rm`.
    if (
      offset + 1 < stageWords.length &&
      !stageWords[offset]!.wasQuoted &&
      !COPROC_COMPOUND_KEYWORDS.has(stageWords[offset]!.value) &&
      !stageWords[offset + 1]!.wasQuoted &&
      COPROC_COMPOUND_KEYWORDS.has(stageWords[offset + 1]!.value)
    ) {
      offset += 1;
    }
    return offset < stageWords.length ? { nextCursor: cmdIdx + offset } : {};
  }
  if (!headWasQuoted && headName === "function") {
    let offset = 1;
    // Skip optional function name and opening `{`.
    if (offset < stageWords.length && stageWords[offset]!.value !== "{") {
      offset += 1;
    }
    if (offset < stageWords.length && stageWords[offset]!.value === "{") {
      offset += 1;
    }
    return offset < stageWords.length ? { nextCursor: cmdIdx + offset } : {};
  }

  switch (headName) {
    case "env":
      return unwrapEnv(stageWords, cmdIdx);
    case "command":
      return unwrapCommandBuiltin(stageWords, cmdIdx);
    case "builtin":
      return unwrapSimpleFlagless(stageWords, cmdIdx);
    case "exec":
      return unwrapExec(stageWords, cmdIdx);
    case "nice":
      return unwrapNice(stageWords, cmdIdx);
    case "nohup":
      return unwrapSimpleFlagless(stageWords, cmdIdx);
    case "time":
      return unwrapTime(stageWords, cmdIdx);
    case "timeout":
      return unwrapTimeout(stageWords, cmdIdx);
    case "sudo":
      return unwrapSudo(stageWords, cmdIdx);
    case "doas":
      return unwrapDoas(stageWords, cmdIdx);
    default:
      return {};
  }
}

function unwrapSimpleFlagless(stageWords: readonly ParsedWord[], cmdIdx: number): UnwrapResult {
  let i = 1;
  if (i < stageWords.length && (stageWords[i]!.value === "--" || stageWords[i]!.value === "-")) {
    i += 1;
  }
  return i < stageWords.length ? { nextCursor: cmdIdx + i } : {};
}

function unwrapEnv(stageWords: readonly ParsedWord[], cmdIdx: number): UnwrapResult {
  let i = 1;
  let afterDoubleDash = false;
  let forceNoAllow = false;

  const buildSplitStringScript = (splitVal: string, trailingStart: number): string => {
    const trailing = stageWords
      .slice(trailingStart)
      .map((w) => w.raw)
      .join(" ");
    return trailing !== "" ? `env ${splitVal} ${trailing}` : `env ${splitVal}`;
  };

  while (i < stageWords.length) {
    const word = stageWords[i]!;
    const val = word.value;

    if (!afterDoubleDash && val === "--") {
      afterDoubleDash = true;
      i += 1;
      continue;
    }

    if (!afterDoubleDash) {
      if (val === "-S" || val === "--split-string") {
        const argWord = stageWords[i + 1];
        if (!argWord) {
          return { forceNoAllow: true };
        }
        return {
          forceNoAllow: true,
          nestedTargets: [{ script: buildSplitStringScript(argWord.value, i + 2) }],
        };
      }
      if (val.startsWith("--split-string=")) {
        const splitVal = val.slice("--split-string=".length);
        return {
          forceNoAllow: true,
          nestedTargets: [{ script: buildSplitStringScript(splitVal, i + 1) }],
        };
      }
      if (val.startsWith("-S") && val.length > 2) {
        const splitVal = val.slice(2);
        return {
          forceNoAllow: true,
          nestedTargets: [{ script: buildSplitStringScript(splitVal, i + 1) }],
        };
      }

      if (ENV_BOOL_FLAGS.has(val)) {
        i += 1;
        continue;
      }
      if (ENV_VALUE_FLAGS.has(val)) {
        if (val === "-C" || val === "--chdir" || val === "-P") {
          forceNoAllow = true;
        }
        i += 2;
        continue;
      }
      if (ENV_LONG_EQ_PREFIXES.some((prefix) => val.startsWith(prefix))) {
        if (val.startsWith("--chdir=")) {
          forceNoAllow = true;
        }
        i += 1;
        continue;
      }
      // Short combined or attached flags (e.g. `-iv`, `-uHOME`, `-C/tmp`, `-iS ...`).
      if (val.startsWith("-") && !val.startsWith("--") && val.length > 1) {
        let j = 1;
        let consumedNext = false;
        let unknownFlag = false;
        while (j < val.length) {
          const flag = val[j]!;
          if (flag === "i" || flag === "0" || flag === "v") {
            j += 1;
            continue;
          }
          if (flag === "u" || flag === "C" || flag === "P" || flag === "a") {
            if (flag === "C" || flag === "P") {
              forceNoAllow = true;
            }
            if (j + 1 === val.length) {
              consumedNext = true;
            }
            break;
          }
          if (flag === "S") {
            const rest = val.slice(j + 1);
            const splitVal = rest !== "" ? rest : stageWords[i + 1]?.value;
            const trailingStart = rest !== "" ? i + 1 : i + 2;
            return {
              forceNoAllow: true,
              ...(splitVal !== undefined
                ? { nestedTargets: [{ script: buildSplitStringScript(splitVal, trailingStart) }] }
                : {}),
            };
          }
          unknownFlag = true;
          break;
        }
        if (unknownFlag) {
          forceNoAllow = true;
          i += 1;
          continue;
        }
        i += consumedNext ? 2 : 1;
        continue;
      }
      if (val.startsWith("--")) {
        forceNoAllow = true;
        i += 1;
        continue;
      }
    }

    // `env` treats any `NAME=VAL` argument before the command as an env assignment.
    // Force `ask` (never auto-allow) so dangerous overrides like `env LD_PRELOAD=... ls`
    // or `env PATH=... ls` cannot inherit an inner allow rule, while still unwrapping
    // so `deny` rules always win.
    if (val.includes("=") && !val.startsWith("=")) {
      forceNoAllow = true;
      i += 1;
      continue;
    }

    return { nextCursor: cmdIdx + i, ...(forceNoAllow ? { forceNoAllow } : {}) };
  }

  return forceNoAllow ? { forceNoAllow } : {};
}

function unwrapCommandBuiltin(stageWords: readonly ParsedWord[], cmdIdx: number): UnwrapResult {
  let i = 1;
  let forceNoAllow = false;

  while (i < stageWords.length) {
    const val = stageWords[i]!.value;
    if (val === "--" || val === "-") {
      i += 1;
      break;
    }
    if (val.startsWith("-") && !val.startsWith("--") && val.length > 1) {
      let isQueryOnly = false;
      let unknownFlag = false;
      for (let j = 1; j < val.length; j += 1) {
        const flag = val[j]!;
        if (flag === "v" || flag === "V") {
          isQueryOnly = true;
        } else if (flag !== "p") {
          unknownFlag = true;
        }
      }
      if (isQueryOnly) {
        // `command -v` / `command -V` only queries command resolution; do not unwrap.
        return {};
      }
      if (unknownFlag) {
        forceNoAllow = true;
      }
      i += 1;
      continue;
    }
    if (val.startsWith("--")) {
      forceNoAllow = true;
      i += 1;
      continue;
    }
    break;
  }

  if (i >= stageWords.length) {
    return forceNoAllow ? { forceNoAllow } : {};
  }
  return { nextCursor: cmdIdx + i, ...(forceNoAllow ? { forceNoAllow } : {}) };
}

function unwrapExec(stageWords: readonly ParsedWord[], cmdIdx: number): UnwrapResult {
  let i = 1;
  let forceNoAllow = false;

  while (i < stageWords.length) {
    const val = stageWords[i]!.value;
    if (val === "--" || val === "-") {
      i += 1;
      break;
    }
    if (val === "-a") {
      i += 2;
      continue;
    }
    if (val.startsWith("-") && !val.startsWith("--") && val.length > 1) {
      let j = 1;
      let consumedNext = false;
      let unknownFlag = false;
      while (j < val.length) {
        const flag = val[j]!;
        if (flag === "c" || flag === "l") {
          j += 1;
          continue;
        }
        if (flag === "a") {
          if (j + 1 === val.length) {
            consumedNext = true;
          }
          break;
        }
        unknownFlag = true;
        break;
      }
      if (unknownFlag) {
        forceNoAllow = true;
      }
      i += consumedNext ? 2 : 1;
      continue;
    }
    if (val.startsWith("--")) {
      forceNoAllow = true;
      i += 1;
      continue;
    }
    break;
  }

  if (i >= stageWords.length) {
    return forceNoAllow ? { forceNoAllow } : {};
  }
  return { nextCursor: cmdIdx + i, ...(forceNoAllow ? { forceNoAllow } : {}) };
}

function unwrapNice(stageWords: readonly ParsedWord[], cmdIdx: number): UnwrapResult {
  let i = 1;
  let forceNoAllow = false;

  while (i < stageWords.length) {
    const val = stageWords[i]!.value;
    if (val === "--") {
      i += 1;
      break;
    }
    if (val === "-n" || val === "--adjustment") {
      i += 2;
      continue;
    }
    if (val.startsWith("--adjustment=") || (val.startsWith("-n") && val.length > 2)) {
      i += 1;
      continue;
    }
    // Obsolete `nice -10` or `nice --10` adjustment forms.
    if (/^--?[0-9]+$/u.test(val)) {
      i += 1;
      continue;
    }
    if (val.startsWith("-")) {
      forceNoAllow = true;
      i += 1;
      continue;
    }
    break;
  }

  if (i >= stageWords.length) {
    return forceNoAllow ? { forceNoAllow } : {};
  }
  return { nextCursor: cmdIdx + i, ...(forceNoAllow ? { forceNoAllow } : {}) };
}

function unwrapTime(stageWords: readonly ParsedWord[], cmdIdx: number): UnwrapResult {
  let i = 1;
  let forceNoAllow = false;

  while (i < stageWords.length) {
    const val = stageWords[i]!.value;
    if (val === "--") {
      i += 1;
      break;
    }
    if (TIME_BOOL_FLAGS.has(val)) {
      i += 1;
      continue;
    }
    if (TIME_VALUE_FLAGS.has(val)) {
      if (val === "-o" || val === "--output") {
        const outWord = stageWords[i + 1];
        if (!outWord || outWord.isDynamic || !SAFE_OUTPUT_TARGETS.has(outWord.value)) {
          forceNoAllow = true;
        }
      }
      i += 2;
      continue;
    }
    if (val.startsWith("--format=")) {
      i += 1;
      continue;
    }
    if (val.startsWith("--output=")) {
      const target = val.slice("--output=".length);
      if (stageWords[i]!.isDynamic || !SAFE_OUTPUT_TARGETS.has(target)) {
        forceNoAllow = true;
      }
      i += 1;
      continue;
    }
    if (val.startsWith("-") && !val.startsWith("--") && val.length > 1) {
      let j = 1;
      let consumedNext = false;
      let unknownFlag = false;
      while (j < val.length) {
        const flag = val[j]!;
        if (TIME_SHORT_BOOL_CHARS.has(flag)) {
          j += 1;
          continue;
        }
        if (flag === "f") {
          if (j + 1 === val.length) {
            consumedNext = true;
          }
          break;
        }
        if (flag === "o") {
          if (j + 1 === val.length) {
            const outWord = stageWords[i + 1];
            if (!outWord || outWord.isDynamic || !SAFE_OUTPUT_TARGETS.has(outWord.value)) {
              forceNoAllow = true;
            }
            consumedNext = true;
          } else {
            const target = val.slice(j + 1);
            if (stageWords[i]!.isDynamic || !SAFE_OUTPUT_TARGETS.has(target)) {
              forceNoAllow = true;
            }
          }
          break;
        }
        unknownFlag = true;
        break;
      }
      if (unknownFlag) {
        forceNoAllow = true;
      }
      i += consumedNext ? 2 : 1;
      continue;
    }
    if (val.startsWith("-")) {
      forceNoAllow = true;
      i += 1;
      continue;
    }
    break;
  }

  if (i >= stageWords.length) {
    return forceNoAllow ? { forceNoAllow } : {};
  }
  return { nextCursor: cmdIdx + i, ...(forceNoAllow ? { forceNoAllow } : {}) };
}

function unwrapTimeout(stageWords: readonly ParsedWord[], cmdIdx: number): UnwrapResult {
  let i = 1;
  let forceNoAllow = false;

  while (i < stageWords.length) {
    const val = stageWords[i]!.value;
    if (val === "--") {
      i += 1;
      break;
    }
    if (TIMEOUT_BOOL_FLAGS.has(val)) {
      i += 1;
      continue;
    }
    if (TIMEOUT_VALUE_FLAGS.has(val)) {
      i += 2;
      continue;
    }
    if (val.startsWith("--kill-after=") || val.startsWith("--signal=")) {
      i += 1;
      continue;
    }
    if (val.startsWith("-") && !val.startsWith("--") && val.length > 1) {
      let j = 1;
      let consumedNext = false;
      let unknownFlag = false;
      while (j < val.length) {
        const flag = val[j]!;
        if (flag === "v") {
          j += 1;
          continue;
        }
        if (flag === "k" || flag === "s") {
          if (j + 1 === val.length) {
            consumedNext = true;
          }
          break;
        }
        unknownFlag = true;
        break;
      }
      if (unknownFlag) {
        forceNoAllow = true;
      }
      i += consumedNext ? 2 : 1;
      continue;
    }
    if (val.startsWith("-")) {
      forceNoAllow = true;
      i += 1;
      continue;
    }
    break;
  }

  // Skip the mandatory DURATION positional argument.
  if (i < stageWords.length) {
    i += 1;
  }

  if (i >= stageWords.length) {
    return forceNoAllow ? { forceNoAllow } : {};
  }
  return { nextCursor: cmdIdx + i, ...(forceNoAllow ? { forceNoAllow } : {}) };
}

function unwrapSudo(stageWords: readonly ParsedWord[], cmdIdx: number): UnwrapResult {
  let i = 1;
  let afterDoubleDash = false;
  let forceNoAllow = false;
  let shellMode = false;
  const shellEnvTargets: NestedScriptTarget[] = [];

  while (i < stageWords.length) {
    const val = stageWords[i]!.value;
    if (!afterDoubleDash && val === "--") {
      afterDoubleDash = true;
      i += 1;
      continue;
    }
    if (!afterDoubleDash) {
      if (SUDO_BOOL_FLAGS.has(val)) {
        if (val === "-s" || val === "-i" || val === "--shell" || val === "--login") {
          forceNoAllow = true;
          shellMode = true;
        }
        i += 1;
        continue;
      }
      if (SUDO_LONG_VALUE_FLAGS.has(val)) {
        i += 2;
        continue;
      }
      if (SUDO_LONG_EQ_PREFIXES.some((prefix) => val.startsWith(prefix))) {
        i += 1;
        continue;
      }
      if (val.startsWith("-") && !val.startsWith("--") && val.length > 1) {
        let j = 1;
        let consumedNext = false;
        let unknownFlag = false;
        while (j < val.length) {
          const flag = val[j]!;
          if (SUDO_SHORT_BOOL_CHARS.has(flag)) {
            if (flag === "s" || flag === "i") {
              forceNoAllow = true;
              shellMode = true;
            }
            j += 1;
            continue;
          }
          if (SUDO_SHORT_VALUE_CHARS.has(flag)) {
            if (j + 1 === val.length) {
              consumedNext = true;
            }
            break;
          }
          unknownFlag = true;
          break;
        }
        if (unknownFlag) {
          forceNoAllow = true;
          i += 1;
          continue;
        }
        i += consumedNext ? 2 : 1;
        continue;
      }
      if (val.startsWith("--")) {
        forceNoAllow = true;
        i += 1;
        continue;
      }
    }

    // `sudo` accepts `NAME=VAL` environment assignments before the command
    // (unless `--` ended option/env parsing), including non-identifier names
    // like `a-b=1` or `BASH_FUNC_x%%=1`. Force `ask` so loader/path overrides
    // cannot inherit an inner allow rule. In shell mode (`-s`/`-i`), reject
    // whitespace or shell metacharacters before `=` so quoted scripts like
    // `sudo -s "echo a=b; rm -rf /"` are not skipped, and also record skipped
    // `NAME=...` operands as nested script targets so quoted shell-mode scripts
    // like `sudo -s "FOO=1; rm -rf /"` or `sudo -s "FOO=1 rm -rf /"` still hit
    // deny rules while `sudo -s "FOO=a b" rm -rf /` continues to unwrap `rm`.
    const isSudoEnvAssignment =
      !afterDoubleDash &&
      (shellMode
        ? SUDO_SHELL_ENV_ASSIGNMENT_RE.test(val)
        : val.includes("=") && !val.startsWith("="));
    if (isSudoEnvAssignment) {
      forceNoAllow = true;
      if (shellMode) {
        shellEnvTargets.push({ script: val });
      }
      i += 1;
      continue;
    }

    if (shellMode) {
      // `sudo -s` / `sudo -i` passes remaining operands to `$SHELL -c`. Keep
      // `nextCursor` so argv-style invocations like `sudo -i sh -c "rm -rf /"`
      // unwrap normally, and also emit a `nestedTargets` entry so compound
      // shell strings like `sudo -s "echo ok; rm -rf /"` split and hit deny rules.
      const script = stageWords
        .slice(i)
        .map((w) => w.value)
        .join(" ");
      return {
        nextCursor: cmdIdx + i,
        forceNoAllow: true,
        nestedTargets: [...shellEnvTargets, { script }],
      };
    }

    return { nextCursor: cmdIdx + i, ...(forceNoAllow ? { forceNoAllow } : {}) };
  }

  return {
    ...(forceNoAllow ? { forceNoAllow } : {}),
    ...(shellEnvTargets.length > 0 ? { nestedTargets: shellEnvTargets } : {}),
  };
}

function unwrapDoas(stageWords: readonly ParsedWord[], cmdIdx: number): UnwrapResult {
  let i = 1;
  let forceNoAllow = false;

  while (i < stageWords.length) {
    const val = stageWords[i]!.value;
    if (val === "--") {
      i += 1;
      break;
    }
    if (DOAS_BOOL_FLAGS.has(val)) {
      if (val === "-s") {
        forceNoAllow = true;
      }
      i += 1;
      continue;
    }
    if (DOAS_VALUE_FLAGS.has(val)) {
      i += 2;
      continue;
    }
    if (val.startsWith("-") && !val.startsWith("--") && val.length > 1) {
      let j = 1;
      let consumedNext = false;
      let unknownFlag = false;
      while (j < val.length) {
        const flag = val[j]!;
        if (flag === "L" || flag === "n" || flag === "S" || flag === "s") {
          if (flag === "s") {
            forceNoAllow = true;
          }
          j += 1;
          continue;
        }
        if (flag === "C" || flag === "u") {
          if (j + 1 === val.length) {
            consumedNext = true;
          }
          break;
        }
        unknownFlag = true;
        break;
      }
      if (unknownFlag) {
        forceNoAllow = true;
      }
      i += consumedNext ? 2 : 1;
      continue;
    }
    if (val.startsWith("--")) {
      forceNoAllow = true;
      i += 1;
      continue;
    }
    break;
  }

  if (i >= stageWords.length) {
    return forceNoAllow ? { forceNoAllow } : {};
  }
  return { nextCursor: cmdIdx + i, ...(forceNoAllow ? { forceNoAllow } : {}) };
}

function extractShellDashC(
  headName: string,
  stageWords: readonly ParsedWord[],
): {
  script?: string;
  forceNoAllow: boolean;
  posixSubshell: boolean;
} {
  let i = 1;
  let hasDashC = false;
  let forceNoAllow = false;
  const posixSubshell = POSIX_SUBSHELL_INTERPRETERS.has(headName);
  const supportsAttachedDashO = headName === "zsh" || headName === "ksh";
  const supportsDashCapO = headName === "bash";

  while (i < stageWords.length) {
    const val = stageWords[i]!.value;
    if (val === "--" || val === "-") {
      i += 1;
      break;
    }
    if (val === "--rcfile" || val === "--init-file") {
      // `--rcfile` / `--init-file` sources an arbitrary startup script in
      // addition to `-c` — never auto-allow, while still advancing past its
      // path so `-c <script>` is extracted and evaluated for `deny` rules.
      forceNoAllow = true;
      i += 2;
      continue;
    }
    if (val === "-o" || val === "+o" || (supportsDashCapO && (val === "-O" || val === "+O"))) {
      i += 2;
      continue;
    }
    if (val.startsWith("--")) {
      if (!SHELL_KNOWN_LONG_BOOL_FLAGS.has(val)) {
        forceNoAllow = true;
      }
      i += 1;
      continue;
    }
    if (val.startsWith("+") && val.length > 1) {
      let extraArgs = 0;
      for (let j = 1; j < val.length; j += 1) {
        const flag = val[j]!;
        if (flag === "o") {
          if (supportsAttachedDashO && j + 1 < val.length) {
            // `zsh` / `ksh` treat trailing characters after `+o` as the
            // attached option name, consuming 0 additional argv tokens.
            break;
          }
          extraArgs += 1;
        } else if (supportsDashCapO && flag === "O") {
          extraArgs += 1;
        }
      }
      i += 1 + extraArgs;
      continue;
    }
    if (val.startsWith("-") && val.length > 1) {
      let extraArgs = 0;
      for (let j = 1; j < val.length; j += 1) {
        const flag = val[j]!;
        if (flag === "c") {
          hasDashC = true;
        } else if (flag === "o") {
          if (supportsAttachedDashO && j + 1 < val.length) {
            // `zsh` / `ksh` treat trailing characters after `-o` (e.g.
            // `-ointeractivecomments`, `-cfoerr_exit`) as the attached option
            // name, consuming 0 additional argv tokens.
            break;
          }
          extraArgs += 1;
        } else if (supportsDashCapO && flag === "O") {
          extraArgs += 1;
        }
      }
      i += 1 + extraArgs;
      continue;
    }
    break;
  }

  if (!hasDashC) {
    // Invoking a shell without `-c` reads commands from stdin, heredoc,
    // herestring, pipe, or a script file — never auto-allow.
    return { forceNoAllow: true, posixSubshell };
  }

  const scriptWord = stageWords[i];
  if (!scriptWord) {
    return { forceNoAllow: true, posixSubshell };
  }
  return {
    script: scriptWord.value,
    forceNoAllow: forceNoAllow || scriptWord.isDynamic,
    posixSubshell,
  };
}

function extractEvalTarget(
  stageWords: readonly ParsedWord[],
): { script?: string; forceNoAllow: boolean } | undefined {
  let i = 1;
  if (i < stageWords.length && (stageWords[i]!.value === "--" || stageWords[i]!.value === "-")) {
    i += 1;
  }
  if (i >= stageWords.length) {
    return undefined;
  }
  const evalArgs = stageWords.slice(i);
  const isDynamic = evalArgs.some((w) => w.isDynamic);
  const script = evalArgs.map((w) => w.value).join(" ");
  return { script, forceNoAllow: isDynamic };
}

function extractXargsTarget(stageWords: readonly ParsedWord[]): string | undefined {
  let i = 1;
  while (i < stageWords.length) {
    const val = stageWords[i]!.value;
    if (val === "--") {
      i += 1;
      break;
    }
    if (XARGS_BOOL_FLAGS.has(val)) {
      i += 1;
      continue;
    }
    if (XARGS_LONG_VALUE_FLAGS.has(val)) {
      i += 2;
      continue;
    }
    if (val.startsWith("--") && val.includes("=")) {
      i += 1;
      continue;
    }
    if (val.startsWith("-") && !val.startsWith("--") && val.length > 1) {
      let j = 1;
      let consumedNext = false;
      while (j < val.length) {
        const flag = val[j]!;
        if (XARGS_SHORT_BOOL_CHARS.has(flag)) {
          j += 1;
          continue;
        }
        if (XARGS_SHORT_VALUE_CHARS.has(flag)) {
          if (j + 1 === val.length) {
            consumedNext = true;
          }
          break;
        }
        if (XARGS_SHORT_OPTIONAL_VALUE_CHARS.has(flag)) {
          // Optional attached argument (`-i{}` or bare `-i`); never consumes next token.
          break;
        }
        break;
      }
      i += consumedNext ? 2 : 1;
      continue;
    }
    if (val.startsWith("--")) {
      i += 1;
      continue;
    }
    break;
  }

  if (i >= stageWords.length) {
    return undefined;
  }
  return stageWords
    .slice(i)
    .map((w) => w.raw)
    .join(" ");
}

function extractFindExecTargets(stageWords: readonly ParsedWord[]): {
  hasExec: boolean;
  scripts: string[];
} {
  let hasExec = false;
  const scripts: string[] = [];
  let i = 1;

  while (i < stageWords.length) {
    if (FIND_EXEC_FLAGS.has(stageWords[i]!.value)) {
      hasExec = true;
      i += 1;
      const execWords: ParsedWord[] = [];
      while (i < stageWords.length) {
        const val = stageWords[i]!.value;
        if (val === ";" || (val === "+" && execWords[execWords.length - 1]?.value === "{}")) {
          i += 1;
          break;
        }
        execWords.push(stageWords[i]!);
        i += 1;
      }
      if (execWords.length > 0) {
        scripts.push(execWords.map((w) => w.raw).join(" "));
      }
      continue;
    }
    i += 1;
  }

  return { hasExec, scripts };
}
