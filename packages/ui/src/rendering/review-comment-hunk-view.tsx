import { useMemo } from "react";

import { UnifiedDiffCodeView } from "./unified-diff-code-view.js";
import { ScrollArea } from "../scroll-area.js";
import { buildDiffLinesFromUnifiedText, wrapPatchAsUnifiedDiff } from "./diff-display-lines.js";
import { useDiffLineHighlight } from "./diff-line-highlight.js";
import { monacoLanguageId } from "./monaco-language.js";
import { cn } from "../cn.js";

export type ReviewCommentHunkViewProps = {
  path: string;
  diffHunk: string;
  className?: string;
  /** Match parent card (`bg-muted`) instead of page background. */
  surface?: "default" | "card";
  /** Highlight the review comment target line in the new file. */
  highlightLine?: number | null;
  /** `scroll`: capped ScrollArea (review threads). `embedded`: no inner scroll (PR Changes). */
  layout?: "scroll" | "embedded";
};

function reviewDiffSurfaceClass(surface: ReviewCommentHunkViewProps["surface"]): string {
  return surface === "card" ? "bg-muted" : "bg-background";
}

function buildReviewCommentDiffText(path: string, diffHunk: string): string {
  return wrapPatchAsUnifiedDiff(path, diffHunk);
}

export function ReviewCommentHunkView({
  path,
  diffHunk,
  className,
  surface = "default",
  highlightLine = null,
  layout = "scroll",
}: ReviewCommentHunkViewProps) {
  const languageId = useMemo(() => monacoLanguageId(path), [path]);
  const lines = useMemo(() => {
    const diffText = buildReviewCommentDiffText(path, diffHunk);
    if (!diffText) {
      return [];
    }
    return buildDiffLinesFromUnifiedText(diffText);
  }, [diffHunk, path]);

  const highlightedLines = useDiffLineHighlight(lines, languageId);

  if (lines.length === 0) {
    if (!diffHunk.trim()) {
      return null;
    }
    return (
      <pre
        dir="ltr"
        className={cn(
          "w-full overflow-x-auto whitespace-pre border border-border/20 p-2 font-mono text-xs leading-relaxed text-muted-foreground",
          reviewDiffSurfaceClass(surface),
          className,
        )}
      >
        {diffHunk}
      </pre>
    );
  }

  const diffContent = (
    <UnifiedDiffCodeView
      lines={lines}
      highlightedLines={highlightedLines}
      gutter="unified"
      highlightNewLine={highlightLine}
      surface={surface}
    />
  );

  if (layout === "embedded") {
    return (
      <div
        className={cn(
          "w-full overflow-x-auto border-t border-border/20",
          reviewDiffSurfaceClass(surface),
          className,
        )}
      >
        {diffContent}
      </div>
    );
  }

  return (
    <ScrollArea
      dir="ltr"
      className={cn(
        "max-h-48 rounded-md border border-border/20",
        reviewDiffSurfaceClass(surface),
        className,
      )}
      viewportClassName="max-h-[inherit]"
      type="always"
      scrollbars="both"
    >
      {diffContent}
    </ScrollArea>
  );
}
