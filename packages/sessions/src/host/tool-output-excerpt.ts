import {
  parseShellToolResult,
  serializeShellToolResult,
} from "@spiritagent/agent-core/shell-tool-result";

/** Upper bound for `ToolBlockSnapshot.outputExcerpt`, measured in UTF-8 bytes. */
export const MAX_TOOL_OUTPUT_EXCERPT_BYTES = 64 * 1024;

const HEAD_BYTES = 16 * 1024;
const OMISSION_MARKER_PATTERN = /\n\n\[… (\d+) bytes omitted …\]\n\n/u;
// Room for the marker with a 16-digit byte count.
const OMISSION_MARKER_RESERVE_BYTES = 48;

function omissionMarker(omittedBytes: number): string {
  return `\n\n[… ${omittedBytes} bytes omitted …]\n\n`;
}

function exceedsBudget(text: string, budgetBytes: number): boolean {
  // A UTF-16 code unit encodes to at most three UTF-8 bytes.
  if (text.length * 3 <= budgetBytes) {
    return false;
  }
  return Buffer.byteLength(text, "utf8") > budgetBytes;
}

function isContinuationByte(byte: number | undefined): boolean {
  return byte !== undefined && (byte & 0xc0) === 0x80;
}

function headWithinBytes(bytes: Buffer, maxBytes: number): Buffer {
  let end = Math.min(maxBytes, bytes.length);
  while (end > 0 && isContinuationByte(bytes[end])) {
    end -= 1;
  }
  return bytes.subarray(0, end);
}

function tailWithinBytes(bytes: Buffer, maxBytes: number): Buffer {
  let start = Math.max(0, bytes.length - maxBytes);
  while (start < bytes.length && isContinuationByte(bytes[start])) {
    start += 1;
  }
  return bytes.subarray(start);
}

function boundPlainText(text: string, budgetBytes: number): string {
  if (!exceedsBudget(text, budgetBytes)) {
    return text;
  }
  // A previously bounded excerpt keeps growing while output streams in: drop the old marker
  // and carry its count forward so the marker never nests.
  const previous = OMISSION_MARKER_PATTERN.exec(text);
  const previouslyOmitted = previous ? Number(previous[1]) : 0;
  const headSource = Buffer.from(previous ? text.slice(0, previous.index) : text, "utf8");
  const tailSource = previous
    ? Buffer.from(text.slice(previous.index + previous[0].length), "utf8")
    : headSource;

  const headBudget = Math.min(HEAD_BYTES, Math.floor(budgetBytes / 4));
  const head = headWithinBytes(headSource, headBudget);
  const tailBudget = Math.max(0, budgetBytes - head.length - OMISSION_MARKER_RESERVE_BYTES);
  const tailFloor = previous ? 0 : head.length;
  const tail = tailWithinBytes(tailSource.subarray(tailFloor), tailBudget);
  const omitted =
    previouslyOmitted +
    (previous
      ? headSource.length - head.length + tailSource.length - tail.length
      : headSource.length - head.length - tail.length);
  return `${head.toString("utf8")}${omissionMarker(omitted)}${tail.toString("utf8")}`;
}

/**
 * Keeps a tool output excerpt within {@link MAX_TOOL_OUTPUT_EXCERPT_BYTES}: the head and tail
 * survive and the middle is replaced by an omission marker. Shell results stay a parseable
 * shell-result payload; only their `output` field is shortened.
 */
export function boundToolOutputExcerpt(text: string): string {
  if (!exceedsBudget(text, MAX_TOOL_OUTPUT_EXCERPT_BYTES)) {
    return text;
  }
  const shell = parseShellToolResult(text);
  if (shell) {
    const envelopeBytes = Buffer.byteLength(
      serializeShellToolResult({ ...shell, output: "", truncated: true }),
      "utf8",
    );
    // JSON escaping can double the size of the output field, so shrink until the payload fits.
    for (
      let budget = MAX_TOOL_OUTPUT_EXCERPT_BYTES - envelopeBytes;
      budget > OMISSION_MARKER_RESERVE_BYTES * 2;
      budget = Math.floor(budget / 2)
    ) {
      const bounded = serializeShellToolResult({
        ...shell,
        output: boundPlainText(shell.output, budget),
        truncated: true,
      });
      if (!exceedsBudget(bounded, MAX_TOOL_OUTPUT_EXCERPT_BYTES)) {
        return bounded;
      }
    }
  }
  return boundPlainText(text, MAX_TOOL_OUTPUT_EXCERPT_BYTES);
}
