import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { DiffDisplayLine } from "./diff-display-lines.js";
import { renderHighlightedCodeLine } from "./spirit-message-code-highlight.js";
import { cn } from "../cn.js";

import type { DiffLineHighlightTokens } from "./diff-line-highlight.js";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const VIRTUALIZE_LINE_THRESHOLD = 100;
const DEFAULT_DIFF_LINE_HEIGHT_PX = 18;
const FALLBACK_VIEWPORT_HEIGHT_PX = 420;
const VIRTUAL_OVERSCAN_LINES = 20;
const EMPTY_HIGHLIGHT_TOKENS: DiffLineHighlightTokens = [];

export type UnifiedDiffCodeViewProps = {
  lines: DiffDisplayLine[];
  highlightedLines: DiffLineHighlightTokens[];
  gutter?: "none" | "unified";
  highlightNewLine?: number | null;
  surface?: "default" | "card";
  className?: string;
};

function unifiedGutterLabel(line: DiffDisplayLine): string | null {
  if (line.kind === "delete") {
    return line.oldLineNumber != null ? String(line.oldLineNumber) : null;
  }
  if (line.kind === "insert" || line.kind === "normal") {
    return line.newLineNumber != null ? String(line.newLineNumber) : null;
  }
  return null;
}

function isHighlightedReviewLine(
  line: DiffDisplayLine,
  highlightNewLine: number | null | undefined,
): boolean {
  if (highlightNewLine == null) {
    return false;
  }
  if (line.kind === "delete") {
    return false;
  }
  return line.newLineNumber === highlightNewLine;
}

function findVerticalScrollContainer(element: HTMLElement | null): HTMLElement | null {
  if (!element) {
    return null;
  }
  const radixViewport = element.closest("[data-radix-scroll-area-viewport]");
  if (radixViewport instanceof HTMLElement) {
    return radixViewport;
  }
  let current = element.parentElement;
  while (current && current !== document.body && current !== document.documentElement) {
    const overflowY = window.getComputedStyle(current).overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

function computeInitialVisibleRange(lineCount: number): { start: number; end: number } {
  const windowSize =
    Math.ceil(FALLBACK_VIEWPORT_HEIGHT_PX / DEFAULT_DIFF_LINE_HEIGHT_PX) +
    VIRTUAL_OVERSCAN_LINES * 2;
  return { start: 0, end: Math.min(lineCount, windowSize) };
}

type UnifiedDiffLineRowProps = {
  line: DiffDisplayLine;
  highlighted: DiffLineHighlightTokens;
  gutter: "none" | "unified";
  isHighlightedTarget: boolean;
};

const UnifiedDiffLineRow = memo(function UnifiedDiffLineRow({
  line,
  highlighted,
  gutter,
  isHighlightedTarget,
}: UnifiedDiffLineRowProps) {
  const gutterLabel = gutter === "unified" ? unifiedGutterLabel(line) : null;

  return (
    <div
      className={cn(
        "unified-diff-line",
        line.kind === "insert" && "unified-diff-line-insert",
        line.kind === "delete" && "unified-diff-line-delete",
        line.kind === "normal" && "unified-diff-line-normal",
        isHighlightedTarget && "review-diff-target-line",
      )}
    >
      {gutter === "unified" ? (
        <span className="unified-diff-gutter">{gutterLabel ?? ""}</span>
      ) : null}
      <code className="unified-diff-code">{renderHighlightedCodeLine(highlighted)}</code>
    </div>
  );
});

function hasPrecedingSiblingInsideContainer(
  element: HTMLElement,
  scrollContainer: HTMLElement,
): boolean {
  let current: HTMLElement | null = element;
  while (current && current !== scrollContainer) {
    if (current.previousElementSibling !== null) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}

function VirtualizedUnifiedDiffCodeView({
  lines,
  highlightedLines,
  gutter,
  highlightNewLine,
  surface,
  className,
}: Required<Pick<UnifiedDiffCodeViewProps, "lines" | "highlightedLines" | "gutter" | "surface">> & {
  highlightNewLine: number | null;
  className?: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [rowHeightPx, setRowHeightPx] = useState(DEFAULT_DIFF_LINE_HEIGHT_PX);
  const rowHeightRef = useRef(DEFAULT_DIFF_LINE_HEIGHT_PX);
  const linesLengthRef = useRef(lines.length);
  const updateVisibleRangeRef = useRef<(() => void) | null>(null);
  const [visibleRange, setVisibleRange] = useState(() => computeInitialVisibleRange(lines.length));

  useIsomorphicLayoutEffect(() => {
    const rootEl = rootRef.current;
    if (!rootEl) {
      return undefined;
    }

    const scrollContainer = findVerticalScrollContainer(rootEl);
    let rafId: number | null = null;
    let rowHeightMeasured = false;
    let hasCachedLayoutRects = false;
    let rootOffsetWithinScrollPx = 0;
    let cachedViewportHeightPx = FALLBACK_VIEWPORT_HEIGHT_PX;
    let canUseCachedOffset =
      scrollContainer !== null && !hasPrecedingSiblingInsideContainer(rootEl, scrollContainer);

    const measureGeometry = (): void => {
      const firstRow = rootEl.querySelector(".unified-diff-line");
      if (firstRow instanceof HTMLElement) {
        const measuredHeight = firstRow.getBoundingClientRect().height || firstRow.offsetHeight;
        if (measuredHeight > 0) {
          rowHeightMeasured = true;
          if (Math.abs(measuredHeight - rowHeightRef.current) >= 0.5) {
            rowHeightRef.current = measuredHeight;
            setRowHeightPx(measuredHeight);
          }
        }
      }

      if (scrollContainer) {
        canUseCachedOffset = !hasPrecedingSiblingInsideContainer(rootEl, scrollContainer);
        const rootRect = rootEl.getBoundingClientRect();
        const scrollRect = scrollContainer.getBoundingClientRect();
        hasCachedLayoutRects = scrollRect.height > 0 || rootRect.height > 0;
        rootOffsetWithinScrollPx = hasCachedLayoutRects
          ? Math.max(0, rootRect.top - scrollRect.top + scrollContainer.scrollTop)
          : 0;
        cachedViewportHeightPx =
          scrollContainer.clientHeight > 0
            ? scrollContainer.clientHeight
            : FALLBACK_VIEWPORT_HEIGHT_PX;
      }
    };

    const updateVisibleRange = (remeasureGeometry = false): void => {
      rafId = null;
      if (remeasureGeometry || !rowHeightMeasured) {
        measureGeometry();
      }

      const rowHeight = rowHeightRef.current;
      let relativeScrollTop = 0;
      let viewportHeight = cachedViewportHeightPx;

      if (scrollContainer) {
        if (canUseCachedOffset) {
          relativeScrollTop = hasCachedLayoutRects
            ? Math.max(0, scrollContainer.scrollTop - rootOffsetWithinScrollPx)
            : Math.max(0, scrollContainer.scrollTop);
        } else {
          const rootRect = rootEl.getBoundingClientRect();
          const scrollRect = scrollContainer.getBoundingClientRect();
          const hasLiveRects = scrollRect.height > 0 || rootRect.height > 0;
          relativeScrollTop = hasLiveRects
            ? Math.max(0, scrollRect.top - rootRect.top)
            : Math.max(0, scrollContainer.scrollTop);
        }
        if (scrollContainer.clientHeight > 0) {
          viewportHeight = scrollContainer.clientHeight;
          cachedViewportHeightPx = viewportHeight;
        }
      }

      const firstVisible = Math.floor(relativeScrollTop / rowHeight);
      const visibleCount = Math.ceil(viewportHeight / rowHeight);
      const nextStart = Math.max(0, firstVisible - VIRTUAL_OVERSCAN_LINES);
      const nextEnd = Math.min(
        linesLengthRef.current,
        firstVisible + visibleCount + VIRTUAL_OVERSCAN_LINES,
      );

      setVisibleRange((prev) =>
        prev.start === nextStart && prev.end === nextEnd
          ? prev
          : { start: nextStart, end: nextEnd },
      );
    };

    updateVisibleRangeRef.current = () => updateVisibleRange(false);

    let pendingRemeasure = false;
    const scheduleUpdate = (remeasure = false): void => {
      if (remeasure) {
        pendingRemeasure = true;
      }
      if (rafId !== null) {
        return;
      }
      rafId = requestAnimationFrame(() => {
        const shouldRemeasure = pendingRemeasure;
        pendingRemeasure = false;
        updateVisibleRange(shouldRemeasure);
      });
    };

    const onScroll = (): void => scheduleUpdate(false);
    const onResize = (): void => scheduleUpdate(true);

    updateVisibleRange(true);

    scrollContainer?.addEventListener("scroll", onScroll, { passive: true });
    let resizeObserver: ResizeObserver | null = null;
    if (scrollContainer && typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(onResize);
      resizeObserver.observe(scrollContainer);
      if (rootEl.parentElement && rootEl.parentElement !== scrollContainer) {
        resizeObserver.observe(rootEl.parentElement);
      }
    }

    return () => {
      updateVisibleRangeRef.current = null;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
      scrollContainer?.removeEventListener("scroll", onScroll);
      resizeObserver?.disconnect();
    };
  }, []);

  useIsomorphicLayoutEffect(() => {
    if (linesLengthRef.current === lines.length) {
      return;
    }
    linesLengthRef.current = lines.length;
    updateVisibleRangeRef.current?.();
  }, [lines.length]);

  const start = Math.min(visibleRange.start, Math.max(0, lines.length - 1));
  const end = Math.min(lines.length, Math.max(start, visibleRange.end));
  const topSpacerHeight = start * rowHeightPx;
  const bottomSpacerHeight = (lines.length - end) * rowHeightPx;

  return (
    <div
      ref={rootRef}
      dir="ltr"
      data-diff-virtualized="true"
      className={cn(
        "tool-call-diff unified-diff-root min-w-0",
        gutter === "unified" && "tool-call-diff--single-gutter",
        surface === "card" && "tool-call-diff--card-surface",
        className,
      )}
    >
      {topSpacerHeight > 0 ? (
        <div
          aria-hidden
          data-diff-virtual-spacer="top"
          style={{ height: `${topSpacerHeight}px` }}
        />
      ) : null}
      {lines.slice(start, end).map((line, offset) => {
        const index = start + offset;
        return (
          <UnifiedDiffLineRow
            key={`${line.kind}-${line.oldLineNumber ?? "o"}-${line.newLineNumber ?? "n"}-${index}`}
            line={line}
            highlighted={highlightedLines[index] ?? EMPTY_HIGHLIGHT_TOKENS}
            gutter={gutter}
            isHighlightedTarget={isHighlightedReviewLine(line, highlightNewLine)}
          />
        );
      })}
      {bottomSpacerHeight > 0 ? (
        <div
          aria-hidden
          data-diff-virtual-spacer="bottom"
          style={{ height: `${bottomSpacerHeight}px` }}
        />
      ) : null}
    </div>
  );
}

export function UnifiedDiffCodeView({
  lines,
  highlightedLines,
  gutter = "none",
  highlightNewLine = null,
  surface = "default",
  className,
}: UnifiedDiffCodeViewProps) {
  if (lines.length > VIRTUALIZE_LINE_THRESHOLD) {
    return (
      <VirtualizedUnifiedDiffCodeView
        lines={lines}
        highlightedLines={highlightedLines}
        gutter={gutter}
        highlightNewLine={highlightNewLine}
        surface={surface}
        className={className}
      />
    );
  }

  return (
    <div
      dir="ltr"
      className={cn(
        "tool-call-diff unified-diff-root min-w-0",
        gutter === "unified" && "tool-call-diff--single-gutter",
        surface === "card" && "tool-call-diff--card-surface",
        className,
      )}
    >
      {lines.map((line, index) => (
        <UnifiedDiffLineRow
          key={`${line.kind}-${line.oldLineNumber ?? "o"}-${line.newLineNumber ?? "n"}-${index}`}
          line={line}
          highlighted={highlightedLines[index] ?? EMPTY_HIGHLIGHT_TOKENS}
          gutter={gutter}
          isHighlightedTarget={isHighlightedReviewLine(line, highlightNewLine)}
        />
      ))}
    </div>
  );
}
