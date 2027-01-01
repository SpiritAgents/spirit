import type { JsonValue } from "./types.js";

/**
 * Phase-aware tool card header copy for a single locale.
 * - `default`: base form used for pending/failed turns (failed calls add the host's standard secondary Failed status).
 * - `running`: active form while streaming or executing; falls back to `default`.
 * - `succeeded`: completed form; falls back to `default`.
 */
export type ToolCardHeadlineCopy = {
  default: string;
  running?: string;
  succeeded?: string;
};

/** Localized phase-aware tool card headlines keyed by BCP 47 UI locale (e.g. `"en-US"`, `"zh-Hans-CN"`). */
export type LocalizedToolCardHeadlines = Record<string, ToolCardHeadlineCopy>;

/** Declarative presentation rule for one provider-executed built-in tool. */
export interface ProviderBuiltinToolDeclaration {
  headlines: LocalizedToolCardHeadlines;
  /** Dot-separated argument paths (supporting numeric array indices like `queries.0`) for live & final detail extraction. */
  detailArguments?: string[];
  /** When true, also matches versioned tool names sharing this prefix followed by `_` or `-` (e.g. `web_search_20250305`). */
  matchPrefix?: boolean;
}

export type ToolCardVerbPhase = "default" | "running" | "succeeded" | "failed";

const DETAIL_MAX_CHARS = 160;
const WHITESPACE_RUN_RE = /\s+/gu;
const WHITESPACE_CHAR_RE = /\s/u;
const NEEDS_WHITESPACE_NORMALIZE_RE =
  /^\s|\s$|[\t\n\r\f\v\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]| {2}/u;
const DIGITS_ONLY_RE = /^\d+$/u;
const HEX4_RE = /^[0-9a-fA-F]{4}$/u;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readTrimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeDetailWhitespace(value: string): string {
  return NEEDS_WHITESPACE_NORMALIZE_RE.test(value)
    ? value.replace(WHITESPACE_RUN_RE, " ").trim()
    : value;
}

function detailClipIndex(normalized: string, limit: number): number {
  // Every Unicode code point uses 1 or 2 UTF-16 code units, so `length <= limit` guarantees
  // the code-point count is also `<= limit` without allocating an `Array.from` copy.
  if (normalized.length <= limit) {
    return normalized.length;
  }
  let codePoints = 0;
  let index = 0;
  while (index < normalized.length && codePoints < limit) {
    const cp = normalized.codePointAt(index)!;
    index += cp > 0xffff ? 2 : 1;
    codePoints += 1;
  }
  return index;
}

function clipText(value: string, limit: number): string {
  // Sample twice the maximum UTF-16 length of the visible text to allow for whitespace.
  const sampleSize = limit * 4;
  const text = value.length > sampleSize ? value.trimStart() : value;
  const prefix = text.slice(0, sampleSize);
  let normalized = normalizeDetailWhitespace(prefix);
  let end = detailClipIndex(normalized, limit);
  // An extra code point proves the visible text is complete even if the sample splits a
  // surrogate pair. Otherwise, whitespace may have hidden the rest of the visible text.
  if (prefix.length < text.length && end === normalized.length) {
    normalized = normalizeDetailWhitespace(text);
    end = detailClipIndex(normalized, limit);
  }
  return end === normalized.length ? normalized : `${normalized.slice(0, end)}…`;
}

export function normalizeToolCardHeadlineCopy(value: unknown): ToolCardHeadlineCopy | undefined {
  if (!isPlainRecord(value)) {
    return undefined;
  }
  const base = readTrimmedString(value.default);
  if (!base) {
    return undefined;
  }
  const running = readTrimmedString(value.running);
  const succeeded = readTrimmedString(value.succeeded);
  return {
    default: base,
    ...(running && running !== base ? { running } : {}),
    ...(succeeded && succeeded !== base ? { succeeded } : {}),
  };
}

export function normalizeLocalizedToolCardHeadlines(
  value: unknown,
): LocalizedToolCardHeadlines | undefined {
  if (!isPlainRecord(value)) {
    return undefined;
  }
  const result: LocalizedToolCardHeadlines = {};
  let count = 0;
  for (const [locale, rawCopy] of Object.entries(value)) {
    const trimmedLocale = locale.trim();
    if (!trimmedLocale) {
      continue;
    }
    const copy = normalizeToolCardHeadlineCopy(rawCopy);
    if (!copy) {
      continue;
    }
    result[trimmedLocale] = copy;
    count += 1;
  }
  return count > 0 ? result : undefined;
}

function selectHeadlineCopyForLocale(
  headlines: LocalizedToolCardHeadlines,
  locale: string | undefined,
): ToolCardHeadlineCopy | undefined {
  if (locale) {
    const trimmed = locale.trim();
    if (Object.hasOwn(headlines, trimmed)) {
      return headlines[trimmed];
    }
    const entries = Object.entries(headlines);
    if (entries.length === 0) {
      return undefined;
    }
    const lower = trimmed.toLowerCase();
    for (const [key, copy] of entries) {
      if (key.toLowerCase() === lower) {
        return copy;
      }
    }
    const primary = lower.split("-")[0];
    if (primary) {
      for (const [key, copy] of entries) {
        const keyLower = key.toLowerCase();
        if (keyLower === primary || keyLower.startsWith(`${primary}-`)) {
          return copy;
        }
      }
    }
    if (Object.hasOwn(headlines, "en-US")) {
      return headlines["en-US"];
    }
    for (const [key, copy] of entries) {
      const keyLower = key.toLowerCase();
      if (keyLower === "en" || keyLower.startsWith("en-")) {
        return copy;
      }
    }
    return entries[0]?.[1];
  }
  if (Object.hasOwn(headlines, "en-US")) {
    return headlines["en-US"];
  }
  const entries = Object.entries(headlines);
  if (entries.length === 0) {
    return undefined;
  }
  for (const [key, copy] of entries) {
    const keyLower = key.toLowerCase();
    if (keyLower === "en" || keyLower.startsWith("en-")) {
      return copy;
    }
  }
  return entries[0]?.[1];
}

export function resolveLocalizedToolCardHeadline(
  headlines: LocalizedToolCardHeadlines | undefined,
  locale: string | undefined,
  phase: ToolCardVerbPhase = "default",
): string | undefined {
  if (!headlines) {
    return undefined;
  }
  const copy = selectHeadlineCopyForLocale(headlines, locale);
  if (!copy) {
    return undefined;
  }
  if (phase === "running") {
    return copy.running ?? copy.default;
  }
  if (phase === "succeeded") {
    return copy.succeeded ?? copy.default;
  }
  return copy.default;
}

export function resolveProviderBuiltinToolDeclaration(
  builtinTools: Readonly<Record<string, ProviderBuiltinToolDeclaration>> | undefined,
  toolName: string,
): ProviderBuiltinToolDeclaration | undefined {
  if (!builtinTools) {
    return undefined;
  }
  const trimmed = toolName.trim();
  if (!trimmed) {
    return undefined;
  }
  if (Object.hasOwn(builtinTools, trimmed)) {
    return builtinTools[trimmed];
  }
  let bestKey: string | undefined;
  let bestDecl: ProviderBuiltinToolDeclaration | undefined;
  for (const key in builtinTools) {
    if (!Object.hasOwn(builtinTools, key)) {
      continue;
    }
    const decl = builtinTools[key]!;
    if (!decl.matchPrefix) {
      continue;
    }
    if (trimmed.length > key.length && trimmed.startsWith(key)) {
      const separator = trimmed.charCodeAt(key.length);
      if (separator === 0x5f || separator === 0x2d) {
        if (!bestKey || key.length > bestKey.length) {
          bestKey = key;
          bestDecl = decl;
        }
      }
    }
  }
  return bestDecl;
}

function readPathValue(root: unknown, path: string): unknown {
  if (!path.includes(".")) {
    if (Array.isArray(root)) {
      if (!DIGITS_ONLY_RE.test(path)) {
        return undefined;
      }
      const idx = Number(path);
      return Number.isSafeInteger(idx) && idx >= 0 && idx < root.length ? root[idx] : undefined;
    }
    return isPlainRecord(root) && Object.hasOwn(root, path) ? root[path] : undefined;
  }
  let current: unknown = root;
  for (const segment of path.split(".")) {
    if (Array.isArray(current)) {
      if (!DIGITS_ONLY_RE.test(segment)) {
        return undefined;
      }
      const idx = Number(segment);
      if (!Number.isSafeInteger(idx) || idx < 0 || idx >= current.length) {
        return undefined;
      }
      current = current[idx];
      continue;
    }
    if (!isPlainRecord(current) || !Object.hasOwn(current, segment)) {
      return undefined;
    }
    current = current[segment];
  }
  return current;
}

function formatDetailScalar(value: unknown): string | undefined {
  if (typeof value === "string") {
    const clipped = clipText(value, DETAIL_MAX_CHARS);
    return clipped.length > 0 ? clipped : undefined;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return undefined;
}

function decodeJsonEscape(esc: string): string {
  switch (esc) {
    case "n":
      return "\n";
    case "r":
      return "\r";
    case "t":
      return "\t";
    case '"':
      return '"';
    case "\\":
      return "\\";
    default:
      return esc;
  }
}

function isWhitespaceCodePoint(ch: string, code: number): boolean {
  if (code === 0x20 || (code >= 0x09 && code <= 0x0d)) {
    return true;
  }
  return code >= 0x80 && WHITESPACE_CHAR_RE.test(ch);
}

/**
 * Decodes a (possibly unclosed) JSON string literal starting at `openQuoteIndex`.
 * Stops early once strictly more than `DETAIL_MAX_CHARS + 2` normalized code points
 * ending in a non-whitespace non-surrogate character have been collected, since
 * `clipText(..., DETAIL_MAX_CHARS)` output is mathematically locked beyond that point.
 */
function readPartialJsonStringAt(raw: string, openQuoteIndex: number): string | undefined {
  if (raw.charCodeAt(openQuoteIndex) !== 0x22) {
    return undefined;
  }
  const stopThreshold = DETAIL_MAX_CHARS + 2;
  let i = openQuoteIndex + 1;
  let spanStart = i;
  let result = "";
  let committedNormalized = 0;
  let pendingSpace = false;

  const accountChar = (ch: string, code: number): boolean => {
    if (isWhitespaceCodePoint(ch, code)) {
      if (committedNormalized > 0) {
        pendingSpace = true;
      }
      return false;
    }
    if (pendingSpace) {
      committedNormalized += 1;
      pendingSpace = false;
    }
    // Count low surrogates as part of the preceding high surrogate rather than a new code point.
    if (code < 0xdc00 || code > 0xdfff) {
      committedNormalized += 1;
    }
    return committedNormalized >= stopThreshold && (code < 0xd800 || code > 0xdbff);
  };

  while (i < raw.length) {
    const code = raw.charCodeAt(i);
    if (code === 0x22) {
      if (i > spanStart) {
        result += raw.slice(spanStart, i);
      }
      return result;
    }
    if (code === 0x5c) {
      if (i > spanStart) {
        result += raw.slice(spanStart, i);
      }
      i += 1;
      if (i >= raw.length) {
        spanStart = i;
        break;
      }
      const esc = raw[i]!;
      let decoded: string;
      if (esc === "u") {
        const hex = raw.slice(i + 1, i + 5);
        if (HEX4_RE.test(hex)) {
          decoded = String.fromCodePoint(Number.parseInt(hex, 16));
          i += 5;
        } else {
          spanStart = raw.length;
          break;
        }
      } else {
        decoded = decodeJsonEscape(esc);
        i += 1;
      }
      result += decoded;
      spanStart = i;
      if (accountChar(decoded, decoded.charCodeAt(0))) {
        return result;
      }
      continue;
    }
    const ch = raw[i]!;
    i += 1;
    if (accountChar(ch, code)) {
      result += raw.slice(spanStart, i);
      return result;
    }
  }
  if (i > spanStart) {
    result += raw.slice(spanStart, i);
  }
  return result.length > 0 ? result : undefined;
}

function skipWhitespace(raw: string, start: number): number {
  let i = start;
  while (i < raw.length) {
    const code = raw.charCodeAt(i);
    if (code === 0x20 || (code >= 0x09 && code <= 0x0d)) {
      i += 1;
      continue;
    }
    if (code >= 0x80 && WHITESPACE_CHAR_RE.test(raw[i]!)) {
      i += 1;
      continue;
    }
    break;
  }
  return i;
}

function tryExtractPartialJsonPathString(raw: string, path: string): string | undefined {
  let last: string;
  let arrayKey: string | undefined;
  const dotIdx = path.lastIndexOf(".");
  if (dotIdx >= 0) {
    last = path.slice(dotIdx + 1);
    if (last === "0") {
      const prevDotIdx = path.lastIndexOf(".", dotIdx - 1);
      arrayKey = path.slice(prevDotIdx + 1, dotIdx);
    }
  } else {
    last = path;
  }
  if (!last) {
    return undefined;
  }
  // Array index 0 (e.g. `queries.0`): look for `"queries": ["...`
  if (arrayKey !== undefined) {
    const marker = `"${arrayKey}"`;
    const keyIdx = raw.indexOf(marker);
    if (keyIdx < 0) {
      return undefined;
    }
    let i = skipWhitespace(raw, keyIdx + marker.length);
    if (raw.charCodeAt(i) !== 0x3a) {
      return undefined;
    }
    i = skipWhitespace(raw, i + 1);
    if (raw.charCodeAt(i) !== 0x5b) {
      return undefined;
    }
    i = skipWhitespace(raw, i + 1);
    return readPartialJsonStringAt(raw, i);
  }
  // Object key (top-level or nested leaf like `action.query`): match `"<key>" : "..."`
  if (DIGITS_ONLY_RE.test(last)) {
    return undefined;
  }
  const marker = `"${last}"`;
  let searchFrom = 0;
  while (searchFrom < raw.length) {
    const keyIdx = raw.indexOf(marker, searchFrom);
    if (keyIdx < 0) {
      return undefined;
    }
    let i = skipWhitespace(raw, keyIdx + marker.length);
    if (raw.charCodeAt(i) === 0x3a) {
      i = skipWhitespace(raw, i + 1);
      const extracted = readPartialJsonStringAt(raw, i);
      if (extracted !== undefined) {
        return extracted;
      }
    }
    searchFrom = keyIdx + marker.length;
  }
  return undefined;
}

function isLikelyCompleteJsonDocument(trimmed: string): boolean {
  const len = trimmed.length;
  if (len === 0) {
    return false;
  }
  const first = trimmed.charCodeAt(0);
  const last = trimmed.charCodeAt(len - 1);
  if (first !== 0x7b && first !== 0x5b) {
    return false;
  }
  const expectedClose = first === 0x7b ? 0x7d : 0x5d;
  if (last !== expectedClose) {
    return false;
  }
  if (len === 2) {
    return true;
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < len; index += 1) {
    const ch = trimmed.charCodeAt(index);
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === 0x5c) {
        escaped = true;
      } else if (ch === 0x22) {
        inString = false;
      }
      continue;
    }
    if (ch === 0x22) {
      inString = true;
    } else if (ch === 0x7b || ch === 0x5b) {
      depth += 1;
    } else if (ch === 0x7d || ch === 0x5d) {
      depth -= 1;
      if (depth < 0) {
        return false;
      }
      if (depth === 0 && index < len - 1) {
        return false;
      }
    }
  }
  return !inString && depth === 0;
}

function extractPartialDetailFromPaths(
  paths: readonly string[],
  argumentsJson: string,
): string | undefined {
  for (const path of paths) {
    const partial = tryExtractPartialJsonPathString(argumentsJson, path);
    if (partial !== undefined) {
      const formatted = formatDetailScalar(partial);
      if (formatted !== undefined) {
        return formatted;
      }
    }
  }
  return undefined;
}

/**
 * Extracts a concise single-line detail string from either parsed tool input or a streaming
 * partial JSON arguments string according to `paths` priority order.
 */
export function extractToolCardDetailFromArguments(
  paths: readonly string[] | undefined,
  input: JsonValue | undefined,
  argumentsJson?: string,
): string | undefined {
  if (!paths || paths.length === 0) {
    return undefined;
  }
  if (input !== undefined && input !== null) {
    for (const path of paths) {
      const candidate = formatDetailScalar(readPathValue(input, path));
      if (candidate !== undefined) {
        return candidate;
      }
    }
  }
  if (!argumentsJson) {
    return undefined;
  }
  const trimmed = argumentsJson.trim();
  if (!trimmed) {
    return undefined;
  }
  if (isLikelyCompleteJsonDocument(trimmed)) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      for (const path of paths) {
        const candidate = formatDetailScalar(readPathValue(parsed, path));
        if (candidate !== undefined) {
          return candidate;
        }
      }
      return undefined;
    } catch {
      return extractPartialDetailFromPaths(paths, argumentsJson);
    }
  }
  return extractPartialDetailFromPaths(paths, argumentsJson);
}
