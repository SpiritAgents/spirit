import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { WorkspaceEditorViewMode } from "@/lib/workspace-editor-navigation";
import { normalizeWorkspaceEntryRel } from "@/lib/workspace-entry-path-sync";
import { pathBasename } from "./helpers";
import type { MarkdownViewMode, SelectedEntry } from "./types";

export type UseWorkspaceFilesTabCallbacksOptions = {
  selectedEntry: SelectedEntry;
  planLabel: string;
  markdownViewMode: MarkdownViewMode;
  isPreviewVisible: boolean;
  docReadOnly: boolean;
  draftText: string;
  savedText: string;
  onTitleChange?: (title: string | undefined) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onFilesWorkspacePathChange?: (relativePath: string | undefined) => void;
  onFilesPlanChange?: (isPlan: boolean) => void;
  onFilesViewModeChange?: (viewMode: WorkspaceEditorViewMode) => void;
};

export function useWorkspaceFilesTabCallbacks({
  selectedEntry,
  planLabel,
  markdownViewMode,
  isPreviewVisible,
  docReadOnly,
  draftText,
  savedText,
  onTitleChange,
  onDirtyChange,
  onFilesWorkspacePathChange,
  onFilesPlanChange,
  onFilesViewModeChange,
}: UseWorkspaceFilesTabCallbacksOptions) {
  const [monacoDirty, setMonacoDirty] = useState(false);
  const prevSelectedEntryRef = useRef(selectedEntry);

  const onTitleChangeRef = useRef(onTitleChange);
  const onDirtyChangeRef = useRef(onDirtyChange);
  const onFilesWorkspacePathChangeRef = useRef(onFilesWorkspacePathChange);
  const onFilesPlanChangeRef = useRef(onFilesPlanChange);
  const onFilesViewModeChangeRef = useRef(onFilesViewModeChange);
  useLayoutEffect(() => {
    onTitleChangeRef.current = onTitleChange;
    onDirtyChangeRef.current = onDirtyChange;
    onFilesWorkspacePathChangeRef.current = onFilesWorkspacePathChange;
    onFilesPlanChangeRef.current = onFilesPlanChange;
    onFilesViewModeChangeRef.current = onFilesViewModeChange;
  });

  useEffect(() => {
    const prev = prevSelectedEntryRef.current;
    prevSelectedEntryRef.current = selectedEntry;
    if (prev !== selectedEntry) {
      onDirtyChangeRef.current?.(false);
      setMonacoDirty(false);
    }
    if (!selectedEntry) {
      if (prev !== null) {
        onTitleChangeRef.current?.(undefined);
        onFilesWorkspacePathChangeRef.current?.(undefined);
        onFilesPlanChangeRef.current?.(false);
      }
    } else if (selectedEntry.kind === "plan") {
      onTitleChangeRef.current?.(planLabel);
      onFilesWorkspacePathChangeRef.current?.(undefined);
      onFilesPlanChangeRef.current?.(true);
    } else if (selectedEntry.kind === "external") {
      onTitleChangeRef.current?.(pathBasename(selectedEntry.absolutePath));
      onFilesWorkspacePathChangeRef.current?.(undefined);
      onFilesPlanChangeRef.current?.(false);
    } else {
      onTitleChangeRef.current?.(pathBasename(selectedEntry.relativePath));
      onFilesWorkspacePathChangeRef.current?.(
        normalizeWorkspaceEntryRel(selectedEntry.relativePath),
      );
      onFilesPlanChangeRef.current?.(false);
    }
  }, [planLabel, selectedEntry]);

  useEffect(() => {
    if (!isPreviewVisible || docReadOnly) {
      return;
    }
    const dirty = draftText !== savedText;
    onDirtyChangeRef.current?.(dirty);
  }, [draftText, docReadOnly, isPreviewVisible, savedText]);

  useEffect(() => {
    onFilesViewModeChangeRef.current?.(markdownViewMode);
  }, [markdownViewMode]);

  const onMonacoDirtyChange = useCallback((dirty: boolean) => {
    setMonacoDirty(dirty);
    onDirtyChangeRef.current?.(dirty);
  }, []);

  const editorDirty = isPreviewVisible && !docReadOnly ? draftText !== savedText : monacoDirty;

  return {
    editorDirty,
    onMonacoDirtyChange,
  };
}
