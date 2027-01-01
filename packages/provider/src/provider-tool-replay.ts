import type { JsonObject, JsonValue, ProviderToolPart } from "./types.js";
import { isJsonObject } from "./types.js";

const PROVIDER_TOOL_HISTORY_OPEN_TAG = "<provider_tool_history>";
const PROVIDER_TOOL_HISTORY_CLOSE_TAG = "</provider_tool_history>";

const MAX_COMPACT_DEPTH = 4;
const MAX_COMPACT_STRING_CHARS = 400;
const MAX_COMPACT_ARRAY_ITEMS = 20;
const MAX_COMPACT_OBJECT_KEYS = 24;
const MAX_COMPACT_TOTAL_CHARS = 4000;

const MAX_REPLAY_FIELD_CHARS = 240;
const MAX_REPLAY_LINE_CHARS = 500;
const MAX_REPLAY_BLOCK_CHARS = 4000;

const OMITTED_PAYLOAD_KEYS = new Set([
  "encrypted_content",
  "encryptedcontent",
  "redacted_data",
  "redacteddata",
  "signature",
  "thought_signature",
  "thoughtsignature",
  "base64",
  "b64_json",
  "data_url",
  "dataurl",
]);

const HIGH_SIGNAL_KEYS = [
  "action",
  "type",
  "query",
  "queries",
  "url",
  "pattern",
  "error",
  "message",
  "status",
  "code",
];

const MORE_ITEMS_RE = /^\.\.\. \(\+(\d+) more\)$/;

interface CompactBudget {
  remainingChars: number;
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, Math.max(0, maxChars - 3))}...`;
}

function stripControlChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? " " : text[i]!;
  }
  return out;
}

function sanitizeReplayInlineText(text: string): string {
  return stripControlChars(text)
    .replace(/\s+/gu, " ")
    .replace(/<\s*(\/?)\s*(provider_tool_history\b)/giu, "< $1$2")
    .trim();
}

function parseTrailingMoreItems(items: readonly JsonValue[]): {
  baseLength: number;
  omitted: number;
} {
  if (items.length === 0) {
    return { baseLength: 0, omitted: 0 };
  }
  const last = items[items.length - 1];
  if (typeof last === "string") {
    const match = MORE_ITEMS_RE.exec(last);
    if (match) {
      return {
        baseLength: items.length - 1,
        omitted: Number(match[1]),
      };
    }
  }
  return { baseLength: items.length, omitted: 0 };
}

function compactValueInternal(
  value: JsonValue,
  depth: number,
  budget: CompactBudget,
): JsonValue | undefined {
  if (budget.remainingChars <= 0) {
    return undefined;
  }

  if (value === null || typeof value === "boolean" || typeof value === "number") {
    budget.remainingChars -= String(value).length;
    return value;
  }

  if (typeof value === "string") {
    const limit = Math.min(MAX_COMPACT_STRING_CHARS, Math.max(16, budget.remainingChars));
    const bounded = truncateText(value, limit);
    budget.remainingChars -= bounded.length;
    return bounded;
  }

  if (depth >= MAX_COMPACT_DEPTH) {
    const summary = Array.isArray(value)
      ? `[array(${countCompactedArrayItems(value)})]`
      : `[object(${Object.keys(value).length})]`;
    budget.remainingChars -= summary.length;
    return summary;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return undefined;
    }
    const { baseLength, omitted: priorOmitted } = parseTrailingMoreItems(value);
    const items: JsonValue[] = [];
    const maxItems = Math.min(baseLength, MAX_COMPACT_ARRAY_ITEMS);
    let scanned = 0;
    for (let i = 0; i < maxItems; i += 1) {
      if (budget.remainingChars <= 24) {
        break;
      }
      const compacted = compactValueInternal(value[i]!, depth + 1, budget);
      if (compacted !== undefined) {
        items.push(compacted);
      }
      scanned += 1;
    }
    if (baseLength - scanned + priorOmitted > 0) {
      const totalOmitted = baseLength - items.length + priorOmitted;
      if (totalOmitted > 0) {
        const marker = `... (+${totalOmitted} more)`;
        budget.remainingChars -= marker.length;
        items.push(marker);
      }
    }
    return items.length > 0 ? items : undefined;
  }

  const keys = Object.keys(value);
  if (keys.length === 0) {
    return undefined;
  }

  // Snapshot metadata before reading any values. A large sibling array must not starve `action`.
  const priorityKeys = HIGH_SIGNAL_KEYS.filter((key) => Object.hasOwn(value, key));
  const out: JsonObject = {};
  let addedKeys = 0;
  const addEntry = (key: string) => {
    if (OMITTED_PAYLOAD_KEYS.has(key.toLowerCase())) {
      return;
    }
    const entry = value[key];
    if (entry === undefined) {
      return;
    }
    const compacted = compactValueInternal(entry, depth + 1, budget);
    if (compacted !== undefined) {
      budget.remainingChars -= key.length + 4;
      out[key] = compacted;
      addedKeys += 1;
    }
  };

  for (const key of priorityKeys) {
    if (addedKeys >= MAX_COMPACT_OBJECT_KEYS || budget.remainingChars <= 24) break;
    addEntry(key);
  }
  for (const key of keys) {
    if (addedKeys >= MAX_COMPACT_OBJECT_KEYS || budget.remainingChars <= 24) break;
    if (!HIGH_SIGNAL_KEYS.includes(key)) addEntry(key);
  }

  return addedKeys > 0 ? out : undefined;
}

/**
 * Produces a bounded, storage-safe clone of a provider built-in tool's `input` or `output` payload.
 * Strips opaque encrypted/signature blobs, omits empty objects/arrays, and enforces depth and
 * character budgets so neutral history and transcripts remain compact.
 */
export function compactProviderToolValue(value: JsonValue | undefined): JsonValue | undefined {
  if (value === undefined) {
    return undefined;
  }
  return compactValueInternal(value, 0, { remainingChars: MAX_COMPACT_TOTAL_CHARS });
}

function countCompactedArrayItems(items: readonly JsonValue[]): number {
  const { baseLength, omitted } = parseTrailingMoreItems(items);
  return baseLength + omitted;
}

function formatCompactJsonSnippet(value: JsonValue, maxChars: number): string {
  if (typeof value === "string") {
    return truncateText(sanitizeReplayInlineText(value), maxChars);
  }
  const compacted = compactProviderToolValue(value);
  if (compacted === undefined) {
    return "";
  }
  const raw = JSON.stringify(compacted);
  return truncateText(sanitizeReplayInlineText(raw), maxChars);
}

function formatActionSummary(output: JsonObject): string | undefined {
  const action = output.action;
  if (!isJsonObject(action)) {
    return undefined;
  }

  const actionType =
    typeof action.type === "string" && action.type.trim().length > 0
      ? sanitizeReplayInlineText(action.type)
      : "action";

  const segments: string[] = [actionType];

  const queries: string[] = [];
  let omittedQueries = 0;
  if (Array.isArray(action.queries)) {
    const { baseLength, omitted } = parseTrailingMoreItems(action.queries);
    omittedQueries = omitted;
    for (let i = 0; i < baseLength; i += 1) {
      const q = action.queries[i];
      if (typeof q === "string" && q.trim().length > 0) {
        const clean = sanitizeReplayInlineText(q);
        if (clean.length > 0 && !queries.includes(clean)) {
          queries.push(clean);
        }
      }
    }
  }
  if (queries.length === 0 && typeof action.query === "string" && action.query.trim().length > 0) {
    const clean = sanitizeReplayInlineText(action.query);
    if (clean.length > 0) {
      queries.push(clean);
    }
  }
  if (queries.length > 0) {
    const formattedQueries = queries
      .slice(0, 4)
      .map((q) => JSON.stringify(truncateText(q, 140)))
      .join("; ");
    const remainingQueries = Math.max(0, queries.length - 4) + omittedQueries;
    const suffix = remainingQueries > 0 ? ` (+${remainingQueries} more)` : "";
    segments.push(`${formattedQueries}${suffix}`);
  }

  if (typeof action.url === "string" && action.url.trim().length > 0) {
    segments.push(truncateText(sanitizeReplayInlineText(action.url), 180));
  }

  const extras: string[] = [];
  if (typeof action.pattern === "string" && action.pattern.trim().length > 0) {
    extras.push(
      `pattern: ${JSON.stringify(truncateText(sanitizeReplayInlineText(action.pattern), 80))}`,
    );
  }

  const sourcesArray = Array.isArray(output.sources)
    ? output.sources
    : Array.isArray(action.sources)
      ? action.sources
      : undefined;
  if (sourcesArray && sourcesArray.length > 0) {
    const count = countCompactedArrayItems(sourcesArray);
    extras.push(`${count} ${count === 1 ? "source" : "sources"}`);
  }

  if (segments.length === 1 && extras.length === 0) {
    const rest: JsonObject = {};
    for (const [k, v] of Object.entries(action)) {
      if (k !== "type" && v !== undefined) {
        rest[k] = v;
      }
    }
    if (Object.keys(rest).length > 0) {
      const snippet = formatCompactJsonSnippet(rest, MAX_REPLAY_FIELD_CHARS);
      if (snippet.length > 0) {
        segments.push(snippet);
      }
    }
  }

  if (extras.length > 0) {
    segments.push(`(${extras.join(", ")})`);
  }

  return segments.join(" ");
}

function formatSingleProviderToolLine(part: ProviderToolPart): string {
  const name = sanitizeReplayInlineText(part.name) || "provider_tool";
  const prefix = `- ${name} [${part.status}]`;

  const details: string[] = [];
  const pushSnippetDetail = (label: string, value: JsonValue | undefined): void => {
    if (value === undefined) {
      return;
    }
    const snippet = formatCompactJsonSnippet(value, MAX_REPLAY_FIELD_CHARS);
    if (snippet.length > 0) {
      details.push(`${label}: ${snippet}`);
    }
  };

  if (part.status === "error") {
    pushSnippetDetail("input", part.input);
    pushSnippetDetail("error", part.output);
  } else {
    const actionSummary = isJsonObject(part.output) ? formatActionSummary(part.output) : undefined;
    if (actionSummary) {
      details.push(actionSummary);
    } else {
      pushSnippetDetail("input", part.input);
      if (part.output !== undefined) {
        if (Array.isArray(part.output)) {
          const count = countCompactedArrayItems(part.output);
          details.push(`output: ${count} ${count === 1 ? "item" : "items"}`);
        } else {
          pushSnippetDetail("output", part.output);
        }
      }
    }
  }

  if (details.length === 0) {
    return truncateText(prefix, MAX_REPLAY_LINE_CHARS);
  }
  return truncateText(`${prefix}: ${details.join("; ")}`, MAX_REPLAY_LINE_CHARS);
}

/**
 * Formats recorded provider built-in tool executions from an assistant turn into a concise,
 * model-visible `<provider_tool_history>` note for stateless or cross-provider history replay.
 */
export function formatProviderToolReplayText(
  parts: readonly ProviderToolPart[],
): string | undefined {
  if (parts.length === 0) {
    return undefined;
  }

  const lines: string[] = [];
  let charCount =
    PROVIDER_TOOL_HISTORY_OPEN_TAG.length + PROVIDER_TOOL_HISTORY_CLOSE_TAG.length + 2;

  for (let i = 0; i < parts.length; i += 1) {
    const line = formatSingleProviderToolLine(parts[i]!);
    const remainingAfter = parts.length - i - 1;
    const reserveForOverflow = remainingAfter > 0 ? 40 : 0;
    if (
      lines.length > 0 &&
      charCount + line.length + 1 + reserveForOverflow > MAX_REPLAY_BLOCK_CHARS
    ) {
      lines.push(`- ... (+${parts.length - i} more calls)`);
      break;
    }
    lines.push(line);
    charCount += line.length + 1;
  }

  return `${PROVIDER_TOOL_HISTORY_OPEN_TAG}\n${lines.join("\n")}\n${PROVIDER_TOOL_HISTORY_CLOSE_TAG}`;
}
