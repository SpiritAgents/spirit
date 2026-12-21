import type { RichSegment } from "./composer-segment-model.js";

/** Ratio above a single line height that unambiguously indicates >= 2 visual lines. */
export const ADAPTIVE_PILL_MULTILINE_HEIGHT_RATIO = 1.55;

/** Hysteresis buffer (px) to prevent oscillation at the single-line <-> multi-line width boundary. */
export const ADAPTIVE_PILL_HYSTERESIS_PX = 12;

/** Horizontal padding inside the compact single-line ContentEditable (`pl-1 pr-1.5` = 4px + 6px). */
export const ADAPTIVE_PILL_EDITOR_HORIZONTAL_PADDING_PX = 10;

export type AdaptivePillDomMetrics = {
  /** True when the rendered editor currently spans more than one visual line or overflows horizontally. */
  editorMultiline: boolean;
  /** Intrinsic rendered width (px) of the single-line inline content when currently on 1 line; null when unavailable. */
  singleLineContentWidthPx: number | null;
};

export function hasExplicitMultilineSegments(segments: readonly RichSegment[]): boolean {
  return segments.some((segment) => segment.kind === "text" && segment.value.includes("\n"));
}

export function hasAnyVisibleComposerSegment(segments: readonly RichSegment[]): boolean {
  return segments.some((segment) => segment.kind !== "text" || segment.value.length > 0);
}

export function resolveAdaptivePillMultiline(input: {
  segments: readonly RichSegment[];
  localFileAttachmentCount: number;
  currentlyMultiline: boolean;
  editorMultiline: boolean;
  singleLineContentWidthPx: number | null;
  singleLineAvailableContentWidthPx: number | null;
  hysteresisPx?: number;
}): boolean {
  if (input.localFileAttachmentCount > 0 || hasExplicitMultilineSegments(input.segments)) {
    return true;
  }
  if (!hasAnyVisibleComposerSegment(input.segments)) {
    return false;
  }
  if (input.editorMultiline) {
    return true;
  }
  if (!input.currentlyMultiline) {
    return false;
  }
  const { singleLineContentWidthPx, singleLineAvailableContentWidthPx } = input;
  if (
    singleLineContentWidthPx !== null &&
    singleLineAvailableContentWidthPx !== null &&
    singleLineAvailableContentWidthPx > 0
  ) {
    const hysteresis = input.hysteresisPx ?? ADAPTIVE_PILL_HYSTERESIS_PX;
    return singleLineContentWidthPx + hysteresis > singleLineAvailableContentWidthPx;
  }
  return false;
}

export function measureComposerEditorLineHeightPx(editorEl: HTMLElement): number {
  const computed = getComputedStyle(editorEl);
  const parsedFontSize = parseFloat(computed.fontSize);
  const fontSize = Number.isFinite(parsedFontSize) && parsedFontSize > 0 ? parsedFontSize : 14;
  const parsedLineHeight = parseFloat(computed.lineHeight);
  return Number.isFinite(parsedLineHeight) && parsedLineHeight > 0
    ? parsedLineHeight
    : fontSize * 1.625;
}

export function measureComposerEditorLineMetrics(
  editorEl: HTMLElement | null,
  options?: {
    /** Skip Range width measurement when staying in single-line mode where available-width hysteresis is unused. */
    measureSingleLineWidth?: boolean;
    /** Pre-measured computed line-height (px) to avoid per-keystroke getComputedStyle calls. */
    cachedLineHeightPx?: number | null;
  },
): AdaptivePillDomMetrics {
  if (!editorEl) {
    return { editorMultiline: false, singleLineContentWidthPx: null };
  }

  if (editorEl.children.length > 1) {
    return { editorMultiline: true, singleLineContentWidthPx: null };
  }

  const paragraph = editorEl.firstElementChild;
  if (!(paragraph instanceof HTMLElement)) {
    return { editorMultiline: false, singleLineContentWidthPx: null };
  }

  // A <br> alongside sibling nodes indicates an explicit Shift+Enter line break; a lone <br>
  // is Lexical's empty-paragraph placeholder.
  if (paragraph.childNodes.length > 1 && paragraph.querySelector("br") !== null) {
    return { editorMultiline: true, singleLineContentWidthPx: null };
  }

  const editorRect = editorEl.getBoundingClientRect();
  if (editorRect.width <= 0) {
    return { editorMultiline: false, singleLineContentWidthPx: null };
  }

  const lineHeight =
    options?.cachedLineHeightPx != null && options.cachedLineHeightPx > 0
      ? options.cachedLineHeightPx
      : measureComposerEditorLineHeightPx(editorEl);
  const multilineHeightThreshold = lineHeight * ADAPTIVE_PILL_MULTILINE_HEIGHT_RATIO;

  const paragraphRect = paragraph.getBoundingClientRect();
  if (paragraphRect.height > multilineHeightThreshold) {
    return { editorMultiline: true, singleLineContentWidthPx: null };
  }

  if (editorEl.scrollWidth > editorEl.clientWidth + 1) {
    return { editorMultiline: true, singleLineContentWidthPx: null };
  }

  if (options?.measureSingleLineWidth === false) {
    return { editorMultiline: false, singleLineContentWidthPx: null };
  }

  const range = document.createRange();
  range.selectNodeContents(paragraph);
  const rangeRect = range.getBoundingClientRect();
  if (rangeRect.height > multilineHeightThreshold) {
    return { editorMultiline: true, singleLineContentWidthPx: null };
  }

  return {
    editorMultiline: false,
    singleLineContentWidthPx: rangeRect.width,
  };
}
