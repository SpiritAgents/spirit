/**
 * Stage 1 POSIX simple-command lexer and tokenizer for shell permission evaluation.
 *
 * Separates words from redirections in a single pass, decodes quotes and escapes
 * (including ANSI-C `$'...'` hex/octal/unicode escapes), recognizes standalone
 * `(( ... ))` arithmetic compound commands, and flags unsafe output redirections
 * and suspicious escapes.
 */

import {
  findArithmeticCommandEnd,
  findBacktickEnd,
  findDollarParenEnd,
  findMatchingParen,
  findParameterExpansionEnd,
  skipAnsiCQuoted,
} from "./shell-split.js";

export interface ParsedWord {
  raw: string;
  value: string;
  wasQuoted: boolean;
  isDynamic: boolean;
}

export interface TokenizeSimpleCommandResult {
  ok: boolean;
  words: ParsedWord[];
  redirectionTargets: ParsedWord[];
  hasUnsafeOutputRedirection: boolean;
  hasSuspiciousEscape: boolean;
}

export const SAFE_OUTPUT_TARGETS = new Set(["/dev/null", "/dev/stdout", "/dev/stderr"]);
const DIGITS_RE = /^[0-9]+$/u;

export const LEADING_SHELL_KEYWORDS = new Set([
  "!",
  "{",
  "if",
  "then",
  "else",
  "elif",
  "do",
  "while",
  "until",
  "noglob",
  "nocorrect",
  "-",
]);

/**
 * Single-pass POSIX simple-command tokenizer: separates words from redirections,
 * decodes quotes/escapes (including ANSI-C `$'...'`), and detects unsafe output
 * redirections.
 */
export function tokenizeSimpleCommand(segment: string): TokenizeSimpleCommandResult {
  const words: ParsedWord[] = [];
  const redirectionTargets: ParsedWord[] = [];
  let hasUnsafeOutputRedirection = false;
  let hasSuspiciousEscape = false;

  let i = 0;
  while (i < segment.length) {
    while (i < segment.length && isSpace(segment[i]!)) {
      i += 1;
    }
    if (i >= segment.length) {
      break;
    }

    if (
      segment[i] === "(" &&
      segment[i + 1] === "(" &&
      words.every((w) => !w.wasQuoted && LEADING_SHELL_KEYWORDS.has(w.value))
    ) {
      // Recognize standalone `(( ... ))` arithmetic compound commands so
      // comparison/shift operators (`>`, `>=`, `>>`) inside the expression are
      // not misclassified as file redirections, while trailing redirections
      // after `))` continue to be parsed normally.
      const arithEnd = findArithmeticCommandEnd(segment, i);
      if (arithEnd !== -1) {
        const raw = segment.slice(i, arithEnd);
        const body = segment.slice(i + 2, arithEnd - 2);
        words.push({
          raw,
          value: raw,
          wasQuoted: false,
          isDynamic: !isSafeArithmeticBody(body),
        });
        i = arithEnd;
        continue;
      }
    }

    const redir = tryReadRedirection(segment, i);
    if (redir) {
      if (!redir.ok) {
        return {
          ok: false,
          words: [],
          redirectionTargets: [],
          hasUnsafeOutputRedirection: true,
          hasSuspiciousEscape: true,
        };
      }
      if (redir.unsafeOutput) {
        hasUnsafeOutputRedirection = true;
      }
      if (redir.hasSuspiciousEscape) {
        hasSuspiciousEscape = true;
      }
      if (redir.fileTarget) {
        redirectionTargets.push(redir.fileTarget);
      }
      i = redir.nextIndex;
      continue;
    }

    const wordResult = readWord(segment, i);
    if (!wordResult.ok) {
      return {
        ok: false,
        words: [],
        redirectionTargets: [],
        hasUnsafeOutputRedirection: true,
        hasSuspiciousEscape: true,
      };
    }
    if (wordResult.hasSuspiciousEscape) {
      hasSuspiciousEscape = true;
    }
    if (wordResult.word) {
      words.push(wordResult.word);
    }
    i = wordResult.nextIndex;
  }

  return { ok: true, words, redirectionTargets, hasUnsafeOutputRedirection, hasSuspiciousEscape };
}

interface RedirReadResult {
  ok: boolean;
  nextIndex: number;
  unsafeOutput: boolean;
  hasSuspiciousEscape: boolean;
  fileTarget?: ParsedWord;
}

function tryReadRedirection(segment: string, start: number): RedirReadResult | undefined {
  let i = start;
  let hasFdPrefix = false;

  // Optional leading numeric file descriptor `[n]` immediately adjacent to `<` or `>`.
  let d = i;
  while (d < segment.length && isDigit(segment[d]!)) {
    d += 1;
  }
  if (
    d > i &&
    d < segment.length &&
    (segment[d] === ">" || segment[d] === "<") &&
    segment[d + 1] !== "("
  ) {
    hasFdPrefix = true;
    i = d;
  }

  let op: string | undefined;
  const three = segment.slice(i, i + 3);
  const two = segment.slice(i, i + 2);
  const one = segment[i]!;

  if (!hasFdPrefix && three === "&>>") {
    op = "&>>";
  } else if (!hasFdPrefix && two === "&>") {
    op = "&>";
  } else if (three === "<<<") {
    op = "<<<";
  } else if (three === "<<-") {
    op = "<<-";
  } else if (two === "<<") {
    op = "<<";
  } else if (two === ">>") {
    op = ">>";
  } else if (two === ">|") {
    op = ">|";
  } else if (two === ">&") {
    op = ">&";
  } else if (two === "<&") {
    op = "<&";
  } else if (two === "<>") {
    op = "<>";
  } else if (one === ">" && segment[i + 1] !== "(") {
    op = ">";
  } else if (one === "<" && segment[i + 1] !== "(") {
    op = "<";
  }

  if (!op) {
    return undefined;
  }

  i += op.length;
  while (i < segment.length && (segment[i] === " " || segment[i] === "\t")) {
    i += 1;
  }

  // Read target word if present and not immediately another redirection operator.
  let target: ParsedWord | undefined;
  let hasSuspiciousEscape = false;
  if (i < segment.length && !isRedirectionOperatorStart(segment, i)) {
    const wordRes = readWord(segment, i);
    if (!wordRes.ok) {
      return { ok: false, nextIndex: i, unsafeOutput: true, hasSuspiciousEscape: true };
    }
    target = wordRes.word;
    hasSuspiciousEscape = wordRes.hasSuspiciousEscape;
    i = wordRes.nextIndex;
  }

  const unsafeOutput = isUnsafeOutputRedirection(op, hasFdPrefix, target);
  const fileTarget = isFilePathRedirectionTarget(op, target) ? target : undefined;
  return {
    ok: true,
    nextIndex: i,
    unsafeOutput,
    hasSuspiciousEscape,
    ...(fileTarget ? { fileTarget } : {}),
  };
}

function isFilePathRedirectionTarget(op: string, target: ParsedWord | undefined): boolean {
  if (!target) {
    return false;
  }
  if (op === "<<" || op === "<<-" || op === "<<<" || op === "<&") {
    return false;
  }
  if (op === ">&") {
    return !(!target.isDynamic && (DIGITS_RE.test(target.value) || target.value === "-"));
  }
  return true;
}

function isUnsafeOutputRedirection(
  op: string,
  hasFdPrefix: boolean,
  target: ParsedWord | undefined,
): boolean {
  // Input redirections are never output redirections.
  if (op === "<" || op === "<<" || op === "<<-" || op === "<<<" || op === "<&") {
    return false;
  }

  if (op === ">&") {
    if (!target) {
      return true;
    }
    if (!target.isDynamic && (DIGITS_RE.test(target.value) || target.value === "-")) {
      return false; // fd duplication or close (`2>&1`, `>&2`, `>&-`, `2>&-`)
    }
    if (!hasFdPrefix && !target.isDynamic && SAFE_OUTPUT_TARGETS.has(target.value)) {
      return false; // bash `>&/dev/null`
    }
    return true;
  }

  // Output redirections: `>`, `>>`, `>|`, `&>`, `&>>`, `<>`.
  if (!target || target.isDynamic) {
    return true;
  }
  return !SAFE_OUTPUT_TARGETS.has(target.value);
}

function isRedirectionOperatorStart(segment: string, i: number): boolean {
  const ch = segment[i]!;
  if (ch === ">" || ch === "<") {
    return segment[i + 1] !== "(";
  }
  if (ch === "&" && segment[i + 1] === ">") {
    return true;
  }
  return false;
}

interface WordReadResult {
  ok: boolean;
  word?: ParsedWord;
  nextIndex: number;
  hasSuspiciousEscape: boolean;
}

function readWord(segment: string, start: number): WordReadResult {
  let i = start;
  let value = "";
  let wasQuoted = false;
  let isDynamic = false;
  let hasSuspiciousEscape = false;
  let sawUnquotedOpenBracket = false;
  const braceStack: boolean[] = [];

  while (i < segment.length) {
    const ch = segment[i]!;

    if (isSpace(ch)) {
      break;
    }

    // Stop at unquoted redirection operators (but NOT process substitution `<(` / `>(`).
    if (isRedirectionOperatorStart(segment, i)) {
      break;
    }

    // Backslash escape outside quotes.
    if (ch === "\\") {
      if (i + 1 >= segment.length) {
        return { ok: false, nextIndex: i, hasSuspiciousEscape: true };
      }
      if (segment[i + 1] === "\n") {
        i += 2;
        continue;
      }
      if (segment[i + 1] === "\r" && segment[i + 2] === "\n") {
        i += 3;
        continue;
      }
      wasQuoted = true;
      value += segment[i + 1]!;
      i += 2;
      continue;
    }

    // Single quote `'...'`.
    if (ch === "'") {
      const close = segment.indexOf("'", i + 1);
      if (close === -1) {
        return { ok: false, nextIndex: i, hasSuspiciousEscape: true };
      }
      wasQuoted = true;
      value += segment.slice(i + 1, close);
      i = close + 1;
      continue;
    }

    // Double quote `"..."`.
    if (ch === '"') {
      const dq = decodeDoubleQuoted(segment, i);
      if (!dq.ok) {
        return { ok: false, nextIndex: i, hasSuspiciousEscape: true };
      }
      wasQuoted = true;
      value += dq.value;
      if (dq.isDynamic) {
        isDynamic = true;
      }
      i = dq.nextIndex;
      continue;
    }

    // `$'...'`, `$"..."`, `$(...)`, `${...}`, `$VAR`.
    if (ch === "$") {
      const next = segment[i + 1];
      if (next === "'") {
        const end = skipAnsiCQuoted(segment, i);
        if (end === -1) {
          return { ok: false, nextIndex: i, hasSuspiciousEscape: true };
        }
        wasQuoted = true;
        const decoded = decodeAnsiCContent(segment.slice(i + 2, end - 1));
        value += decoded.value;
        if (decoded.hadNullByte) {
          hasSuspiciousEscape = true;
        }
        i = end;
        continue;
      }
      if (next === '"') {
        const dq = decodeDoubleQuoted(segment, i + 1);
        if (!dq.ok) {
          return { ok: false, nextIndex: i, hasSuspiciousEscape: true };
        }
        wasQuoted = true;
        value += dq.value;
        if (dq.isDynamic) {
          isDynamic = true;
        }
        i = dq.nextIndex;
        continue;
      }
      if (next === "(") {
        const end = findDollarParenEnd(segment, i);
        if (end === -1) {
          return { ok: false, nextIndex: i, hasSuspiciousEscape: true };
        }
        isDynamic = true;
        value += segment.slice(i, end);
        i = end;
        continue;
      }
      if (next === "{") {
        const end = findParameterExpansionEnd(segment, i);
        if (end === -1) {
          return { ok: false, nextIndex: i, hasSuspiciousEscape: true };
        }
        isDynamic = true;
        value += segment.slice(i, end);
        i = end;
        continue;
      }
      if (next !== undefined && isDollarExpansionChar(next)) {
        isDynamic = true;
      }
      value += ch;
      i += 1;
      continue;
    }

    // Backtick substitution.
    if (ch === "`") {
      const end = findBacktickEnd(segment, i);
      if (end === -1) {
        return { ok: false, nextIndex: i, hasSuspiciousEscape: true };
      }
      isDynamic = true;
      value += segment.slice(i, end);
      i = end;
      continue;
    }

    // Process substitution `<(...)` / `>(...)`.
    if ((ch === "<" || ch === ">") && segment[i + 1] === "(") {
      const end = findMatchingParen(segment, i + 1);
      if (end === -1) {
        return { ok: false, nextIndex: i, hasSuspiciousEscape: true };
      }
      isDynamic = true;
      value += segment.slice(i, end);
      i = end;
      continue;
    }

    // Unquoted glob metacharacters (`*`, `?`, `[...]`), brace expansions
    // (`{a,b}`, `{a..z}`), and zsh `=cmd` expansion mark the word dynamic.
    if (ch === "*" || ch === "?") {
      isDynamic = true;
    } else if (
      i === start &&
      ch === "=" &&
      i + 1 < segment.length &&
      !isSpace(segment[i + 1]!) &&
      !isRedirectionOperatorStart(segment, i + 1)
    ) {
      isDynamic = true;
    } else if (ch === "[") {
      sawUnquotedOpenBracket = true;
    } else if (ch === "]" && sawUnquotedOpenBracket) {
      isDynamic = true;
    } else if (ch === "{") {
      braceStack.push(false);
    } else if (braceStack.length > 0) {
      if (ch === "," || (ch === "." && segment[i + 1] === ".")) {
        braceStack[braceStack.length - 1] = true;
      } else if (ch === "}") {
        const hasExpansion = braceStack.pop()!;
        if (hasExpansion) {
          isDynamic = true;
        }
      }
    }

    value += ch;
    i += 1;
  }

  if (i === start) {
    return { ok: true, nextIndex: i, hasSuspiciousEscape };
  }

  return {
    ok: true,
    word: {
      raw: segment.slice(start, i),
      value,
      wasQuoted,
      isDynamic,
    },
    nextIndex: i,
    hasSuspiciousEscape,
  };
}

function decodeDoubleQuoted(
  segment: string,
  openQuote: number,
): { ok: boolean; value: string; isDynamic: boolean; nextIndex: number } {
  let i = openQuote + 1;
  let value = "";
  let isDynamic = false;

  while (i < segment.length) {
    const ch = segment[i]!;
    if (ch === "\\") {
      if (i + 1 >= segment.length) {
        return { ok: false, value: "", isDynamic: true, nextIndex: i };
      }
      const next = segment[i + 1]!;
      if (next === "\n") {
        i += 2;
        continue;
      }
      if (next === "\r" && segment[i + 2] === "\n") {
        i += 3;
        continue;
      }
      if (next === '"' || next === "\\" || next === "$" || next === "`") {
        value += next;
      } else {
        value += `\\${next}`;
      }
      i += 2;
      continue;
    }
    if (ch === '"') {
      return { ok: true, value, isDynamic, nextIndex: i + 1 };
    }
    if (ch === "`") {
      const end = findBacktickEnd(segment, i);
      if (end === -1) {
        return { ok: false, value: "", isDynamic: true, nextIndex: i };
      }
      isDynamic = true;
      value += segment.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "$") {
      const next = segment[i + 1];
      if (next === "(") {
        const end = findDollarParenEnd(segment, i);
        if (end === -1) {
          return { ok: false, value: "", isDynamic: true, nextIndex: i };
        }
        isDynamic = true;
        value += segment.slice(i, end);
        i = end;
        continue;
      }
      if (next === "{") {
        const end = findParameterExpansionEnd(segment, i);
        if (end === -1) {
          return { ok: false, value: "", isDynamic: true, nextIndex: i };
        }
        isDynamic = true;
        value += segment.slice(i, end);
        i = end;
        continue;
      }
      if (next !== undefined && isDollarExpansionChar(next)) {
        isDynamic = true;
      }
      value += ch;
      i += 1;
      continue;
    }
    value += ch;
    i += 1;
  }

  return { ok: false, value: "", isDynamic: true, nextIndex: i };
}

/**
 * Decodes ANSI-C `$'...'` escape sequences (including `\xHH`, `\NNN`, `\uHHHH`,
 * `\UHHHHHHHH`, and `\cX`) so obfuscated strings like `$'\x72\x6d'` canonicalize
 * to `rm`. Truncates at NUL bytes to match shell C-string argv semantics and
 * flags `hadNullByte` so the caller fails closed.
 */
function decodeAnsiCContent(content: string): { value: string; hadNullByte: boolean } {
  let out = "";
  let i = 0;

  const appendChar = (ch: string): boolean => {
    if (ch === "\0") {
      return false;
    }
    out += ch;
    return true;
  };

  while (i < content.length) {
    const ch = content[i]!;
    if (ch !== "\\" || i + 1 >= content.length) {
      if (!appendChar(ch)) {
        return { value: out, hadNullByte: true };
      }
      i += 1;
      continue;
    }

    const esc = content[i + 1]!;
    i += 2;
    let decoded: string | undefined;

    switch (esc) {
      case "a":
        decoded = "\x07";
        break;
      case "b":
        decoded = "\b";
        break;
      case "e":
      case "E":
        decoded = "\x1b";
        break;
      case "f":
        decoded = "\f";
        break;
      case "n":
        decoded = "\n";
        break;
      case "r":
        decoded = "\r";
        break;
      case "t":
        decoded = "\t";
        break;
      case "v":
        decoded = "\v";
        break;
      case "\\":
        decoded = "\\";
        break;
      case "'":
        decoded = "'";
        break;
      case '"':
        decoded = '"';
        break;
      case "?":
        decoded = "?";
        break;
      case "x": {
        const hex = readHexDigits(content, i, 2);
        if (hex.length > 0) {
          i += hex.length;
          decoded = String.fromCharCode(Number.parseInt(hex, 16));
        } else {
          decoded = "\\x";
        }
        break;
      }
      case "u": {
        const hex = readHexDigits(content, i, 4);
        if (hex.length > 0) {
          i += hex.length;
          decoded = String.fromCodePoint(Number.parseInt(hex, 16));
        } else {
          decoded = "\\u";
        }
        break;
      }
      case "U": {
        const hex = readHexDigits(content, i, 8);
        if (hex.length > 0) {
          i += hex.length;
          const cp = Number.parseInt(hex, 16);
          decoded = cp <= 0x10ffff ? String.fromCodePoint(cp) : `\\U${hex}`;
        } else {
          decoded = "\\U";
        }
        break;
      }
      case "c": {
        if (i < content.length) {
          const ctrl = content[i]!;
          i += 1;
          decoded = String.fromCharCode(ctrl.toUpperCase().charCodeAt(0) ^ 0x40);
        } else {
          decoded = "\\c";
        }
        break;
      }
      default: {
        if (esc >= "0" && esc <= "7") {
          let oct = esc;
          while (oct.length < 3 && i < content.length && content[i]! >= "0" && content[i]! <= "7") {
            oct += content[i]!;
            i += 1;
          }
          decoded = String.fromCharCode(Number.parseInt(oct, 8) & 0xff);
        } else {
          decoded = `\\${esc}`;
        }
        break;
      }
    }

    if (!appendChar(decoded)) {
      return { value: out, hadNullByte: true };
    }
  }

  return { value: out, hadNullByte: false };
}

function readHexDigits(str: string, start: number, maxLen: number): string {
  let end = start;
  while (end < str.length && end - start < maxLen && isHexDigit(str[end]!)) {
    end += 1;
  }
  return str.slice(start, end);
}

/**
 * Returns true iff `body` is a syntactically well-formed bash/zsh arithmetic
 * expression with no substitutions, array subscripts, quotes, backslashes,
 * shell separators, or CLI-like `<cmd> -flag` / `<cmd> /path` tokens.
 */
export function isSafeArithmeticBody(body: string): boolean {
  let i = 0;
  let parenDepth = 0;
  let expectOperand = true;
  let sawAnyToken = false;

  while (i < body.length) {
    let sawSpace = false;
    while (i < body.length && isSpace(body[i]!)) {
      sawSpace = true;
      i += 1;
    }
    if (i >= body.length) {
      break;
    }

    sawAnyToken = true;
    const ch = body[i]!;

    if (expectOperand) {
      if (ch === "(") {
        parenDepth += 1;
        i += 1;
        continue;
      }
      const two = body.slice(i, i + 2);
      if (two === "++" || two === "--") {
        i += 2;
        continue;
      }
      if (ch === "+" || ch === "-" || ch === "~" || ch === "!") {
        i += 1;
        continue;
      }
      if (ch === "$") {
        const next = body[i + 1];
        if (next === undefined || !(isIdentStart(next) || isDigit(next))) {
          return false;
        }
        i += 1;
        if (isIdentStart(next)) {
          while (i < body.length && isIdentContinue(body[i]!)) {
            i += 1;
          }
        } else {
          while (i < body.length && isDigit(body[i]!)) {
            i += 1;
          }
        }
        expectOperand = false;
        continue;
      }
      if (isIdentStart(ch)) {
        i += 1;
        while (i < body.length && isIdentContinue(body[i]!)) {
          i += 1;
        }
        expectOperand = false;
        continue;
      }
      if (isDigit(ch)) {
        i += 1;
        while (i < body.length && isArithNumContinue(body[i]!)) {
          i += 1;
        }
        expectOperand = false;
        continue;
      }
      return false;
    }

    if (ch === ")") {
      if (parenDepth === 0) {
        return false;
      }
      parenDepth -= 1;
      i += 1;
      continue;
    }
    const three = body.slice(i, i + 3);
    if (three === "<<=" || three === ">>=") {
      i += 3;
      expectOperand = true;
      continue;
    }
    const two = body.slice(i, i + 2);
    if (two === "++" || two === "--") {
      if (sawSpace && i + 2 < body.length && isIdentStart(body[i + 2]!)) {
        return false;
      }
      i += 2;
      continue;
    }
    if (
      two === "**" ||
      two === "<<" ||
      two === ">>" ||
      two === "<=" ||
      two === ">=" ||
      two === "==" ||
      two === "!=" ||
      two === "&&" ||
      two === "||" ||
      two === "+=" ||
      two === "-=" ||
      two === "*=" ||
      two === "/=" ||
      two === "%=" ||
      two === "&=" ||
      two === "^=" ||
      two === "|="
    ) {
      i += 2;
      expectOperand = true;
      continue;
    }
    if (
      ch === "+" ||
      ch === "-" ||
      ch === "*" ||
      ch === "/" ||
      ch === "%" ||
      ch === "<" ||
      ch === ">" ||
      ch === "&" ||
      ch === "^" ||
      ch === "|" ||
      ch === "?" ||
      ch === ":" ||
      ch === "," ||
      ch === "="
    ) {
      if (
        sawSpace &&
        (ch === "-" || ch === "/") &&
        i + 1 < body.length &&
        isIdentStart(body[i + 1]!)
      ) {
        return false;
      }
      i += 1;
      expectOperand = true;
      continue;
    }
    return false;
  }

  return sawAnyToken && !expectOperand && parenDepth === 0;
}

export function isIdentStart(ch: string): boolean {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_";
}

export function isIdentContinue(ch: string): boolean {
  return isIdentStart(ch) || isDigit(ch);
}

function isArithNumContinue(ch: string): boolean {
  return isIdentContinue(ch) || ch === "#" || ch === ".";
}

function isSpace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function isHexDigit(ch: string): boolean {
  return (ch >= "0" && ch <= "9") || (ch >= "a" && ch <= "f") || (ch >= "A" && ch <= "F");
}

function isDollarExpansionChar(ch: string): boolean {
  return (
    (ch >= "a" && ch <= "z") ||
    (ch >= "A" && ch <= "Z") ||
    (ch >= "0" && ch <= "9") ||
    ch === "_" ||
    ch === "{" ||
    ch === "@" ||
    ch === "*" ||
    ch === "#" ||
    ch === "?" ||
    ch === "$" ||
    ch === "!" ||
    ch === "-"
  );
}
