import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";

import type { WorkspaceEditorViewMode } from "@/lib/workspace-editor-navigation";
import { normalizeWorkspaceEntryRel } from "@/lib/workspace-entry-path-sync";
import { getSelectedEntryIdentity, pathBasename } from "./helpers";
import type { MarkdownViewMode, SelectedEntry } from "./types";

export type UseWorkspaceFilesTabCallbacksOptions = {
  selectedEntry: SelectedEntry;
  markdownViewMode: MarkdownViewMode;
  isPreviewVisible: boolean;
  draftText: string;
  savedText: string;
  onTitleChange?: (title: string | undefined) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onFilesWorkspacePathChange?: (relativePath: string | undefined) => void;
  onFilesViewModeChange?: (viewMode: WorkspaceEditorViewMode) => void;
};

export function useWorkspaceFilesTabCallbacks({
  selectedEntry,
  markdownViewMode,
  isPreviewVisible,
  draftText,
  savedText,
  onTitleChange,
  onDirtyChange,
  onFilesWorkspacePathChange,
  onFilesViewModeChange,
}: UseWorkspaceFilesTabCallbacksOptions) {
  const entryIdentity = getSelectedEntryIdentity(selectedEntry);
  const [monacoDirtyState, setMonacoDirtyState] = useState<{
    entryIdentity: string;
    dirty: boolean;
  }>({ entryIdentity: "", dirty: false });
  const prevEntryIdentityRef = useRef<string | null>(null);
  const lastReportedViewModeRef = useRef<WorkspaceEditorViewMode | null>(null);

  const syncParentMetadata = useEffectEvent(
    (entryChanged: boolean, previousWasNonNull: boolean) => {
      if (entryChanged) {
        onDirtyChange?.(false);
      }
      if (!selectedEntry) {
        if (previousWasNonNull) {
          onTitleChange?.(undefined);
          onFilesWorkspacePathChange?.(undefined);
        }
        return;
      }
      if (selectedEntry.kind === "external") {
        onTitleChange?.(pathBasename(selectedEntry.absolutePath));
        onFilesWorkspacePathChange?.(undefined);
      } else {
        onTitleChange?.(pathBasename(selectedEntry.relativePath));
        onFilesWorkspacePathChange?.(normalizeWorkspaceEntryRel(selectedEntry.relativePath));
      }
    },
  );

  const syncFilesViewMode = useEffectEvent((viewMode: WorkspaceEditorViewMode) => {
    onFilesViewModeChange?.(viewMode);
  });

  useEffect(() => {
    const previousIdentity = prevEntryIdentityRef.current;
    const entryChanged = previousIdentity !== null && previousIdentity !== entryIdentity;
    const previousWasNonNull = previousIdentity !== null && previousIdentity !== "";
    syncParentMetadata(entryChanged, previousWasNonNull);
    return () => {
      prevEntryIdentityRef.current = entryIdentity;
    };
  }, [entryIdentity]);

  useEffect(() => {
    if (entryIdentity === "" || lastReportedViewModeRef.current === markdownViewMode) {
      return;
    }
    lastReportedViewModeRef.current = markdownViewMode;
    syncFilesViewMode(markdownViewMode);
  }, [entryIdentity, markdownViewMode]);

  const onMonacoDirtyChange = useCallback(
    (dirty: boolean) => {
      setMonacoDirtyState({ entryIdentity, dirty });
      onDirtyChange?.(dirty);
    },
    [entryIdentity, onDirtyChange],
  );

  const monacoDirty =
    monacoDirtyState.entryIdentity === entryIdentity ? monacoDirtyState.dirty : false;
  const editorDirty = isPreviewVisible ? draftText !== savedText : monacoDirty;

  return {
    editorDirty,
    onMonacoDirtyChange,
  };
}
