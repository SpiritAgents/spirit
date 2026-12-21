import { memo, useEffect, useRef, useState, type ComponentRef } from "react";

import { UnifiedDiffCodeView } from "@spiritagent/ui/rendering/unified-diff-code-view";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import type { DiffDisplayLine } from "@spiritagent/ui/rendering/diff-display-lines";
import { useDiffLineHighlight } from "@spiritagent/ui/rendering/diff-line-highlight";
import { resolveToolCallDisplayLines } from "@/lib/tool-call-diff-display-lines";

import "@/styles/tool-call-diff-view.css";

/** Leading-edge/interval throttle for streaming diffs so Shiki & layout do not thrash at 30+ Hz. */
const STREAMING_DIFF_THROTTLE_MS = 180;
/** Large streaming diffs stay plain-tokenized until the stream pauses or settles. */
const STREAMING_DEFER_HIGHLIGHT_LINE_THRESHOLD = 300;
const STREAMING_LARGE_HIGHLIGHT_IDLE_MS = 400;
const EMPTY_DIFF_LINES: DiffDisplayLine[] = [];

function scrollAreaViewport(root: ComponentRef<typeof ScrollArea> | null): HTMLElement | null {
  return root?.querySelector("[data-radix-scroll-area-viewport]") ?? null;
}

export type DiffCodeScrollViewProps = {
  lines: DiffDisplayLine[];
  languageId: string;
  gutter?: "none" | "unified";
  /** Streaming previews: throttle highlight updates and keep the tail in view. */
  followTail?: boolean;
  relativePath?: string;
};

export const DiffCodeScrollView = memo(function DiffCodeScrollView({
  lines,
  languageId,
  gutter = "unified",
  followTail = false,
  relativePath,
}: DiffCodeScrollViewProps) {
  const scrollAreaRef = useRef<ComponentRef<typeof ScrollArea>>(null);
  const viewportRef = useRef<HTMLElement | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const latestLinesRef = useRef(lines);
  const throttleTimerRef = useRef<number | null>(null);

  // Streaming previews rewrite lines continuously; throttle snapshot updates so
  // live output keeps progressing without invoking Shiki on every chunk.
  const [throttledLines, setThrottledLines] = useState(lines);
  const [largeStreamIdleFor, setLargeStreamIdleFor] = useState<DiffDisplayLine[] | null>(null);

  useEffect(() => {
    latestLinesRef.current = lines;
    if (lines.length === 0) {
      if (throttleTimerRef.current !== null) {
        window.clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
      setThrottledLines((prev) => (prev.length === 0 ? prev : EMPTY_DIFF_LINES));
      return;
    }
    if (!followTail) {
      if (throttleTimerRef.current !== null) {
        window.clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
      setThrottledLines((prev) => (prev === lines ? prev : lines));
      return;
    }
    // Commit the leading edge when starting from an empty snapshot so subsequent chunks in
    // the first 180ms are throttled instead of bypassing resolveToolCallDisplayLines.
    setThrottledLines((prev) => (prev.length === 0 ? lines : prev));
    if (throttleTimerRef.current === null) {
      throttleTimerRef.current = window.setTimeout(() => {
        throttleTimerRef.current = null;
        setThrottledLines(latestLinesRef.current);
      }, STREAMING_DIFF_THROTTLE_MS);
    }
  }, [followTail, lines]);

  useEffect(() => {
    return () => {
      if (throttleTimerRef.current !== null) {
        window.clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
    };
  }, []);

  const displayLines = resolveToolCallDisplayLines(
    lines,
    lines.length === 0 ? EMPTY_DIFF_LINES : throttledLines,
    followTail,
  );

  const deferLargeStreamHighlight =
    followTail &&
    Math.max(lines.length, displayLines.length) > STREAMING_DEFER_HIGHLIGHT_LINE_THRESHOLD;

  useEffect(() => {
    if (!deferLargeStreamHighlight) {
      return undefined;
    }
    const timer = window.setTimeout(
      () => setLargeStreamIdleFor(latestLinesRef.current),
      STREAMING_LARGE_HIGHLIGHT_IDLE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [deferLargeStreamHighlight, lines]);

  const effectiveLanguageId =
    deferLargeStreamHighlight && largeStreamIdleFor !== displayLines ? "" : languageId;
  const highlightedLines = useDiffLineHighlight(displayLines, effectiveLanguageId);

  useEffect(() => {
    if (!followTail || displayLines.length === 0) {
      return undefined;
    }
    if (scrollRafRef.current !== null) {
      window.cancelAnimationFrame(scrollRafRef.current);
    }
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      let viewport = viewportRef.current;
      if (!viewport || !viewport.isConnected) {
        viewport = scrollAreaViewport(scrollAreaRef.current);
        viewportRef.current = viewport;
      }
      if (!viewport) {
        return;
      }
      viewport.scrollTop = viewport.scrollHeight;
    });
    return () => {
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [displayLines, followTail]);

  return (
    <ScrollArea
      ref={scrollAreaRef}
      dir="ltr"
      type="always"
      scrollbars="both"
      overscroll="contain-x"
      className="[--diff-background-color:transparent] [&>[data-radix-scroll-area-viewport]]:max-h-[min(420px,50vh)]"
      {...(relativePath !== undefined ? { "data-tool-diff-path": relativePath } : {})}
    >
      <UnifiedDiffCodeView
        lines={displayLines}
        highlightedLines={highlightedLines}
        gutter={gutter}
      />
    </ScrollArea>
  );
});
