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
import type { PlanSnapshot, WorkspaceReadTextFileResult } from "@spiritagent/api/types";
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
  planPath: string,
): string {
  if (!selectedEntry) {
    return workspaceRoot;
  }
  if (selectedEntry.kind === "external") {
    return dirnameLocalPath(selectedEntry.absolutePath);
  }
  if (selectedEntry.kind === "workspace") {
    return dirnameLocalPath(joinWorkspaceAbsolutePath(workspaceRoot, selectedEntry.relativePath));
  }
  const rel = planPath.trim();
  if (!rel) {
    return workspaceRoot;
  }
  return dirnameLocalPath(joinWorkspaceAbsolutePath(workspaceRoot, rel));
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

export function resolveSelectedPath(selectedEntry: SelectedEntry, planPath: string): string {
  if (selectedEntry?.kind === "plan") {
    return planPath;
  }
  if (selectedEntry?.kind === "workspace") {
    return selectedEntry.relativePath;
  }
  if (selectedEntry?.kind === "external") {
    return selectedEntry.absolutePath;
  }
  return "";
}

export function resolveHeaderTitle(
  selectedEntry: SelectedEntry,
  doc: LoadedDoc | null,
  planLabel: string,
): string {
  if (selectedEntry?.kind === "plan") {
    return planLabel;
  }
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
  if (selectedEntry.kind === "plan") {
    return "plan";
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

export function buildInitialDocumentState(
  selectedEntry: SelectedEntry,
  plan: PlanSnapshot,
  planLabel: string,
): { doc: LoadedDoc | null; text: string } {
  if (!selectedEntry) {
    return { doc: null, text: "" };
  }
  if (selectedEntry.kind === "plan") {
    if (!plan.exists) {
      return {
        doc: { status: "empty", readOnly: true, title: planLabel, subtitle: plan.path },
        text: "",
      };
    }
    const text = plan.content ?? "";
    return {
      doc: { status: "ready", text, readOnly: true, title: planLabel, subtitle: plan.path },
      text,
    };
  }
  const filePath =
    selectedEntry.kind === "external" ? selectedEntry.absolutePath : selectedEntry.relativePath;
  return {
    doc: { status: "loading", readOnly: false, title: pathBasename(filePath), subtitle: filePath },
    text: "",
  };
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
        readOnly: true,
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
      doc: { status: "binary", readOnly: true, title: pathBasename(filePath), subtitle: filePath },
      text: "",
    };
  }
  return {
    doc: {
      status: "ready",
      text: result.text,
      readOnly: false,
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
