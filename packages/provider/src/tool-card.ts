import type { JsonValue } from "./types.js";

/**
 * Phase-aware tool card header copy for a single locale.
 * - `default`: base form used for pending/failed turns (failed calls add the host's standard secondary Failed status).
 * - `running`: active form while streaming or executing; falls back to `default`.
 * - `succeeded`: completed form; falls back to `default`.
 */
export interface ToolCardHeadlineCopy {
  default: string;
  running?: string;
  succeeded?: string;
}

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

function clipText(value: string, limit: number): string {
  const normalized = value.replace(/\s+/gu, " ").trim();
  if (!normalized) {
    return "";
  }
  const chars = Array.from(normalized);
  return chars.length <= limit ? normalized : `${chars.slice(0, limit).join("")}…`;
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
  const entries = Object.entries(headlines);
  if (entries.length === 0) {
    return undefined;
  }
  if (locale) {
    const trimmed = locale.trim();
    if (Object.hasOwn(headlines, trimmed)) {
      return headlines[trimmed];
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
  for (const [key, decl] of Object.entries(builtinTools)) {
    if (!decl.matchPrefix) {
      continue;
    }
    if (trimmed.startsWith(`${key}_`) || trimmed.startsWith(`${key}-`)) {
      if (!bestKey || key.length > bestKey.length) {
        bestKey = key;
        bestDecl = decl;
      }
    }
  }
  return bestDecl;
}

function readPathValue(root: unknown, path: string): unknown {
  let current: unknown = root;
  for (const segment of path.split(".")) {
    if (Array.isArray(current)) {
      if (!/^\d+$/u.test(segment)) {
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

function readPartialJsonStringAt(raw: string, openQuoteIndex: number): string | undefined {
  if (raw[openQuoteIndex] !== '"') {
    return undefined;
  }
  let i = openQuoteIndex + 1;
  let result = "";
  while (i < raw.length) {
    const ch = raw[i]!;
    if (ch === '"') {
      return result;
    }
    if (ch === "\\") {
      i += 1;
      if (i >= raw.length) {
        break;
      }
      const esc = raw[i]!;
      if (esc === "u") {
        const hex = raw.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/u.test(hex)) {
          result += String.fromCodePoint(Number.parseInt(hex, 16));
          i += 5;
          continue;
        }
        break;
      }
      result += decodeJsonEscape(esc);
      i += 1;
      continue;
    }
    result += ch;
    i += 1;
  }
  return result.length > 0 ? result : undefined;
}

function skipWhitespace(raw: string, start: number): number {
  let i = start;
  while (i < raw.length && /\s/u.test(raw[i]!)) {
    i += 1;
  }
  return i;
}

function tryExtractPartialJsonPathString(raw: string, path: string): string | undefined {
  const segments = path.split(".");
  if (segments.length === 0) {
    return undefined;
  }
  const last = segments[segments.length - 1]!;
  // Array index 0 (e.g. `queries.0`): look for `"queries": ["...`
  if (last === "0" && segments.length >= 2) {
    const arrayKey = segments[segments.length - 2]!;
    const marker = `"${arrayKey}"`;
    const keyIdx = raw.indexOf(marker);
    if (keyIdx < 0) {
      return undefined;
    }
    let i = skipWhitespace(raw, keyIdx + marker.length);
    if (raw[i] !== ":") {
      return undefined;
    }
    i = skipWhitespace(raw, i + 1);
    if (raw[i] !== "[") {
      return undefined;
    }
    i = skipWhitespace(raw, i + 1);
    return readPartialJsonStringAt(raw, i);
  }
  // Object key (top-level or nested leaf like `action.query`): match `"<key>" : "..."`
  if (/^\d+$/u.test(last)) {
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
    if (raw[i] === ":") {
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
  const trimmed = argumentsJson?.trim();
  if (!trimmed) {
    return undefined;
  }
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
    for (const path of paths) {
      const partial = tryExtractPartialJsonPathString(argumentsJson!, path);
      if (partial !== undefined) {
        const formatted = formatDetailScalar(partial);
        if (formatted !== undefined) {
          return formatted;
        }
      }
    }
    return undefined;
  }
}
