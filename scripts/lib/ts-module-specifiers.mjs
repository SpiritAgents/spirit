/**
 * Zero-dependency TypeScript/TSX/ESM module specifier extractor.
 *
 * Extracts static `import`, static `export ... from`, and dynamic `import(...)`
 * specifiers with accurate `typeOnly` classification (including inline
 * `import { type A, type B } from "..."` and `export { type A } from "..."`),
 * while ignoring comments, string literals, template literals, and regexes.
 */

const REGEX_PREV_PUNCT = new Set([
  "(",
  "[",
  "{",
  ",",
  ";",
  ":",
  "=",
  "!",
  "?",
  "&",
  "|",
  "^",
  "~",
  "+",
  "-",
  "*",
  "%",
  "<",
  ">",
  "=>",
]);

const REGEX_PREV_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "in",
  "of",
  "instanceof",
  "typeof",
  "void",
  "delete",
  "yield",
  "await",
  "new",
  "do",
  "else",
]);

function isIdentStart(code) {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36 ||
    code >= 128
  );
}

function isIdentPart(code) {
  return isIdentStart(code) || (code >= 48 && code <= 57);
}

function canStartRegex(prevToken) {
  if (!prevToken) return true;
  if (prevToken.type === "punct") return REGEX_PREV_PUNCT.has(prevToken.value);
  if (prevToken.type === "ident") return REGEX_PREV_KEYWORDS.has(prevToken.value);
  return false;
}

function readStringLiteral(source, start) {
  const quote = source[start];
  let i = start + 1;
  let value = "";
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      if (i + 1 < source.length) {
        value += source[i + 1];
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (ch === quote) {
      return { value, end: i + 1 };
    }
    if (ch === "\n" || ch === "\r") {
      // Unterminated string literal (for example, an apostrophe inside JSX text).
      // Bail out at line end so subsequent tokens stay synchronized.
      return { value: null, end: i };
    }
    value += ch;
    i += 1;
  }
  return { value: null, end: i };
}

function readRegexLiteral(source, start) {
  let i = start + 1;
  let inClass = false;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      i += 1;
      continue;
    }
    if (ch === "]") {
      inClass = false;
      i += 1;
      continue;
    }
    if (ch === "/" && !inClass) {
      i += 1;
      while (i < source.length && isIdentPart(source.charCodeAt(i))) {
        i += 1;
      }
      return i;
    }
    if (ch === "\n" || ch === "\r") {
      // Not a valid regex literal (likely division or JSX closing tag); fall back to `/`.
      return start + 1;
    }
    i += 1;
  }
  return start + 1;
}

/**
 * Tokenize JS/TS/TSX source into a lightweight token stream sufficient for
 * module import/export parsing and dynamic import detection.
 */
function tokenize(source) {
  const tokens = [];
  const templateBraceStack = [];
  let i = 0;
  let prev = null;
  let lineBreakBefore = true;

  function push(token) {
    token.lineBreakBefore = lineBreakBefore;
    tokens.push(token);
    prev = token;
    lineBreakBefore = false;
  }

  while (i < source.length) {
    const ch = source[i];
    const code = source.charCodeAt(i);

    if (ch === " " || ch === "\t" || ch === "\f" || ch === "\v" || code === 0xfeff) {
      i += 1;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      lineBreakBefore = true;
      i += 1;
      continue;
    }

    // Line comment or hashbang
    if ((ch === "/" && source[i + 1] === "/") || (i === 0 && ch === "#" && source[i + 1] === "!")) {
      i += 2;
      while (i < source.length && source[i] !== "\n" && source[i] !== "\r") {
        i += 1;
      }
      continue;
    }

    // Block comment
    if (ch === "/" && source[i + 1] === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n" || source[i] === "\r") {
          lineBreakBefore = true;
        }
        i += 1;
      }
      i += 2;
      continue;
    }

    // String literal
    if (ch === '"' || ch === "'") {
      const { value, end } = readStringLiteral(source, i);
      if (value !== null) {
        push({ type: "string", value });
        i = end;
      } else {
        // Likely an apostrophe in JSX text; skip just the quote character.
        i += 1;
      }
      continue;
    }

    // Template literal or continuation after `}`
    if (ch === "`") {
      i += 1;
      let closed = false;
      while (i < source.length) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === "$" && source[i + 1] === "{") {
          templateBraceStack.push(0);
          push({ type: "template-head", value: "`" });
          i += 2;
          closed = true;
          break;
        }
        if (source[i] === "`") {
          push({ type: "template", value: "`" });
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) break;
      continue;
    }

    if (ch === "}" && templateBraceStack.length > 0 && templateBraceStack.at(-1) === 0) {
      templateBraceStack.pop();
      i += 1;
      while (i < source.length) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === "$" && source[i + 1] === "{") {
          templateBraceStack.push(0);
          push({ type: "template-mid", value: "}" });
          i += 2;
          break;
        }
        if (source[i] === "`") {
          push({ type: "template-tail", value: "`" });
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    if (ch === "{") {
      if (templateBraceStack.length > 0) {
        templateBraceStack[templateBraceStack.length - 1] += 1;
      }
      push({ type: "punct", value: "{" });
      i += 1;
      continue;
    }
    if (ch === "}") {
      if (templateBraceStack.length > 0) {
        templateBraceStack[templateBraceStack.length - 1] -= 1;
      }
      push({ type: "punct", value: "}" });
      i += 1;
      continue;
    }

    // Regex literal vs `/` (never treat adjacent `</` JSX closing tag as a regex start)
    if (ch === "/") {
      if (source[i - 1] !== "<" && canStartRegex(prev)) {
        const end = readRegexLiteral(source, i);
        if (end > i + 1) {
          push({ type: "regex", value: "/" });
          i = end;
          continue;
        }
      }
      push({ type: "punct", value: "/" });
      i += 1;
      continue;
    }

    // Identifiers / keywords
    if (isIdentStart(code)) {
      const start = i;
      i += 1;
      while (i < source.length && isIdentPart(source.charCodeAt(i))) {
        i += 1;
      }
      push({ type: "ident", value: source.slice(start, i) });
      continue;
    }

    // Numbers
    if (code >= 48 && code <= 57) {
      const start = i;
      i += 1;
      while (i < source.length && (isIdentPart(source.charCodeAt(i)) || source[i] === ".")) {
        i += 1;
      }
      push({ type: "number", value: source.slice(start, i) });
      continue;
    }

    // Multi-char punctuation we care about
    if (ch === "=" && source[i + 1] === ">") {
      push({ type: "punct", value: "=>" });
      i += 2;
      continue;
    }
    if ((ch === "+" && source[i + 1] === "+") || (ch === "-" && source[i + 1] === "-")) {
      push({ type: "punct", value: ch + ch });
      i += 2;
      continue;
    }

    push({ type: "punct", value: ch });
    i += 1;
  }

  return tokens;
}

/**
 * Parse a `{ ... }` named specifier list starting at `{`.
 * Returns `{ endIndex, allTypeOnly, count }` or `null` if malformed.
 */
function parseNamedSpecifiers(tokens, openBraceIndex) {
  let i = openBraceIndex + 1;
  let count = 0;
  let valueCount = 0;

  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok.type === "punct" && tok.value === "}") {
      return {
        endIndex: i + 1,
        allTypeOnly: count > 0 && valueCount === 0,
        count,
      };
    }
    if (tok.type === "punct" && tok.value === ",") {
      i += 1;
      continue;
    }

    // Specifier forms:
    //   foo
    //   foo as bar
    //   "foo" as bar
    //   type foo
    //   type foo as bar
    //   type as bar        (value named "type"!)
    //   type , / type }    (value named "type"!)
    //   type type as bar   (type-only specifier named "type"!)
    let isTypeSpecifier = false;
    if (tok.type === "ident" && tok.value === "type") {
      const next = tokens[i + 1];
      const isModifier =
        next &&
        (next.type === "string" ||
          (next.type === "ident" &&
            (next.value !== "as" ||
              (tokens[i + 2]?.type === "ident" && tokens[i + 2]?.value === "as"))));
      if (isModifier) {
        isTypeSpecifier = true;
        i += 1;
      }
    }

    const nameTok = tokens[i];
    if (!nameTok || (nameTok.type !== "ident" && nameTok.type !== "string")) {
      return null;
    }
    i += 1;

    if (tokens[i]?.type === "ident" && tokens[i].value === "as") {
      i += 1;
      const aliasTok = tokens[i];
      if (!aliasTok || (aliasTok.type !== "ident" && aliasTok.type !== "string")) {
        return null;
      }
      i += 1;
    }

    count += 1;
    if (!isTypeSpecifier) {
      valueCount += 1;
    }
  }

  return null;
}

function isStatementStart(tokens, index) {
  if (index === 0) return true;
  const prev = tokens[index - 1];
  if (prev.type === "punct" && (prev.value === ";" || prev.value === "}")) {
    return true;
  }
  return tokens[index].lineBreakBefore;
}

/**
 * Parse a top-level `import` statement starting at `tokens[index]`.
 * Returns `{ entry, nextIndex }` or `null`.
 */
function tryParseImport(tokens, index) {
  let i = index + 1;
  if (i >= tokens.length) return null;

  // Dynamic `import(...)` or `import.meta` are not static import declarations.
  if (tokens[i].type === "punct" && (tokens[i].value === "(" || tokens[i].value === ".")) {
    return null;
  }

  // Side-effect import: `import "spec"`
  if (tokens[i].type === "string") {
    return {
      entry: { kind: "import", specifier: tokens[i].value, typeOnly: false },
      nextIndex: i + 1,
    };
  }

  let statementTypeOnly = false;
  if (tokens[i].type === "ident" && tokens[i].value === "type") {
    // Distinguish `import type Foo from "x"` / `import type { A } from "x"` / `import type * as N from "x"`
    // from default import named `type`: `import type from "x"` or `import type, { A } from "x"`.
    const next = tokens[i + 1];
    if (
      next &&
      !(next.type === "ident" && next.value === "from") &&
      !(next.type === "punct" && next.value === ",")
    ) {
      statementTypeOnly = true;
      i += 1;
    }
  }

  let hasValueBinding = false;
  let namedResult = null;

  // Optional default binding: `import Foo ...`
  if (tokens[i]?.type === "ident" && tokens[i].value !== "from") {
    // Handle `import Foo = require("spec")`
    if (tokens[i + 1]?.type === "punct" && tokens[i + 1].value === "=") {
      if (
        tokens[i + 2]?.type === "ident" &&
        tokens[i + 2].value === "require" &&
        tokens[i + 3]?.type === "punct" &&
        tokens[i + 3].value === "(" &&
        tokens[i + 4]?.type === "string" &&
        tokens[i + 5]?.type === "punct" &&
        tokens[i + 5].value === ")"
      ) {
        return {
          entry: { kind: "import", specifier: tokens[i + 4].value, typeOnly: statementTypeOnly },
          nextIndex: i + 6,
        };
      }
      return null;
    }
    hasValueBinding = true;
    i += 1;
    if (tokens[i]?.type === "punct" && tokens[i].value === ",") {
      i += 1;
    }
  }

  // Namespace import: `* as ns`
  if (tokens[i]?.type === "punct" && tokens[i].value === "*") {
    if (tokens[i + 1]?.type === "ident" && tokens[i + 1].value === "as" && tokens[i + 2]?.type === "ident") {
      hasValueBinding = true;
      i += 3;
    } else {
      return null;
    }
  } else if (tokens[i]?.type === "punct" && tokens[i].value === "{") {
    namedResult = parseNamedSpecifiers(tokens, i);
    if (!namedResult) return null;
    i = namedResult.endIndex;
  }

  if (tokens[i]?.type !== "ident" || tokens[i].value !== "from") {
    return null;
  }
  i += 1;
  if (tokens[i]?.type !== "string") {
    return null;
  }

  const typeOnly =
    statementTypeOnly || (!hasValueBinding && namedResult !== null && namedResult.allTypeOnly);

  return {
    entry: { kind: "import", specifier: tokens[i].value, typeOnly },
    nextIndex: i + 1,
  };
}

/**
 * Parse a top-level `export ... from "spec"` re-export starting at `tokens[index]`.
 * Returns `{ entry, nextIndex }` or `null`.
 */
function tryParseReExport(tokens, index) {
  let i = index + 1;
  if (i >= tokens.length) return null;

  let statementTypeOnly = false;
  if (tokens[i].type === "ident" && tokens[i].value === "type") {
    const next = tokens[i + 1];
    if (next && next.type === "punct" && (next.value === "{" || next.value === "*")) {
      statementTypeOnly = true;
      i += 1;
    } else {
      return null;
    }
  }

  let namedResult = null;
  if (tokens[i]?.type === "punct" && tokens[i].value === "*") {
    i += 1;
    if (tokens[i]?.type === "ident" && tokens[i].value === "as") {
      i += 1;
      if (tokens[i]?.type !== "ident" && tokens[i]?.type !== "string") {
        return null;
      }
      i += 1;
    }
  } else if (tokens[i]?.type === "punct" && tokens[i].value === "{") {
    namedResult = parseNamedSpecifiers(tokens, i);
    if (!namedResult) return null;
    i = namedResult.endIndex;
  } else {
    return null;
  }

  if (tokens[i]?.type !== "ident" || tokens[i].value !== "from") {
    return null;
  }
  i += 1;
  if (tokens[i]?.type !== "string") {
    return null;
  }

  const typeOnly = statementTypeOnly || (namedResult !== null && namedResult.allTypeOnly);

  return {
    entry: { kind: "export", specifier: tokens[i].value, typeOnly },
    nextIndex: i + 1,
  };
}

/**
 * Extract all module specifiers from a TypeScript/JavaScript source string.
 *
 * Each returned object has:
 * - `kind`: `"import" | "export" | "dynamic-import"`
 * - `specifier`: string module specifier
 * - `typeOnly`: boolean (true for `import type`, `export type`, or all-`type` named specifiers)
 */
export function extractModuleSpecifiers(source) {
  const tokens = tokenize(source);
  const results = [];
  let braceDepth = 0;
  let parenDepth = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.type === "punct") {
      if (tok.value === "{") braceDepth += 1;
      else if (tok.value === "}") braceDepth = Math.max(0, braceDepth - 1);
      else if (tok.value === "(") parenDepth += 1;
      else if (tok.value === ")") parenDepth = Math.max(0, parenDepth - 1);
      continue;
    }

    if (tok.type !== "ident") continue;

    // Dynamic `import("...")` at any depth (skip `obj.import(...)`).
    if (
      tok.value === "import" &&
      !(tokens[i - 1]?.type === "punct" && tokens[i - 1].value === ".") &&
      tokens[i + 1]?.type === "punct" &&
      tokens[i + 1].value === "(" &&
      tokens[i + 2]?.type === "string" &&
      (tokens[i + 3]?.type === "punct" && (tokens[i + 3].value === ")" || tokens[i + 3].value === ","))
    ) {
      // Distinguish TypeScript type query `import("./foo").Bar` from runtime dynamic import:
      // if immediately followed by `).` (after closing paren), it is a TS `import("...").Type` expression.
      let closeIdx = i + 3;
      if (tokens[closeIdx].value === ",") {
        let depth = 1;
        closeIdx += 1;
        while (closeIdx < tokens.length && depth > 0) {
          if (tokens[closeIdx].type === "punct" && tokens[closeIdx].value === "(") depth += 1;
          else if (tokens[closeIdx].type === "punct" && tokens[closeIdx].value === ")") depth -= 1;
          closeIdx += 1;
        }
        closeIdx -= 1;
      }
      const memberTok = tokens[closeIdx + 2];
      const afterMemberTok = tokens[closeIdx + 3];
      const isPromiseMethod =
        memberTok?.type === "ident" &&
        (memberTok.value === "then" || memberTok.value === "catch" || memberTok.value === "finally");
      const isMethodCall = afterMemberTok?.type === "punct" && afterMemberTok.value === "(";
      const isTypeImportQuery =
        tokens[closeIdx]?.type === "punct" &&
        tokens[closeIdx].value === ")" &&
        tokens[closeIdx + 1]?.type === "punct" &&
        tokens[closeIdx + 1].value === "." &&
        memberTok?.type === "ident" &&
        !isPromiseMethod &&
        !isMethodCall &&
        tokens[i - 1]?.value !== "await";
      results.push({
        kind: "dynamic-import",
        specifier: tokens[i + 2].value,
        typeOnly: isTypeImportQuery,
      });
      continue;
    }

    if (braceDepth !== 0 || parenDepth !== 0) continue;
    if (!isStatementStart(tokens, i)) continue;

    if (tok.value === "import") {
      const parsed = tryParseImport(tokens, i);
      if (parsed) {
        results.push(parsed.entry);
        i = parsed.nextIndex - 1;
      }
    } else if (tok.value === "export") {
      const parsed = tryParseReExport(tokens, i);
      if (parsed) {
        results.push(parsed.entry);
        i = parsed.nextIndex - 1;
      }
    }
  }

  return results;
}
