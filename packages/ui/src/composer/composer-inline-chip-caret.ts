import type { RichSegment, SegmentCaret } from "./composer-segment-model.js";
import { mergeAdjacentTextSegments } from "./composer-segment-model.js";

export function isCaretAtInlineChipRemovalPoint(segs: RichSegment[], caret: SegmentCaret): boolean {
  const prev = segs[caret.segmentIndex - 1];
  return caret.offset === 0 && prev !== undefined && prev.kind !== "text";
}

/** Backspace removes only the preceding chip. All surrounding whitespace belongs to the user. */
export function removeInlineChipAtRemovalPoint(
  segs: RichSegment[],
  caret: SegmentCaret,
): { segments: RichSegment[]; caret: SegmentCaret } | null {
  const merged = mergeAdjacentTextSegments(segs);
  if (!isCaretAtInlineChipRemovalPoint(merged, caret)) {
    return null;
  }
  const chipIndex = caret.segmentIndex - 1;
  const prev = merged[chipIndex - 1];
  merged.splice(chipIndex, 1);
  return {
    segments: mergeAdjacentTextSegments(merged),
    caret:
      prev?.kind === "text"
        ? { segmentIndex: chipIndex - 1, offset: prev.value.length }
        : { segmentIndex: chipIndex, offset: 0 },
  };
}
