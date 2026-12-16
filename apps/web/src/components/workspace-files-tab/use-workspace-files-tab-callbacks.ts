import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";

import type { WorkspaceEditorViewMode } from "@/lib/workspace-editor-navigation";
import { normalizeWorkspaceEntryRel } from "@/lib/workspace-entry-path-sync";
import { pathBasename } from "./helpers";
import type { MarkdownViewMode, SelectedEntry } from "./types";

function getSelectedEntryIdentity(selectedEntry: SelectedEntry): string {
  if (!selectedEntry) {
    return "";
  }
  if (selectedEntry.kind === "plan") {
    return "plan";
  }
  if (selectedEntry.kind === "external") {
    return `external\u0000${selectedEntry.absolutePath}`;
  }
  return `workspace\u0000${selectedEntry.relativePath}`;
}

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
  const entryIdentity = getSelectedEntryIdentity(selectedEntry);
  const [monacoDirtyState, setMonacoDirtyState] = useState<{
    entryIdentity: string;
    dirty: boolean;
  }>({ entryIdentity: "", dirty: false });
  const prevEntryIdentityRef = useRef<string | null>(null);
  const lastReportedViewModeRef = useRef<WorkspaceEditorViewMode | null>(null);

  const syncParentMetadata = useEffectEvent(
    (entryChanged: boolean, previousWasNonNull: boolean, currentPlanLabel: string) => {
      if (entryChanged) {
        onDirtyChange?.(false);
      }
      if (!selectedEntry) {
        if (previousWasNonNull) {
          onTitleChange?.(undefined);
          onFilesWorkspacePathChange?.(undefined);
          onFilesPlanChange?.(false);
        }
        return;
      }
      if (selectedEntry.kind === "plan") {
        onTitleChange?.(currentPlanLabel);
        onFilesWorkspacePathChange?.(undefined);
        onFilesPlanChange?.(true);
      } else if (selectedEntry.kind === "external") {
        onTitleChange?.(pathBasename(selectedEntry.absolutePath));
        onFilesWorkspacePathChange?.(undefined);
        onFilesPlanChange?.(false);
      } else {
        onTitleChange?.(pathBasename(selectedEntry.relativePath));
        onFilesWorkspacePathChange?.(normalizeWorkspaceEntryRel(selectedEntry.relativePath));
        onFilesPlanChange?.(false);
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
    syncParentMetadata(entryChanged, previousWasNonNull, planLabel);
    return () => {
      prevEntryIdentityRef.current = entryIdentity;
    };
  }, [entryIdentity, planLabel]);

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
  const editorDirty = isPreviewVisible && !docReadOnly ? draftText !== savedText : monacoDirty;

  return {
    editorDirty,
    onMonacoDirtyChange,
  };
}
