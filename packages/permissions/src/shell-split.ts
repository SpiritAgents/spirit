/**
 * Hand-written POSIX-ish shell lexer that splits a command line into the
 * simple commands that would actually execute, so each one can be checked
 * against the permission rules on its own.
 *
 * Covered:
 * - Single quotes, double quotes, ANSI-C `$'...'` quotes, localized `$"..."`
 *   quotes, and backslash escapes (including `\<newline>` line continuations);
 *   operators like `&&` or `|` inside quotes are NOT separators.
 * - Top-level separators: `&&`, `||`, `;`, `|`, `|&`, a single `&`, newline,
 *   and `(` / `)` (subshell / command groups).
 * - Redirection operators (`>`, `>>`, `>|`, `&>`, `&>>`, `<>`, `>&`, `<&`,
 *   `<`, `<<<`) are lexed as part of the current segment so `&` and `|` inside
 *   redirections (such as `2>&1`, `>&2`, `>&-`, `&>`, `>|`, `<&0`) are NOT
 *   treated as command separators.
 * - Heredocs (`<<EOF`, `<<'EOF'`, `<<"EOF"`, `<<\EOF`, `<<-EOF`) and
 *   herestrings (`<<<`): quoted heredoc bodies are literal data; unquoted
 *   heredoc bodies are not split as commands, but `$(...)` and backtick
 *   substitutions inside them are extracted and recursively evaluated.
 *   Unclosed heredocs fail parse.
 * - Command substitution (`$(...)` and backticks) and process substitution
 *   (`<(...)` and `>(...)`): inner content is extracted as ADDITIONAL segments
 *   recursively.
 * - `#` starts a comment when it begins a word (start of input, or after
 *   whitespace / a separator), matching POSIX shells.
 * - `$(( ... ))` arithmetic expansion yields no segment of its own, so plain
 *   arithmetic does not cause spurious permission prompts. Shells still run
 *   command substitutions inside it, so those are extracted. `$((` only
 *   starts arithmetic when its inner group closes with `))`; otherwise it is
 *   a `$(` substitution whose body starts with a subshell, e.g. `$((cmd) )`.
 *
 * Any parse failure is reported as `{ ok: false }` so callers fail safe to
 * asking.
 */

export type ShellSplitResult = { ok: true; segments: string[] } | { ok: false };

interface PendingHeredoc {
  delimiter: string;
  quoted: boolean;
  stripTabs: boolean;
}

export const MAX_SHELL_PARSE_DEPTH = 16;

export function splitShellCommandLine(command: string): ShellSplitResult {
  return splitShellCommandLineDepth(command, 0);
}

function splitShellCommandLineDepth(command: string, depth: number): ShellSplitResult {
  if (depth > MAX_SHELL_PARSE_DEPTH) {
    return { ok: false };
  }
  const segments: string[] = [];
  const substitutions: string[] = [];
  if (!scanTopLevel(command, segments, substitutions, depth)) {
    return { ok: false };
  }
  // Each substitution's own simple commands are additional segments; nested
  // substitutions are unrolled by the recursion.
  for (const substitution of substitutions) {
    const inner = splitShellCommandLineDepth(substitution, depth + 1);
    if (!inner.ok) {
      return { ok: false };
    }
    segments.push(...inner.segments);
  }
  return { ok: true, segments };
}

function isLineContinuation(input: string, index: number): boolean {
  return (
    input[index] === "\\" &&
    (input[index + 1] === "\n" || (input[index + 1] === "\r" && input[index + 2] === "\n"))
  );
}

/**
 * Scans `input` at top level, pushing trimmed simple commands into `segments`
 * and raw `$(...)`, backtick, `<(...)`, `>(...)`, and unquoted heredoc
 * substitution contents into `substitutions`. Returns false on unclosed
 * quotes, heredocs, substitutions or subshell parens.
 */
function scanTopLevel(
  input: string,
  segments: string[],
  substitutions: string[],
  depth: number,
): boolean {
  let current = "";
  let parenDepth = 0;
  const pendingHeredocs: PendingHeredoc[] = [];
  const memo = new Map<string, number>();

  const pushCurrent = (): void => {
    const trimmed = current.trim();
    if (trimmed !== "") {
      segments.push(trimmed);
    }
    current = "";
  };

  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;

    if (ch === "\\") {
      if (i + 1 >= input.length) {
        return false; // dangling escape
      }
      if (input[i + 1] === "\r" && input[i + 2] === "\n") {
        current += input.slice(i, i + 3);
        i += 3;
        continue;
      }
      current += input.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === "'") {
      const end = input.indexOf("'", i + 1);
      if (end === -1) {
        return false; // unclosed single quote
      }
      current += input.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if (ch === '"') {
      const end = skipDoubleQuoted(input, i, substitutions, depth + 1, memo);
      if (end === -1) {
        return false; // unclosed double quote
      }
      current += input.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "$") {
      if (isLineContinuation(input, i + 1)) {
        return false; // line continuation could join `$\<nl>'`, `$\<nl>(`, `$\<nl>{`
      }
      const next = input[i + 1];
      if (next === "'") {
        const end = skipAnsiCQuoted(input, i);
        if (end === -1) {
          return false; // unclosed $'...'
        }
        current += input.slice(i, end);
        i = end;
        continue;
      }
      if (next === '"') {
        const end = skipDoubleQuoted(input, i + 1, substitutions, depth + 1, memo);
        if (end === -1) {
          return false; // unclosed $"..."
        }
        current += input.slice(i, end);
        i = end;
        continue;
      }
      if (next === "(") {
        const end = skipDollarParen(input, i, substitutions, depth + 1, memo);
        if (end === -1) {
          return false; // unclosed $(...)
        }
        current += input.slice(i, end);
        i = end;
        continue;
      }
      if (next === "{") {
        const end = skipParameterExpansion(input, i, substitutions, false, depth + 1, memo);
        if (end === -1) {
          return false; // unclosed or unsafe ${...}
        }
        current += input.slice(i, end);
        i = end;
        continue;
      }
    }
    if (ch === "`") {
      const end = skipBacktick(input, i, substitutions, false);
      if (end === -1) {
        return false; // unclosed backtick
      }
      current += input.slice(i, end);
      i = end;
      continue;
    }
    // `#` begins a comment when it starts a word (after whitespace, a
    // separator, or at the very start of the input).
    if (ch === "#" && (current === "" || /\s/u.test(current[current.length - 1]!))) {
      pushCurrent();
      const newline = input.indexOf("\n", i);
      if (newline === -1) {
        break;
      }
      // Leave `i` at `\n` so any pending heredocs queued earlier on this line
      // are consumed right after the newline.
      i = newline;
      continue;
    }

    // Handle newline (and consume any queued heredoc bodies).
    if (ch === "\n") {
      pushCurrent();
      i += 1;
      if (pendingHeredocs.length > 0) {
        const afterHeredocs = consumePendingHeredocs(
          input,
          i,
          pendingHeredocs,
          substitutions,
          depth + 1,
        );
        if (afterHeredocs === -1) {
          return false;
        }
        pendingHeredocs.length = 0;
        i = afterHeredocs;
      }
      continue;
    }

    if ((ch === "<" || ch === ">") && isLineContinuation(input, i + 1)) {
      return false; // line continuation could split `<<`, `<(`, `>(`, `>>`
    }

    // Process substitutions `<(...)` and `>(...)`.
    if ((ch === "<" || ch === ">") && input[i + 1] === "(") {
      const end = findMatchingParenInternal(input, i + 1, false, true, depth + 1, memo);
      if (end === -1) {
        return false;
      }
      substitutions.push(input.slice(i + 2, end - 1));
      current += input.slice(i, end);
      i = end;
      continue;
    }

    // Redirection operators — lexed before single `&`/`|` separators so
    // `2>&1`, `>&2`, `>&-`, `&>`, `&>>`, `>|`, `<&0`, `<>`, `<<<`, `<<`
    // never split segments.
    const three = input.slice(i, i + 3);
    if (three === "<<<" || three === "&>>") {
      current += three;
      i += 3;
      continue;
    }
    if (three === "<<-" || input.slice(i, i + 2) === "<<") {
      const stripTabs = three === "<<-";
      const opLen = stripTabs ? 3 : 2;
      if (!stripTabs && isLineContinuation(input, i + 2)) {
        return false; // line continuation could join `<<\<nl><` into `<<<` or `<<\<nl>-` into `<<-`
      }
      const parsed = parseHeredocDelimiter(input, i + opLen);
      if (!parsed) {
        return false;
      }
      current += input.slice(i, parsed.end);
      pendingHeredocs.push({
        delimiter: parsed.delimiter,
        quoted: parsed.quoted,
        stripTabs,
      });
      i = parsed.end;
      continue;
    }

    const two = input.slice(i, i + 2);
    if (
      two === ">>" ||
      two === ">|" ||
      two === ">&" ||
      two === "<&" ||
      two === "<>" ||
      two === "&>"
    ) {
      current += two;
      i += 2;
      continue;
    }

    if (two === "&&" || two === "||" || two === "|&") {
      pushCurrent();
      i += 2;
      continue;
    }
    if (ch === ";" || ch === "|" || ch === "&") {
      pushCurrent();
      i += 1;
      continue;
    }
    if (ch === "(") {
      if (isLineContinuation(input, i + 1)) {
        return false; // line continuation could join `(\<nl>(` into `((`
      }
      // Arithmetic command `(( ... ))`: extract substitutions the same way as
      // `$(( ... ))` when the inner group closes with `))`.
      const arith = probeArithmeticCommand(input, i, depth + 1, memo);
      if (arith.kind === "desync") {
        return false;
      }
      if (arith.kind === "match") {
        if (!collectSubstitutions(input.slice(i + 2, arith.end - 2), substitutions, depth + 1)) {
          return false;
        }
        current += input.slice(i, arith.end);
        i = arith.end;
        continue;
      }
      pushCurrent();
      parenDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ")") {
      pushCurrent();
      parenDepth -= 1;
      if (parenDepth < 0) {
        return false; // unbalanced )
      }
      i += 1;
      continue;
    }

    current += ch;
    i += 1;
  }

  if (parenDepth !== 0 || pendingHeredocs.length > 0) {
    return false; // unclosed ( subshell or unclosed heredoc
  }
  pushCurrent();
  return true;
}

/**
 * Skips an ANSI-C single-quoted region `$'...'` starting at `start` (the `$`).
 * Honors backslash escapes (`\'`, `\\`, etc.). Returns the index just past
 * the closing `'`, or -1 if unclosed.
 */
export function skipAnsiCQuoted(input: string, start: number): number {
  let i = start + 2; // skip `$'`
  while (i < input.length) {
    const ch = input[i]!;
    if (ch === "\\") {
      if (i + 1 >= input.length) {
        return -1;
      }
      i += 2;
      continue;
    }
    if (ch === "'") {
      return i + 1;
    }
    i += 1;
  }
  return -1;
}

/**
 * Parses a heredoc delimiter word starting at `start` (just after `<<` or `<<-`).
 * Returns the delimiter string, whether any part of it was quoted/escaped, and
 * the index just past the delimiter word, or undefined on invalid syntax.
 */
function parseHeredocDelimiter(
  input: string,
  start: number,
): { delimiter: string; quoted: boolean; end: number } | undefined {
  let i = start;
  while (i < input.length && (input[i] === " " || input[i] === "\t")) {
    i += 1;
  }
  if (i >= input.length) {
    return undefined;
  }

  let delimiter = "";
  let quoted = false;
  let hasToken = false;

  while (i < input.length) {
    const ch = input[i]!;
    if (ch === "\r") {
      return undefined; // fail safe on CR in heredoc delimiter line (literal on Unix shells)
    }
    if (
      ch === " " ||
      ch === "\t" ||
      ch === "\n" ||
      ch === ";" ||
      ch === "&" ||
      ch === "|" ||
      ch === "(" ||
      ch === ")" ||
      ch === "<" ||
      ch === ">"
    ) {
      break;
    }
    if (ch === "#" && !hasToken) {
      break;
    }
    if (ch === "'") {
      quoted = true;
      hasToken = true;
      const close = input.indexOf("'", i + 1);
      if (close === -1) {
        return undefined;
      }
      delimiter += input.slice(i + 1, close);
      i = close + 1;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      hasToken = true;
      i += 1;
      let closed = false;
      while (i < input.length) {
        const inner = input[i]!;
        if (inner === "\\") {
          if (i + 1 >= input.length) {
            return undefined;
          }
          const escaped = input[i + 1]!;
          if (escaped === "\n") {
            i += 2;
            continue;
          }
          if (escaped === "\r") {
            return undefined;
          }
          if (escaped === '"' || escaped === "\\" || escaped === "$" || escaped === "`") {
            delimiter += escaped;
          } else {
            delimiter += `\\${escaped}`;
          }
          i += 2;
          continue;
        }
        if (inner === '"') {
          i += 1;
          closed = true;
          break;
        }
        delimiter += inner;
        i += 1;
      }
      if (!closed) {
        return undefined;
      }
      continue;
    }
    if (ch === "\\") {
      if (i + 1 >= input.length) {
        return undefined;
      }
      if (input[i + 1] === "\n") {
        // Line continuation `\<nl>` is stripped before delimiter tokenization
        // and does not quote the heredoc delimiter.
        i += 2;
        continue;
      }
      if (input[i + 1] === "\r") {
        return undefined;
      }
      quoted = true;
      hasToken = true;
      delimiter += input[i + 1]!;
      i += 2;
      continue;
    }
    // Fail safe on bash/zsh/POSIX divergent constructs inside a heredoc delimiter.
    if (
      ch === "`" ||
      (ch === "$" && (input[i + 1] === "'" || input[i + 1] === '"' || input[i + 1] === "("))
    ) {
      return undefined;
    }
    hasToken = true;
    delimiter += ch;
    i += 1;
  }

  if (!hasToken || delimiter.includes("\r")) {
    return undefined;
  }
  return { delimiter, quoted, end: i };
}

/**
 * Consumes all pending heredoc bodies starting at `start` (just after `\n`).
 * For unquoted heredocs, extracts command substitutions (`$(...)` and backticks)
 * into `substitutions` when `substitutions` is provided. Returns the index
 * after the last closing delimiter line, or -1 if any heredoc is unclosed or
 * an unquoted body fails substitution scanning.
 */
function consumePendingHeredocs(
  input: string,
  start: number,
  pending: readonly PendingHeredoc[],
  substitutions: string[] | undefined,
  depth: number,
): number {
  let i = start;
  for (const spec of pending) {
    let body = "";
    let closed = false;
    while (i <= input.length) {
      if (i === input.length) {
        break;
      }
      const lineEnd = input.indexOf("\n", i);
      const rawLine = lineEnd === -1 ? input.slice(i) : input.slice(i, lineEnd);
      // Compare without stripping `\r`: Unix shells treat `\r` as literal so
      // `EOF\r` does NOT close `<<'EOF'`. Fail safe if a `\r`-suffixed line
      // would match the delimiter once stripped.
      const candidate = spec.stripTabs ? rawLine.replace(/^\t+/u, "") : rawLine;
      if (candidate === spec.delimiter) {
        i = lineEnd === -1 ? input.length : lineEnd + 1;
        closed = true;
        break;
      }
      if (rawLine.endsWith("\r")) {
        const stripped = rawLine.slice(0, -1);
        const strippedCandidate = spec.stripTabs ? stripped.replace(/^\t+/u, "") : stripped;
        if (strippedCandidate === spec.delimiter) {
          return -1;
        }
      }
      if (!spec.quoted && substitutions !== undefined) {
        body += `${rawLine}\n`;
      }
      if (lineEnd === -1) {
        break;
      }
      i = lineEnd + 1;
    }
    if (!closed) {
      return -1;
    }
    if (!spec.quoted && substitutions !== undefined) {
      if (!scanUnquotedHeredocBody(body, substitutions, depth)) {
        return -1;
      }
    }
  }
  return i;
}

/**
 * Scans an unquoted heredoc body for `$(...)`, `${...}`, and backtick
 * substitutions. Quotes inside an unquoted heredoc body are literal characters,
 * so substitutions inside `'...'` or `"..."` still execute and are extracted.
 * Escaped substitutions (`\$(...)`, `` \` ``) and line continuations (`\<nl>`)
 * fail safe (return false).
 */
function scanUnquotedHeredocBody(body: string, substitutions: string[], depth: number): boolean {
  if (depth > MAX_SHELL_PARSE_DEPTH) {
    return false;
  }
  const memo = new Map<string, number>();
  let i = 0;
  while (i < body.length) {
    const ch = body[i]!;
    if (ch === "\\") {
      if (i + 1 >= body.length) {
        return false;
      }
      const next = body[i + 1]!;
      if (next === "\n" || (next === "\r" && body[i + 2] === "\n")) {
        return false; // line continuation could join `$\<nl>(` into `$(`
      }
      if (next === "`") {
        return false; // fail safe on escaped backtick
      }
      if (next === "$" && (body[i + 2] === "(" || body[i + 2] === "{")) {
        return false; // fail safe on `\$(...)` or `\${...}`
      }
      if (next === "\\") {
        // `\\` produces a literal `\`, so `\\$(cmd)` still executes `$(cmd)`.
        i += 2;
        continue;
      }
      i += 2;
      continue;
    }
    if (ch === "`") {
      const end = skipBacktick(body, i, substitutions, false);
      if (end === -1) {
        return false;
      }
      i = end;
      continue;
    }
    if (ch === "$") {
      if (body[i + 1] === "(") {
        const end = skipDollarParen(body, i, substitutions, depth + 1, memo);
        if (end === -1) {
          return false;
        }
        i = end;
        continue;
      }
      if (body[i + 1] === "{") {
        const end = skipParameterExpansion(body, i, substitutions, false, depth + 1, memo);
        if (end === -1) {
          return false;
        }
        i = end;
        continue;
      }
    }
    i += 1;
  }
  return true;
}

/**
 * Skips a parameter expansion `${...}` starting at `start` (the `$`).
 * Extracts embedded `$(...)` and backtick substitutions when `substitutions`
 * is provided, handles nested `${...}`, and fails closed (-1) on array
 * subscripts (`[`), backslashes, or nested quotes (`'`, `"`) inside `${...}`
 * where bash/zsh quote-nesting and subscript evaluation rules diverge.
 */
function skipParameterExpansion(
  input: string,
  start: number,
  substitutions: string[] | undefined,
  inDoubleQuotes: boolean,
  depth: number,
  memo: Map<string, number>,
): number {
  if (depth > MAX_SHELL_PARSE_DEPTH) {
    return -1;
  }
  let i = start + 2; // skip `${`
  while (i < input.length) {
    const ch = input[i]!;
    if (ch === "}") {
      return i + 1;
    }
    if (ch === "[" || ch === "\\" || ch === "'" || ch === '"') {
      return -1;
    }
    if (ch === "`") {
      const end = skipBacktick(input, i, substitutions, inDoubleQuotes);
      if (end === -1) {
        return -1;
      }
      i = end;
      continue;
    }
    if (ch === "$") {
      if (input[i + 1] === "(") {
        const end =
          substitutions !== undefined
            ? skipDollarParen(input, i, substitutions, depth + 1, memo)
            : skipDollarParenSpan(input, i, depth + 1, memo);
        if (end === -1) {
          return -1;
        }
        i = end;
        continue;
      }
      if (input[i + 1] === "{") {
        const end = skipParameterExpansion(
          input,
          i,
          substitutions,
          inDoubleQuotes,
          depth + 1,
          memo,
        );
        if (end === -1) {
          return -1;
        }
        i = end;
        continue;
      }
    }
    i += 1;
  }
  return -1;
}

/**
 * Skips a double-quoted region starting at `start` (the opening quote).
 * Returns the index just past the closing quote, or -1 if unclosed.
 * Command substitutions inside the quotes are extracted when `substitutions`
 * is provided.
 */
function skipDoubleQuoted(
  input: string,
  start: number,
  substitutions: string[] | undefined,
  depth: number,
  memo: Map<string, number>,
): number {
  if (depth > MAX_SHELL_PARSE_DEPTH) {
    return -1;
  }
  let i = start + 1;
  while (i < input.length) {
    const ch = input[i]!;
    if (ch === "\\") {
      if (i + 1 >= input.length) {
        return -1;
      }
      i += 2;
      continue;
    }
    if (ch === '"') {
      return i + 1;
    }
    if (ch === "`") {
      const end = skipBacktick(input, i, substitutions, true);
      if (end === -1) {
        return -1;
      }
      i = end;
      continue;
    }
    if (ch === "$") {
      if (isLineContinuation(input, i + 1)) {
        return -1; // line continuation could join `$\<nl>(` or `$\<nl>{`
      }
      if (input[i + 1] === "(") {
        const end =
          substitutions !== undefined
            ? skipDollarParen(input, i, substitutions, depth + 1, memo)
            : skipDollarParenSpan(input, i, depth + 1, memo);
        if (end === -1) {
          return -1;
        }
        i = end;
        continue;
      }
      if (input[i + 1] === "{") {
        const end = skipParameterExpansion(input, i, substitutions, true, depth + 1, memo);
        if (end === -1) {
          return -1;
        }
        i = end;
        continue;
      }
    }
    i += 1;
  }
  return -1;
}

/**
 * Skips a backtick substitution starting at `start`. Unescapes POSIX backtick
 * escapes (`\$`, `` \` ``, `\\`, and `\"` when inside double quotes) so nested
 * backtick substitutions like `` `echo \`cmd\`` `` are extracted on recursion.
 * Returns the index just past the closing backtick, or -1 if unclosed.
 */
function skipBacktick(
  input: string,
  start: number,
  substitutions: string[] | undefined,
  inDoubleQuotes: boolean,
): number {
  let i = start + 1;
  let unescaped = "";
  while (i < input.length) {
    const ch = input[i]!;
    if (ch === "\\") {
      if (i + 1 >= input.length) {
        return -1;
      }
      const next = input[i + 1]!;
      if (substitutions !== undefined) {
        if (next === "$" || next === "`" || next === "\\" || (inDoubleQuotes && next === '"')) {
          unescaped += next;
        } else {
          unescaped += `\\${next}`;
        }
      }
      i += 2;
      continue;
    }
    if (ch === "`") {
      if (substitutions !== undefined) {
        substitutions.push(unescaped);
      }
      return i + 1;
    }
    if (substitutions !== undefined) {
      unescaped += ch;
    }
    i += 1;
  }
  return -1;
}

/**
 * Finds the end of a `${...}` parameter expansion span starting at `start` (the `$`)
 * without extracting substitutions. Shares the exact scanning rules and depth limit
 * with `splitShellCommandLine`.
 */
export function findParameterExpansionEnd(input: string, start: number): number {
  return skipParameterExpansion(input, start, undefined, false, 0, new Map());
}

/**
 * Finds the end of a backtick `` `...` `` substitution span starting at `start`
 * without extracting substitutions. Shares the exact scanning rules with
 * `splitShellCommandLine`.
 */
export function findBacktickEnd(input: string, start: number): number {
  return skipBacktick(input, start, undefined, false);
}

/**
 * Finds the end of a `$(...)` or `$(( ... ))` span starting at `start` (the `$`)
 * without extracting substitutions. Used when skipping over double-quoted
 * regions inside `findMatchingParen` and when tokenizing simple commands.
 */
export function findDollarParenEnd(input: string, start: number): number {
  return skipDollarParenSpan(input, start, 0, new Map());
}

function skipDollarParenSpan(
  input: string,
  start: number,
  depth: number,
  memo: Map<string, number>,
): number {
  if (depth > MAX_SHELL_PARSE_DEPTH) {
    return -1;
  }
  const openParen = start + 1;
  if (input[openParen + 1] === "(") {
    const arithOuterEnd = findMatchingParenInternal(
      input,
      openParen,
      false,
      false,
      depth + 1,
      memo,
    );
    if (arithOuterEnd !== -1) {
      const arithInnerEnd = findMatchingParenInternal(
        input,
        openParen + 1,
        false,
        false,
        depth + 1,
        memo,
      );
      if (arithInnerEnd === arithOuterEnd - 1) {
        return arithOuterEnd;
      }
    }
  }
  return findMatchingParenInternal(input, openParen, false, true, depth + 1, memo);
}

/**
 * Skips a `$(` substitution starting at `start` (the `$`). Returns the index
 * just past the matching `)`, or -1 if unbalanced. The raw inner content is
 * pushed to `substitutions`. For `$(( ... ))` arithmetic, only the command
 * substitutions inside the expression are pushed.
 */
function skipDollarParen(
  input: string,
  start: number,
  substitutions: string[],
  depth: number,
  memo: Map<string, number>,
): number {
  if (depth > MAX_SHELL_PARSE_DEPTH) {
    return -1;
  }
  const openParen = start + 1;
  if (input[openParen + 1] === "(") {
    // Probe arithmetic `$(( ... ))` with heredoc/comment scanning disabled so
    // multiline bitwise shifts like `$(( 1 << 2\n))` and `$(( 1 #$(cmd) ))`
    // parse cleanly.
    const arithOuterEnd = findMatchingParenInternal(
      input,
      openParen,
      false,
      false,
      depth + 1,
      memo,
    );
    const arithIgnoreOuterEnd = findMatchingParenInternal(
      input,
      openParen,
      true,
      false,
      depth + 1,
      memo,
    );
    if (arithOuterEnd !== -1 && arithOuterEnd === arithIgnoreOuterEnd) {
      const arithInnerEnd = findMatchingParenInternal(
        input,
        openParen + 1,
        false,
        false,
        depth + 1,
        memo,
      );
      const arithIgnoreInnerEnd = findMatchingParenInternal(
        input,
        openParen + 1,
        true,
        false,
        depth + 1,
        memo,
      );
      if (
        arithInnerEnd !== -1 &&
        arithInnerEnd === arithIgnoreInnerEnd &&
        arithInnerEnd === arithOuterEnd - 1
      ) {
        return collectSubstitutions(
          input.slice(openParen + 2, arithInnerEnd - 1),
          substitutions,
          depth + 1,
        )
          ? arithOuterEnd
          : -1;
      }
    }
  }

  const end = findMatchingParenInternal(input, openParen, false, true, depth + 1, memo);
  if (end === -1) {
    return -1;
  }
  if (input[openParen + 1] === "(") {
    // zsh treats quotes as literal characters inside `$((`, while bash honors
    // them. Fail safe if quote-aware and quote-ignoring paren matching disagree
    // on where either the outer `$(` or the inner `(` closes.
    if (findMatchingParenInternal(input, openParen, true, false, depth + 1, memo) !== end) {
      return -1;
    }
    const innerEnd = findMatchingParenInternal(input, openParen + 1, false, true, depth + 1, memo);
    if (
      innerEnd === -1 ||
      findMatchingParenInternal(input, openParen + 1, true, false, depth + 1, memo) !== innerEnd
    ) {
      return -1;
    }
  }
  substitutions.push(input.slice(openParen + 1, end - 1));
  return end;
}

/**
 * Pushes the command substitutions found in an arithmetic expression body.
 * Operators are not separators and `#` does not start a comment there (zsh
 * runs `$(( 1 #$(cmd) ))`). Quotes are not honored, so a substitution inside
 * quotes is still extracted; over-extracting only ever adds segments. Returns
 * false on any backslash (shells perform double-quote-style unescaping before
 * re-expanding array subscripts, so `\$`, `` \` ``, `\\\$`, and `$\<nl>(` can
 * execute commands) or on an unclosed substitution or backtick.
 */
function collectSubstitutions(body: string, substitutions: string[], depth: number): boolean {
  if (depth > MAX_SHELL_PARSE_DEPTH) {
    return false;
  }
  const memo = new Map<string, number>();
  let i = 0;
  while (i < body.length) {
    const ch = body[i]!;
    if (ch === "\\") {
      return false;
    }
    if (ch === "`" || (ch === "$" && body[i + 1] === "(")) {
      const end =
        ch === "`"
          ? skipBacktick(body, i, substitutions, false)
          : skipDollarParen(body, i, substitutions, depth + 1, memo);
      if (end === -1) {
        return false;
      }
      i = end;
      continue;
    }
    i += 1;
  }
  return true;
}

type ArithmeticCommandProbe =
  | { kind: "none" }
  | { kind: "desync" }
  | { kind: "match"; end: number };

function probeArithmeticCommand(
  input: string,
  start: number,
  depth: number,
  memo: Map<string, number>,
): ArithmeticCommandProbe {
  if (input[start] !== "(" || input[start + 1] !== "(") {
    return { kind: "none" };
  }
  const outerEnd = findMatchingParenInternal(input, start, false, false, depth, memo);
  if (outerEnd === -1) {
    return { kind: "none" };
  }
  const innerEnd = findMatchingParenInternal(input, start + 1, false, false, depth, memo);
  if (innerEnd !== outerEnd - 1) {
    return { kind: "none" };
  }
  if (
    findMatchingParenInternal(input, start, true, false, depth, memo) !== outerEnd ||
    findMatchingParenInternal(input, start + 1, true, false, depth, memo) !== innerEnd
  ) {
    return { kind: "desync" };
  }
  return { kind: "match", end: outerEnd };
}

/**
 * Finds the end of a standalone arithmetic compound command `(( ... ))`
 * starting at `start` (the first `(`). Returns the index just past the
 * closing `))` when quote-aware and quote-ignoring matching agree (with
 * heredoc/comment scanning disabled), or -1 otherwise.
 */
export function findArithmeticCommandEnd(input: string, start: number): number {
  const probe = probeArithmeticCommand(input, start, 0, new Map());
  return probe.kind === "match" ? probe.end : -1;
}

/**
 * Finds the `)` matching the `(` at `openParen`, honoring escapes, backticks,
 * quotes (`'...'`, `"..."`, `$'...'`, `$"..."`), comments, and heredocs so
 * parens or quotes inside them do not miscount. When `ignoreQuotes` is false
 * (the default), quotes, comments, and heredocs are honored; when true, quotes
 * are treated as literal characters (matching zsh inside `$(( ... ))`) except
 * inside nested non-arithmetic `$(...)` substitutions. Returns the index just
 * past the match, or -1 if unbalanced.
 */
export function findMatchingParen(input: string, openParen: number, ignoreQuotes = false): number {
  return findMatchingParenInternal(input, openParen, ignoreQuotes, true, 0, new Map());
}

function findMatchingParenInternal(
  input: string,
  openParen: number,
  ignoreQuotes: boolean,
  allowHeredocs: boolean,
  depth: number,
  memo: Map<string, number>,
): number {
  if (depth > MAX_SHELL_PARSE_DEPTH) {
    return -1;
  }
  const memoKey = `${openParen}:${ignoreQuotes ? 1 : 0}:${allowHeredocs ? 1 : 0}`;
  const cached = memo.get(memoKey);
  if (cached !== undefined) {
    return cached;
  }
  const result = computeMatchingParen(input, openParen, ignoreQuotes, allowHeredocs, depth, memo);
  memo.set(memoKey, result);
  return result;
}

function isCommentStartInParen(input: string, index: number, openParen: number): boolean {
  if (index === openParen + 1) {
    return true;
  }
  const prev = input[index - 1]!;
  return (
    prev === " " ||
    prev === "\t" ||
    prev === "\n" ||
    prev === "\r" ||
    prev === ";" ||
    prev === "&" ||
    prev === "|" ||
    prev === "("
  );
}

function computeMatchingParen(
  input: string,
  openParen: number,
  ignoreQuotes: boolean,
  allowHeredocs: boolean,
  depth: number,
  memo: Map<string, number>,
): number {
  let parenDepth = 0;
  let i = openParen;
  const pendingHeredocs: PendingHeredoc[] = [];
  while (i < input.length) {
    const ch = input[i]!;
    if (ch === "\\") {
      if (i + 1 >= input.length) {
        return -1;
      }
      i += 2;
      continue;
    }
    if (!ignoreQuotes && ch === "'") {
      const end = input.indexOf("'", i + 1);
      if (end === -1) {
        return -1;
      }
      i = end + 1;
      continue;
    }
    if (!ignoreQuotes && ch === '"') {
      // Quoted parens do not count; substitutions inside the quotes are
      // re-extracted when the captured content is scanned recursively.
      const end = skipDoubleQuoted(input, i, undefined, depth + 1, memo);
      if (end === -1) {
        return -1;
      }
      i = end;
      continue;
    }
    if (ch === "$") {
      if (isLineContinuation(input, i + 1)) {
        return -1;
      }
      if (!ignoreQuotes) {
        if (input[i + 1] === "'") {
          const end = skipAnsiCQuoted(input, i);
          if (end === -1) {
            return -1;
          }
          i = end;
          continue;
        }
        if (input[i + 1] === '"') {
          const end = skipDoubleQuoted(input, i + 1, undefined, depth + 1, memo);
          if (end === -1) {
            return -1;
          }
          i = end;
          continue;
        }
        if (input[i + 1] === "{") {
          const end = skipParameterExpansion(input, i, undefined, false, depth + 1, memo);
          if (end === -1) {
            return -1;
          }
          i = end;
          continue;
        }
      } else if (input[i + 1] === "(" && input[i + 2] !== "(") {
        const end = findMatchingParenInternal(input, i + 1, false, true, depth + 1, memo);
        if (end === -1) {
          return -1;
        }
        i = end;
        continue;
      }
    }
    if (ch === "`") {
      const end = skipBacktick(input, i, undefined, false);
      if (end === -1) {
        return -1;
      }
      i = end;
      continue;
    }
    if (
      !ignoreQuotes &&
      allowHeredocs &&
      ch === "#" &&
      isCommentStartInParen(input, i, openParen)
    ) {
      const newline = input.indexOf("\n", i);
      if (newline === -1) {
        return -1; // comment runs to EOF without closing `)`
      }
      // Leave `i` at `\n` so any pending heredocs queued earlier on this line
      // are consumed right after the newline.
      i = newline;
      continue;
    }
    if (!ignoreQuotes && (ch === "<" || ch === ">") && isLineContinuation(input, i + 1)) {
      return -1;
    }
    if (!ignoreQuotes && allowHeredocs && ch === "<" && input[i + 1] === "<") {
      if (input[i + 2] === "<") {
        i += 3;
        continue;
      }
      const stripTabs = input[i + 2] === "-";
      const opLen = stripTabs ? 3 : 2;
      if (!stripTabs && isLineContinuation(input, i + 2)) {
        return -1;
      }
      const parsed = parseHeredocDelimiter(input, i + opLen);
      if (parsed) {
        pendingHeredocs.push({
          delimiter: parsed.delimiter,
          quoted: parsed.quoted,
          stripTabs,
        });
        i = parsed.end;
        continue;
      }
      // If `<<` is not followed by a valid heredoc delimiter (e.g. bitwise
      // shift `$(( a << (1 + 2) ))`), let normal scanning continue; any real
      // heredoc syntax error will still be caught when the substitution body
      // is recursively scanned by `scanTopLevel`.
      i += opLen;
      continue;
    }
    if (!ignoreQuotes && allowHeredocs && ch === "\n" && pendingHeredocs.length > 0) {
      const afterHeredocs = consumePendingHeredocs(
        input,
        i + 1,
        pendingHeredocs,
        undefined,
        depth + 1,
      );
      if (afterHeredocs === -1) {
        return -1;
      }
      pendingHeredocs.length = 0;
      i = afterHeredocs;
      continue;
    }
    if (ch === "(") {
      if (isLineContinuation(input, i + 1)) {
        return -1;
      }
      parenDepth += 1;
    } else if (ch === ")") {
      parenDepth -= 1;
      if (parenDepth === 0) {
        return i + 1;
      }
    }
    i += 1;
  }
  return -1;
}
