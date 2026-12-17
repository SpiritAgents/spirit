import { useMemo } from "react";

import { DiffCodeScrollView } from "@/components/diff-code-scroll-view";
import type { DiffDisplayLine } from "@spiritagent/ui/rendering/diff-display-lines";
import { DESKTOP_CONTENT_TRANSLUCENT_FILL } from "@/lib/desktop-chrome";
import { cn } from "@spiritagent/ui/cn";

import "@/styles/tool-call-diff-view.css";

export type DirectoryListPreviewProps = {
  content: string;
};

function listingLines(content: string): DiffDisplayLine[] {
  const normalized = content.replace(/\r\n/g, "\n");
  const rows = normalized.endsWith("\n")
    ? normalized.slice(0, -1).split("\n")
    : normalized.split("\n");
  return rows.map((row) => ({ kind: "normal", content: row }));
}

export function DirectoryListPreview({ content }: DirectoryListPreviewProps) {
  const lines = useMemo(() => listingLines(content), [content]);

  return (
    <div
      className={cn(
        "overflow-hidden rounded-md border border-outline-border bg-background px-2 py-1.5",
        DESKTOP_CONTENT_TRANSLUCENT_FILL,
      )}
    >
      <DiffCodeScrollView lines={lines} languageId="plaintext" gutter="none" />
    </div>
  );
}
