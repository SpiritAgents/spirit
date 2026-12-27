import { normalizeWorkspaceEntryRel } from "@/lib/workspace-entry-path-sync";
import type {
  WorkspaceContentSearchMatch,
  WorkspaceContentSearchSubmatch,
} from "@spiritagent/api/types";

export type WorkspaceFileSearchGroup = {
  relativePath: string;
  matches: WorkspaceContentSearchMatch[];
};

export function groupWorkspaceSearchMatches(
  matches: readonly WorkspaceContentSearchMatch[],
): WorkspaceFileSearchGroup[] {
  const byPath = new Map<string, WorkspaceContentSearchMatch[]>();
  for (const match of matches) {
    const key = normalizeWorkspaceEntryRel(match.relativePath);
    const bucket = byPath.get(key);
    if (bucket) {
      bucket.push(match);
    } else {
      byPath.set(key, [match]);
    }
  }
  return [...byPath.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([relativePath, fileMatches]) => ({
      relativePath,
      matches: fileMatches.sort((a, b) => a.lineNumber - b.lineNumber),
    }));
}

export type HighlightSegment = {
  text: string;
  highlighted: boolean;
};

type CodeUnitRange = { start: number; end: number };

/** ripgrep reports UTF-8 bytes, while JS strings and Monaco use UTF-16 code units. */
function byteOffsetReader(text: string) {
  let bytes = 0;
  let index = 0;
  return (offset: number) => {
    while (bytes < offset && index < text.length) {
      const point = text.codePointAt(index)!;
      bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
      index += point < 0x10000 ? 1 : 2;
    }
    return index;
  };
}

export function ripgrepUtf8ByteOffsetToCodeUnitIndex(text: string, byteOffset: number): number {
  return byteOffsetReader(text)(byteOffset);
}

export function ripgrepSubmatchesToCodeUnitRanges(
  text: string,
  matches: readonly WorkspaceContentSearchSubmatch[],
): CodeUnitRange[] {
  const read = byteOffsetReader(text);
  // ripgrep emits disjoint matches in order. For other callers, order the endpoints
  // rather than rescanning prefixes or changing the order of the returned matches.
  if (matches.every(({ start, end }, i) => start <= end && (!i || matches[i - 1]!.end <= start))) {
    return matches.map(({ start, end }) => ({ start: read(start), end: read(end) }));
  }
  const offsets = matches.flatMap(({ start, end }) => [start, end]).sort((a, b) => a - b);
  const indices = new Map<number, number>();
  for (const offset of offsets) indices.set(offset, read(offset));
  return matches.map(({ start, end }) => ({ start: indices.get(start)!, end: indices.get(end)! }));
}

function splitsSurrogatePair(text: string, index: number): boolean {
  return (text.codePointAt(index - 1) ?? 0) > 0xffff;
}

export function truncateSearchLinePreview(
  lineText: string,
  submatches: readonly WorkspaceContentSearchSubmatch[],
  maxLength = 72,
): HighlightSegment[] {
  const ranges = ripgrepSubmatchesToCodeUnitRanges(lineText, submatches);
  ranges.sort((a, b) => a.start - b.start);
  const first = ranges.find(({ start, end }) => end > start);
  let start = lineText.length > maxLength ? Math.max(0, (first?.start ?? 0) - 20) : 0;
  if (splitsSurrogatePair(lineText, start)) start--;
  let end = Math.min(lineText.length, start + maxLength);
  if (splitsSurrogatePair(lineText, end)) end--;

  const segments: HighlightSegment[] = [];
  let cursor = start;
  for (const range of ranges) {
    if (range.start >= end) break;
    const left = Math.max(cursor, range.start);
    const right = Math.min(end, range.end);
    if (right <= left) continue;
    if (left > cursor) {
      segments.push({ text: lineText.slice(cursor, left), highlighted: false });
    }
    segments.push({ text: lineText.slice(left, right), highlighted: true });
    cursor = right;
  }
  if (cursor < end || !segments.length) {
    segments.push({ text: lineText.slice(cursor, end), highlighted: false });
  }
  if (start > 0) segments[0]!.text = "…" + segments[0]!.text;
  if (end < lineText.length) {
    const last = segments[segments.length - 1]!;
    if (last.highlighted) segments.push({ text: "…", highlighted: false });
    else last.text += "…";
  }
  return segments;
}
