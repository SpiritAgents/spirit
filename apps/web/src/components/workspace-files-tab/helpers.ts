import type { ComponentRef } from "react";

import type { ScrollArea } from "@spiritagent/ui/scroll-area";
import type { WorkspaceMonacoSearchMatchRange } from "@/components/workspace-monaco-editor";
import { dirnameLocalPath } from "@spiritagent/ui/rendering/markdown-local-image-src";
import type {
  EditorFileRevealLocation,
  WorkspaceEditorViewMode,
} from "@/lib/workspace-editor-navigation";
import {
  joinWorkspaceAbsolutePath,
  normalizeWorkspaceEntryRel,
} from "@/lib/workspace-entry-path-sync";
import { ripgrepSubmatchToCodeUnitRange } from "@/lib/workspace-files-search";
import type { WorkspaceReadTextFileResult } from "@spiritagent/api/types";
import type {
  LoadedDoc,
  SearchHighlightSession,
  SelectedEntry,
  SelectedExternalEntry,
  SelectedWorkspaceEntry,
} from "./types";

export function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export function pathBasename(rel: string): string {
  const normalized = rel.replace(/\\/g, "/");
  const index = normalized.lastIndexOf("/");
  return index >= 0 ? normalized.slice(index + 1) || rel : rel;
}

export function isMarkdownPath(rel: string): boolean {
  return /\.(md|mdx|markdown|mdown|mkd|mkdn|mdwn)$/i.test(rel);
}

/** Directory of the open Markdown file; used as relative image base (not LoadedDoc.absolutePath). */
export function resolveMarkdownPreviewImageBaseDir(
  selectedEntry: SelectedEntry,
  workspaceRoot: string,
): string {
  if (!selectedEntry) {
    return workspaceRoot;
  }
  if (selectedEntry.kind === "external") {
    return dirnameLocalPath(selectedEntry.absolutePath);
  }
  return dirnameLocalPath(joinWorkspaceAbsolutePath(workspaceRoot, selectedEntry.relativePath));
}

/** Containment root for Markdown local images: workspace for in-repo files, file dir for external. */
export function resolveMarkdownPreviewImageAllowedRootDir(
  selectedEntry: SelectedEntry,
  workspaceRoot: string,
  imageBaseDir: string,
): string {
  if (selectedEntry?.kind === "external") {
    return imageBaseDir;
  }
  return workspaceRoot;
}

export function scrollAreaViewport(
  root: ComponentRef<typeof ScrollArea> | null,
): HTMLElement | null {
  return root?.querySelector("[data-radix-scroll-area-viewport]") ?? null;
}

export function resolveSelectedPath(selectedEntry: SelectedEntry): string {
  if (selectedEntry?.kind === "workspace") {
    return selectedEntry.relativePath;
  }
  if (selectedEntry?.kind === "external") {
    return selectedEntry.absolutePath;
  }
  return "";
}

export function resolveHeaderTitle(selectedEntry: SelectedEntry, doc: LoadedDoc | null): string {
  if (doc?.title !== undefined) {
    return doc.title;
  }
  if (selectedEntry?.kind === "workspace") {
    return pathBasename(selectedEntry.relativePath);
  }
  if (selectedEntry?.kind === "external") {
    return pathBasename(selectedEntry.absolutePath);
  }
  return "";
}

export function resolveSelectedEntryKey(selectedEntry: SelectedEntry): string | null {
  if (!selectedEntry) {
    return null;
  }
  if (selectedEntry.kind === "workspace") {
    return `workspace:${selectedEntry.relativePath}`;
  }
  return null;
}

export function computeMonacoSearchMatchRanges(
  fileSearchOpen: boolean,
  searchHighlightSession: SearchHighlightSession | null,
  selectedEntry: SelectedEntry,
): WorkspaceMonacoSearchMatchRange[] {
  if (!fileSearchOpen || !searchHighlightSession || selectedEntry?.kind !== "workspace") {
    return [];
  }
  const path = normalizeWorkspaceEntryRel(selectedEntry.relativePath);
  const fileMatches = searchHighlightSession.matchesByPath.get(path);
  if (!fileMatches) {
    return [];
  }
  const ranges: WorkspaceMonacoSearchMatchRange[] = [];
  for (const match of fileMatches) {
    for (const submatch of match.submatches) {
      const codeUnitRange = ripgrepSubmatchToCodeUnitRange(match.lineText, submatch);
      ranges.push({
        line: match.lineNumber,
        startColumn: codeUnitRange.start + 1,
        endColumn: codeUnitRange.end + 1,
      });
    }
  }
  return ranges;
}

export function getSelectedEntryIdentity(selectedEntry: SelectedEntry): string {
  return selectedEntry ? `${selectedEntry.kind}\u0000${resolveSelectedPath(selectedEntry)}` : "";
}

export function buildLoadedDocFromReadResult(
  selectedEntry: SelectedWorkspaceEntry | SelectedExternalEntry,
  filePath: string,
  workspaceRoot: string,
  result: WorkspaceReadTextFileResult,
): { doc: LoadedDoc; text: string } {
  if (result.image) {
    const absolutePath =
      selectedEntry.kind === "external"
        ? selectedEntry.absolutePath
        : joinWorkspaceAbsolutePath(workspaceRoot, selectedEntry.relativePath);
    return {
      doc: {
        status: "image",
        title: pathBasename(filePath),
        subtitle: filePath,
        absolutePath,
        mimeType: result.image.mimeType,
      },
      text: "",
    };
  }
  if (result.binary) {
    return {
      doc: { status: "binary", title: pathBasename(filePath), subtitle: filePath },
      text: "",
    };
  }
  return {
    doc: {
      status: "ready",
      text: result.text,
      title: pathBasename(filePath),
      subtitle: filePath,
    },
    text: result.text,
  };
}

export function dispatchWorkspaceFileOpen(params: {
  selectedEntry: SelectedEntry;
  relativePath: string;
  editorDirty: boolean;
  viewMode: WorkspaceEditorViewMode;
  reveal?: EditorFileRevealLocation;
  onOpenWorkspaceFile?: (
    relativePath: string,
    options?: { viewMode?: WorkspaceEditorViewMode; reveal?: EditorFileRevealLocation },
  ) => void;
  onOpenWorkspaceFileInNewTab?: (
    relativePath: string,
    options?: { viewMode?: WorkspaceEditorViewMode; reveal?: EditorFileRevealLocation },
  ) => void;
  onSelectLocally: () => void;
}): void {
  const options = params.reveal
    ? { viewMode: params.viewMode, reveal: params.reveal }
    : { viewMode: params.viewMode };
  if (params.selectedEntry !== null && params.editorDirty && params.onOpenWorkspaceFileInNewTab) {
    params.onOpenWorkspaceFileInNewTab(params.relativePath, options);
    return;
  }
  if (params.onOpenWorkspaceFile) {
    params.onOpenWorkspaceFile(params.relativePath, options);
    return;
  }
  params.onSelectLocally();
}
