import type { CodeModeExecutionError, CodeModeLogEntry, CodeModeToolCallRecord } from "./types.js";

export const DEFAULT_CODE_MODE_BASE_OUTPUT_BYTES = 32 * 1024;
export const DEFAULT_CODE_MODE_PER_TOOL_CALL_OUTPUT_BYTES = 8 * 1024;
export const DEFAULT_CODE_MODE_MAX_OUTPUT_BYTES_CAP = 96 * 1024;

const RESERVED_METADATA_BYTES = 4 * 1024;
const MIN_KEY_PREVIEW_BYTES = 128;

export const CODE_MODE_ARCHIVE_READ_GUIDANCE =
  "Use tools.read_file({ path, offset, limit }) inside execute only when you need omitted details.";

export function computeCodeModeOutputBudgetBytes(
  toolCallCount: number,
  options?: {
    baseBytes?: number;
    perAdditionalToolBytes?: number;
    maxCapBytes?: number;
  },
): number {
  const base = Math.max(options?.baseBytes ?? DEFAULT_CODE_MODE_BASE_OUTPUT_BYTES, 1024);
  const step = Math.max(
    options?.perAdditionalToolBytes ?? DEFAULT_CODE_MODE_PER_TOOL_CALL_OUTPUT_BYTES,
    0,
  );
  const cap = Math.max(options?.maxCapBytes ?? DEFAULT_CODE_MODE_MAX_OUTPUT_BYTES_CAP, base);
  const extraTools = Math.max(Math.floor(toolCallCount) - 1, 0);
  return Math.min(cap, base + extraTools * step);
}

export interface FormatExecutionOutputInput {
  ok: boolean;
  hasValue: boolean;
  value?: unknown;
  error?: CodeModeExecutionError;
  logs: readonly CodeModeLogEntry[];
  warnings: readonly string[];
  toolCalls: readonly CodeModeToolCallRecord[];
  maxOutputBytes?: number;
  archivePath?: string;
}

export interface FormatExecutionOutputResult {
  formattedText: string;
  fullFormattedText: string;
  truncated: boolean;
}

export interface PreparedExecutionOutput {
  readonly fullFormattedText: string;
  readonly truncated: boolean;
  render(archivePath?: string): FormatExecutionOutputResult;
}

export function prepareCodeModeExecutionOutput(
  input: Omit<FormatExecutionOutputInput, "archivePath">,
): PreparedExecutionOutput {
  const maxBytes = Math.max(
    input.maxOutputBytes ?? computeCodeModeOutputBudgetBytes(input.toolCalls.length),
    1024,
  );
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
    const heading = err ? `${err.name}${loc}: ${err.message}` : "Script execution failed.";
    primarySections.push(heading);
  }

  let consoleSection: string | undefined;
  if (input.logs.length > 0) {
    const logLines = input.logs.map((entry) =>
      entry.level === "log" ? entry.text : `[${entry.level}] ${entry.text}`,
    );
    consoleSection = ["[console]", ...logLines].join("\n");
    primarySections.push(consoleSection);
  }

  const rawPrimary = primarySections.join("\n\n");
  const fullFormattedText = [rawPrimary, tailBlock].filter(Boolean).join("\n\n");
  const rawPrimaryBytes = Buffer.byteLength(rawPrimary, "utf8");
  const primaryTruncated = rawPrimaryBytes > primaryBudget;
  const tailTruncated =
    !primaryTruncated &&
    tailBlock.length > 0 &&
    tailBytes > Math.max(RESERVED_METADATA_BYTES, maxBytes - rawPrimaryBytes);

  return {
    fullFormattedText,
    truncated: primaryTruncated || tailTruncated,
    render(archivePath?: string): FormatExecutionOutputResult {
      let primaryText: string;
      let truncated = false;

      if (!primaryTruncated) {
        primaryText = rawPrimary;
      } else {
        truncated = true;
        const archiveNotice = formatArchiveNotice(archivePath);
        const noticeReserve = archiveNotice ? Buffer.byteLength(archiveNotice, "utf8") + 2 : 0;
        const contentBudget = Math.max(primaryBudget - noticeReserve, 256);

        if (
          input.ok &&
          input.hasValue &&
          isPlainObject(input.value) &&
          Object.keys(input.value).length > 0
        ) {
          primaryText = formatTruncatedPlainObjectOutput(
            input.value,
            consoleSection,
            contentBudget,
          );
        } else {
          primaryText = truncateUtf8(rawPrimary, contentBudget).text;
        }

        if (archiveNotice) {
          primaryText = `${primaryText}\n\n${archiveNotice}`;
        }
      }

      const sections = [primaryText];
      if (tailBlock) {
        const primaryBytes = primaryTruncated
          ? Buffer.byteLength(primaryText, "utf8")
          : rawPrimaryBytes;
        const boundedTail = truncateUtf8(
          tailBlock,
          Math.max(RESERVED_METADATA_BYTES, maxBytes - primaryBytes),
        );
        sections.push(boundedTail.text);
        if (boundedTail.truncated) {
          truncated = true;
        }
      }

      return {
        formattedText: sections.filter(Boolean).join("\n\n"),
        fullFormattedText,
        truncated,
      };
    },
  };
}

export function formatCodeModeExecutionOutput(
  input: FormatExecutionOutputInput,
): FormatExecutionOutputResult {
  return prepareCodeModeExecutionOutput(input).render(input.archivePath);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasMultilineStringField(record: Record<string, unknown>): boolean {
  return Object.values(record).some((entry) => typeof entry === "string" && entry.includes("\n"));
}

function formatFieldValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value === undefined) {
    return "undefined";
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

function formatSectionedObject(record: Record<string, unknown>): string {
  const entries = Object.entries(record);
  if (entries.length === 0) {
    return "{}";
  }
  return entries.map(([key, value]) => `=== ${key} ===\n${formatFieldValue(value)}`).join("\n\n");
}

function formatPrimaryValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (isPlainObject(value) && hasMultilineStringField(value)) {
    return formatSectionedObject(value);
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function formatArchiveNotice(archivePath: string | undefined): string {
  const trimmed = archivePath?.trim();
  if (!trimmed) {
    return "";
  }
  return `Full output archived at: ${trimmed}\n${CODE_MODE_ARCHIVE_READ_GUIDANCE}`;
}

function formatTruncatedPlainObjectOutput(
  record: Record<string, unknown>,
  consoleSection: string | undefined,
  totalBudget: number,
): string {
  let consoleRendered: string | undefined;
  let objectBudget = totalBudget;

  if (consoleSection) {
    const consoleFullBytes = Buffer.byteLength(consoleSection, "utf8");
    const maxConsoleBudget = Math.max(Math.floor(totalBudget * 0.25), 256);
    const consoleBudget = Math.min(consoleFullBytes, maxConsoleBudget);
    consoleRendered = truncateUtf8(consoleSection, consoleBudget).text;
    objectBudget = Math.max(totalBudget - Buffer.byteLength(consoleRendered, "utf8") - 2, 256);
  }

  const allEntries = Object.entries(record).map(([key, value]) => {
    const header = `=== ${key} ===\n`;
    const body = formatFieldValue(value);
    return {
      key,
      header,
      body,
      headerBytes: Buffer.byteLength(header, "utf8"),
      bodyBytes: Buffer.byteLength(body, "utf8"),
    };
  });

  // Determine how many top-level keys can fit with at least a minimal preview each.
  const kept: typeof allEntries = [];
  const omittedKeys: string[] = [];
  let minOverheadUsed = 0;

  for (let i = 0; i < allEntries.length; i += 1) {
    const entry = allEntries[i]!;
    const sepBytes = kept.length > 0 ? 2 : 0;
    const minEntryBytes = entry.headerBytes + Math.min(entry.bodyBytes, MIN_KEY_PREVIEW_BYTES);
    const remainingCountAfter = allEntries.length - (i + 1);
    const omittedNoticeReserve = remainingCountAfter > 0 ? 192 : 0;
    if (
      kept.length > 0 &&
      minOverheadUsed + sepBytes + minEntryBytes + omittedNoticeReserve > objectBudget
    ) {
      for (let j = i; j < allEntries.length; j += 1) {
        omittedKeys.push(allEntries[j]!.key);
      }
      break;
    }
    minOverheadUsed += sepBytes + minEntryBytes;
    kept.push(entry);
  }

  let omittedNotice = "";
  if (omittedKeys.length > 0) {
    const previewKeys = omittedKeys.slice(0, 20).join(", ");
    const suffix = omittedKeys.length > 20 ? `, … (+${omittedKeys.length - 20} more)` : "";
    omittedNotice = `[omitted keys (${omittedKeys.length}): ${previewKeys}${suffix}]`;
  }

  const omittedNoticeBytes = omittedNotice ? Buffer.byteLength(omittedNotice, "utf8") + 2 : 0;
  const fixedHeaderAndSepBytes =
    kept.reduce((sum, entry) => sum + entry.headerBytes, 0) +
    Math.max(kept.length - 1, 0) * 2 +
    omittedNoticeBytes;
  const totalBodyBudget = Math.max(objectBudget - fixedHeaderAndSepBytes, kept.length * 32);

  // Water-filling fair allocation: short fields keep 100% of their content,
  // and unused budget rolls over to larger fields.
  const sortedIndices = kept
    .map((entry, index) => ({ index, bodyBytes: entry.bodyBytes }))
    .sort((left, right) => left.bodyBytes - right.bodyBytes);

  const allocated = Array.from<number>({ length: kept.length }).fill(0);
  let remainingBudget = totalBodyBudget;
  let remainingCount = kept.length;

  for (const item of sortedIndices) {
    const fairShare = Math.floor(remainingBudget / Math.max(remainingCount, 1));
    const grant = Math.min(item.bodyBytes, Math.max(fairShare, 32));
    allocated[item.index] = grant;
    remainingBudget = Math.max(remainingBudget - grant, 0);
    remainingCount -= 1;
  }

  const renderedSections = kept.map((entry, index) => {
    const budget = allocated[index] ?? entry.bodyBytes;
    if (entry.bodyBytes <= budget) {
      return `${entry.header}${entry.body}`;
    }
    const truncatedBody = truncateUtf8(entry.body, budget, entry.key).text;
    return `${entry.header}${truncatedBody}`;
  });

  if (omittedNotice) {
    renderedSections.push(omittedNotice);
  }
  if (consoleRendered) {
    renderedSections.push(consoleRendered);
  }

  return renderedSections.join("\n\n");
}

function truncateInline(text: string, maxChars: number): string {
  const single = text.replace(/\s+/gu, " ").trim();
  if (single.length <= maxChars) {
    return single;
  }
  return `${single.slice(0, Math.max(maxChars - 1, 1))}…`;
}

function truncateUtf8(
  text: string,
  maxBytes: number,
  keyLabel?: string,
): { text: string; truncated: boolean } {
  const totalBytes = Buffer.byteLength(text, "utf8");
  if (totalBytes <= maxBytes) {
    return { text, truncated: false };
  }

  const labelSuffix = keyLabel ? ` of ${JSON.stringify(keyLabel)}` : "";
  const notice = `\n… [output truncated${labelSuffix}: ${totalBytes} bytes > ${maxBytes} bytes limit]`;
  const targetBytes = Math.max(maxBytes - Buffer.byteLength(notice, "utf8"), 64);
  const headBudget = Math.floor((targetBytes * 2) / 3);
  const tailBudget = Math.max(targetBytes - headBudget, 0);

  // Each UTF-16 code unit encodes to at least 1 UTF-8 byte (surrogate pairs encode to 4 bytes
  // for 2 code units), so slicing a bounded UTF-16 window avoids copying multi-MB strings into
  // a full Buffer while producing identical head/tail slices.
  let headWindowEnd = Math.min(text.length, headBudget + 2);
  if (headWindowEnd < text.length && isHighSurrogate(text.charCodeAt(headWindowEnd - 1))) {
    headWindowEnd += 1;
  }
  const head = sliceUtf8Prefix(Buffer.from(text.slice(0, headWindowEnd), "utf8"), headBudget);

  let tail = "";
  if (tailBudget > 0) {
    let tailWindowStart = Math.max(0, text.length - tailBudget - 2);
    if (tailWindowStart > 0 && isLowSurrogate(text.charCodeAt(tailWindowStart))) {
      tailWindowStart -= 1;
    }
    tail = sliceUtf8Suffix(Buffer.from(text.slice(tailWindowStart), "utf8"), tailBudget);
  }
  const omitted = Math.max(
    totalBytes - Buffer.byteLength(head, "utf8") - Buffer.byteLength(tail, "utf8"),
    0,
  );

  return {
    text: tail
      ? `${head}\n… [truncated ${omitted} bytes${labelSuffix}] …\n${tail}`
      : `${head}${notice}`,
    truncated: true,
  };
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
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
