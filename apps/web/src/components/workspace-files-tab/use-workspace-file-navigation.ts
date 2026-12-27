import { useCallback, useState } from "react";

import type {
  EditorFileRevealLocation,
  EditorFileTarget,
  WorkspaceEditorViewMode,
} from "@/lib/workspace-editor-navigation";
import {
  isUnderWorkspaceEntryPath,
  remapWorkspaceEntryPath,
} from "@/lib/workspace-entry-path-sync";
import type { MarkdownViewMode, SearchHighlightSession, SelectedEntry } from "./types";

export type UseWorkspaceFileNavigationOptions = {
  initialWorkspacePath?: string;
  initialViewMode?: WorkspaceEditorViewMode;
  autoRevealFileNonce: number;
  fileRevealEnabled: boolean;
  fileRevealPath: string;
  fileRevealAbsolutePath: string;
  fileRevealScope: EditorFileTarget["scope"];
  fileRevealViewMode: WorkspaceEditorViewMode;
  fileRevealDirectoryOnly: boolean;
  fileRevealLocation: EditorFileRevealLocation | null;
};

export function useWorkspaceFileNavigation({
  initialWorkspacePath,
  initialViewMode = "edit",
  autoRevealFileNonce,
  fileRevealEnabled,
  fileRevealPath,
  fileRevealAbsolutePath,
  fileRevealScope,
  fileRevealViewMode,
  fileRevealDirectoryOnly,
  fileRevealLocation,
}: UseWorkspaceFileNavigationOptions) {
  // Restored tab metadata seeds the initial state only. Updates may arrive before Monaco
  // consumes a pending reveal and must not act as another navigation request.
  const [selectedEntry, setSelectedEntry] = useState<SelectedEntry>(() =>
    initialWorkspacePath ? { kind: "workspace", relativePath: initialWorkspacePath } : null,
  );
  const [markdownViewMode, setMarkdownViewMode] = useState<MarkdownViewMode>(initialViewMode);
  const [fileTreeOpen, setFileTreeOpen] = useState(true);
  const [fileSearchOpen, setFileSearchOpen] = useState(false);
  const [directoryRevealPath, setDirectoryRevealPath] = useState("");
  const [directoryRevealNonce, setDirectoryRevealNonce] = useState(0);
  const [editorRevealLocation, setEditorRevealLocation] = useState<EditorFileRevealLocation | null>(
    null,
  );
  const [searchHighlightSession, setSearchHighlightSession] =
    useState<SearchHighlightSession | null>(null);

  const fileRevealRequestKey =
    fileRevealEnabled && autoRevealFileNonce > 0
      ? JSON.stringify([
          autoRevealFileNonce,
          fileRevealAbsolutePath,
          fileRevealDirectoryOnly,
          fileRevealLocation,
          fileRevealPath,
          fileRevealScope,
          fileRevealViewMode,
        ])
      : null;
  const [previousFileRevealRequestKey, setPreviousFileRevealRequestKey] = useState<string | null>(
    null,
  );
  if (previousFileRevealRequestKey !== fileRevealRequestKey) {
    setPreviousFileRevealRequestKey(fileRevealRequestKey);
    if (fileRevealRequestKey !== null) {
      if (fileRevealDirectoryOnly) {
        setFileTreeOpen(true);
        setFileSearchOpen(false);
        setDirectoryRevealPath(fileRevealPath);
        setDirectoryRevealNonce((current) => current + 1);
      } else {
        setMarkdownViewMode(fileRevealViewMode);
        setEditorRevealLocation(fileRevealLocation);
        if (fileRevealScope === "external") {
          if (fileRevealAbsolutePath) {
            setSelectedEntry({ kind: "external", absolutePath: fileRevealAbsolutePath });
          }
        } else if (fileRevealPath) {
          setSelectedEntry({ kind: "workspace", relativePath: fileRevealPath });
        }
      }
    }
  }

  const clearEditorRevealLocation = useCallback(() => {
    setEditorRevealLocation(null);
  }, []);

  const revealDirectoryInThisTab = useCallback((relativePath: string) => {
    setFileTreeOpen(true);
    setFileSearchOpen(false);
    setDirectoryRevealPath(relativePath);
    setDirectoryRevealNonce((current) => current + 1);
  }, []);

  const onToggleMarkdownViewMode = useCallback((value: string) => {
    if (value === "preview" || value === "edit") {
      setMarkdownViewMode(value);
    }
  }, []);

  const onToggleFileTree = useCallback(() => {
    if (fileSearchOpen) {
      setFileSearchOpen(false);
      setEditorRevealLocation(null);
      if (!fileTreeOpen) {
        setFileTreeOpen(true);
      }
      return;
    }
    setFileTreeOpen((open) => {
      if (!open) {
        setFileSearchOpen(false);
      }
      return !open;
    });
  }, [fileSearchOpen, fileTreeOpen]);

  const onToggleFileSearch = useCallback(() => {
    if (fileSearchOpen) {
      setFileTreeOpen((open) => !open);
      return;
    }
    setFileSearchOpen(true);
    setFileTreeOpen(true);
  }, [fileSearchOpen]);

  const onWorkspaceEntryRemapped = useCallback(
    (oldRelativePath: string, newRelativePath: string) => {
      setSelectedEntry((current) => {
        if (current?.kind !== "workspace") {
          return current;
        }
        const nextPath = remapWorkspaceEntryPath(
          oldRelativePath,
          newRelativePath,
          current.relativePath,
        );
        return nextPath ? { kind: "workspace", relativePath: nextPath } : current;
      });
    },
    [],
  );

  const onWorkspaceEntryDeleted = useCallback((relativePath: string) => {
    setSelectedEntry((current) =>
      current?.kind === "workspace" && isUnderWorkspaceEntryPath(relativePath, current.relativePath)
        ? null
        : current,
    );
  }, []);

  const selectWorkspaceEntry = useCallback((relativePath: string, viewMode?: MarkdownViewMode) => {
    if (viewMode) {
      setMarkdownViewMode(viewMode);
    }
    setSelectedEntry({ kind: "workspace", relativePath });
  }, []);

  const prepareSearchMatchReveal = useCallback((reveal: EditorFileRevealLocation) => {
    setMarkdownViewMode("edit");
    setEditorRevealLocation(reveal);
  }, []);

  return {
    selectedEntry,
    markdownViewMode,
    fileTreeOpen,
    fileSearchOpen,
    directoryRevealPath,
    directoryRevealNonce,
    editorRevealLocation,
    searchHighlightSession,
    setSearchHighlightSession,
    setMarkdownViewMode,
    clearEditorRevealLocation,
    revealDirectoryInThisTab,
    onToggleMarkdownViewMode,
    onToggleFileTree,
    onToggleFileSearch,
    onWorkspaceEntryRemapped,
    onWorkspaceEntryDeleted,
    selectWorkspaceEntry,
    prepareSearchMatchReveal,
  };
}
