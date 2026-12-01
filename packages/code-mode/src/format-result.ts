import type { CodeModeExecutionError, CodeModeLogEntry, CodeModeToolCallRecord } from "./types.js";

const DEFAULT_MAX_OUTPUT_BYTES = 32 * 1024;
const RESERVED_METADATA_BYTES = 4 * 1024;

export interface FormatExecutionOutputInput {
  ok: boolean;
  hasValue: boolean;
  value?: unknown;
  error?: CodeModeExecutionError;
  logs: readonly CodeModeLogEntry[];
  warnings: readonly string[];
  toolCalls: readonly CodeModeToolCallRecord[];
  maxOutputBytes?: number;
}

export function formatCodeModeExecutionOutput(input: FormatExecutionOutputInput): {
  formattedText: string;
  truncated: boolean;
} {
  const maxBytes = Math.max(input.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES, 1024);
  const tailSections: string[] = [];

  if (!input.ok && input.toolCalls.length > 0) {
    const receiptLines = [
      "Tool calls made before failure (not undone):",
      ...input.toolCalls.map((call) => {
        const suffix = call.errorMessage ? `: ${truncateInline(call.errorMessage, 160)}` : "";
        return `- ${call.jsPath} (${call.status}, ${call.durationMs}ms)${suffix}`;
      }),
    ];
    tailSections.push(receiptLines.join("\n"));
  }

  if (input.warnings.length > 0) {
    tailSections.push(
      ["[warnings]", ...input.warnings.map((warning) => `- ${warning}`)].join("\n"),
    );
  }

  const tailBlock = tailSections.join("\n\n");
  const tailBytes = Buffer.byteLength(tailBlock, "utf8");
  const primaryBudget = Math.max(
    maxBytes - Math.min(tailBytes, RESERVED_METADATA_BYTES) - 128,
    512,
  );

  const primarySections: string[] = [];

  if (input.ok) {
    if (input.hasValue) {
      primarySections.push(formatPrimaryValue(input.value));
    } else if (input.logs.length === 0) {
      primarySections.push("(no return value)");
    }
  } else {
    const err = input.error;
    const loc =
      err?.line !== undefined ? ` (line ${err.line}${err.column ? `:${err.column}` : ""})` : "";
    const heading = err ? `${err.name}${loc}: ${err.message}` : "Code Mode execution failed.";
    primarySections.push(heading);
  }

  if (input.logs.length > 0) {
    const logLines = input.logs.map((entry) =>
      entry.level === "log" ? entry.text : `[${entry.level}] ${entry.text}`,
    );
    primarySections.push(["[console]", ...logLines].join("\n"));
  }

  const rawPrimary = primarySections.join("\n\n");
  const primaryResult = truncateUtf8(rawPrimary, primaryBudget);
  const sections = [primaryResult.text];
  if (tailBlock) {
    sections.push(
      truncateUtf8(
        tailBlock,
        Math.max(RESERVED_METADATA_BYTES, maxBytes - Buffer.byteLength(primaryResult.text, "utf8")),
      ).text,
    );
  }

  return {
    formattedText: sections.filter(Boolean).join("\n\n"),
    truncated: primaryResult.truncated,
  };
}

function formatPrimaryValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function truncateInline(text: string, maxChars: number): string {
  const single = text.replace(/\s+/gu, " ").trim();
  if (single.length <= maxChars) {
    return single;
  }
  return `${single.slice(0, Math.max(maxChars - 1, 1))}…`;
}

function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const totalBytes = Buffer.byteLength(text, "utf8");
  if (totalBytes <= maxBytes) {
    return { text, truncated: false };
  }

  const notice = `\n… [output truncated: ${totalBytes} bytes > ${maxBytes} bytes limit]`;
  const targetBytes = Math.max(maxBytes - Buffer.byteLength(notice, "utf8"), 128);
  const headBudget = Math.floor((targetBytes * 2) / 3);
  const tailBudget = Math.max(targetBytes - headBudget, 0);

  const buf = Buffer.from(text, "utf8");
  const head = sliceUtf8Prefix(buf, headBudget);
  const tail = tailBudget > 0 ? sliceUtf8Suffix(buf, tailBudget) : "";
  const omitted = Math.max(
    totalBytes - Buffer.byteLength(head, "utf8") - Buffer.byteLength(tail, "utf8"),
    0,
  );

  return {
    text: tail ? `${head}\n… [truncated ${omitted} bytes] …\n${tail}` : `${head}${notice}`,
    truncated: true,
  };
}

function sliceUtf8Prefix(buf: Buffer, maxBytes: number): string {
  let end = Math.min(buf.length, maxBytes);
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  return buf.subarray(0, end).toString("utf8");
}

function sliceUtf8Suffix(buf: Buffer, maxBytes: number): string {
  let start = Math.max(0, buf.length - maxBytes);
  while (start < buf.length && (buf[start]! & 0xc0) === 0x80) {
    start += 1;
  }
  return buf.subarray(start).toString("utf8");
}
