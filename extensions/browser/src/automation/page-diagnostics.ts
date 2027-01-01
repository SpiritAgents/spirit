import type { CdpRemoteObject } from "./cdp.js";

export type ConsoleLevel = "debug" | "info" | "warning" | "error";

export interface ConsoleEntry {
  id: string;
  timestampMs: number;
  level: ConsoleLevel;
  text: string;
  textTruncated: boolean;
  source?: { url: string; line: number; column: number };
}

export interface NetworkEntry {
  id: string;
  method: string;
  url: string;
  resourceType?: string;
  startedAtMs: number;
  durationMs?: number;
  status?: number;
  statusText?: string;
  mimeType?: string;
  /** Transport failure text; HTTP 4xx/5xx responses are completed, not failed. */
  failure?: string;
  state: "pending" | "completed" | "failed";
  encodedBytes?: number;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  hasPostData?: boolean;
}

const LEVEL_RANK: Record<ConsoleLevel, number> = { debug: 0, info: 1, warning: 2, error: 3 };
export const MAX_CONSOLE_ENTRIES = 1000;
export const MAX_NETWORK_ENTRIES = 500;
const MAX_CONSOLE_TEXT_CHARS = 10_000;

export function consoleLevelAtLeast(level: ConsoleLevel, minimum: ConsoleLevel): boolean {
  return LEVEL_RANK[level] >= LEVEL_RANK[minimum];
}

export function consoleLevelFromApiType(type: string): ConsoleLevel {
  switch (type) {
    case "error":
    case "assert":
      return "error";
    case "warning":
      return "warning";
    case "debug":
    case "trace":
      return "debug";
    default:
      return "info";
  }
}

export function consoleLevelFromLogEntry(level: string): ConsoleLevel {
  switch (level) {
    case "error":
      return "error";
    case "warning":
      return "warning";
    case "verbose":
      return "debug";
    default:
      return "info";
  }
}

export function formatRemoteObject(object: CdpRemoteObject): string {
  if (object.unserializableValue !== undefined) return object.unserializableValue;
  if (object.type === "string") return String(object.value ?? "");
  if (object.type === "undefined") return "undefined";
  if (object.value !== undefined) {
    try {
      return JSON.stringify(object.value);
    } catch {
      return String(object.value);
    }
  }
  return object.description ?? object.type;
}

/** Format only the part of a console call that can appear in the log. */
export function formatConsoleArguments(args: readonly CdpRemoteObject[]): {
  text: string;
  truncated: boolean;
} {
  const parts: string[] = [];
  let remaining = MAX_CONSOLE_TEXT_CHARS;
  for (const arg of args) {
    if (remaining < 0) {
      parts.push("");
      break;
    }
    const value = formatRemoteObject(arg);
    if (value.length > remaining) {
      // One trailing separator lets clipConsoleText detect overflow. Joining it with
      // the prefix also avoids retaining the backing string of a single large argument.
      parts.push(value.slice(0, remaining), "");
      break;
    }
    parts.push(value);
    remaining -= value.length + 1; // Reserve the separator before the next argument.
  }
  return clipConsoleText(parts.join(" "));
}

export function clipConsoleText(text: string): { text: string; truncated: boolean } {
  return text.length > MAX_CONSOLE_TEXT_CHARS
    ? { text: `${text.slice(0, MAX_CONSOLE_TEXT_CHARS)}…`, truncated: true }
    : { text, truncated: false };
}

export function headersRecord(value: unknown): Record<string, string> | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([name, headerValue]) => [
      name,
      String(headerValue),
    ]),
  );
}

/** Insertion-ordered buffer that drops the oldest entries beyond its capacity. */
export class BoundedLog<T extends { id: string }> {
  private readonly entries = new Map<string, T>();
  dropped = 0;

  constructor(private readonly capacity: number) {}

  /** Updates keep the entry's original position. */
  upsert(entry: T): void {
    this.entries.set(entry.id, entry);
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.delete(oldest);
      this.dropped += 1;
    }
  }

  get(id: string): T | undefined {
    return this.entries.get(id);
  }

  values(): T[] {
    return [...this.entries.values()];
  }

  clear(): void {
    this.entries.clear();
    this.dropped = 0;
  }
}
