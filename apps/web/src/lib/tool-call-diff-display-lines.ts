import type { DiffDisplayLine } from "@spiritagent/ui/rendering/diff-display-lines";

export function resolveToolCallDisplayLines(
  lines: DiffDisplayLine[],
  debouncedLines: DiffDisplayLine[],
  followTail: boolean,
): DiffDisplayLine[] {
  if (!followTail) {
    return lines;
  }
  if (lines.length === 0) {
    return [];
  }
  return debouncedLines.length === 0 ? lines : debouncedLines;
}
