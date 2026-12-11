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
  autoRevealPlanNonce: number;
  planRevealEnabled: boolean;
  autoRevealFileNonce: number;
  fileRevealEnabled: boolean;
  fileRevealPath: string;
  fileRevealAbsolutePath: string;
  fileRevealScope: EditorFileTarget["scope"];
  fileRevealViewMode: WorkspaceEditorViewMode;
  fileRevealDirectoryOnly: boolean;
  fileRevealLine: number | null;
  fileRevealColumn: number | null;
};

export function useWorkspaceFileNavigation({
  autoRevealPlanNonce,
  planRevealEnabled,
  autoRevealFileNonce,
  fileRevealEnabled,
  fileRevealPath,
  fileRevealAbsolutePath,
  fileRevealScope,
  fileRevealViewMode,
  fileRevealDirectoryOnly,
  fileRevealLine,
  fileRevealColumn,
}: UseWorkspaceFileNavigationOptions) {
  const [selectedEntry, setSelectedEntry] = useState<SelectedEntry>(null);
  const [markdownViewMode, setMarkdownViewMode] = useState<MarkdownViewMode>("edit");
  const [fileTreeOpen, setFileTreeOpen] = useState(true);
  const [fileSearchOpen, setFileSearchOpen] = useState(false);
  const [directoryRevealPath, setDirectoryRevealPath] = useState("");
  const [directoryRevealNonce, setDirectoryRevealNonce] = useState(0);
  const [editorRevealLocation, setEditorRevealLocation] = useState<EditorFileRevealLocation | null>(
    null,
  );
  const [searchHighlightSession, setSearchHighlightSession] =
    useState<SearchHighlightSession | null>(null);

  const planRevealKey = `${planRevealEnabled}\u0000${autoRevealPlanNonce}`;
  const [previousPlanRevealKey, setPreviousPlanRevealKey] = useState<string | null>(
    planRevealEnabled && autoRevealPlanNonce > 0 ? null : planRevealKey,
  );
  // Treat a reveal pending at mount (restored or newly opened tab) as an immediate transition.
  if (previousPlanRevealKey !== planRevealKey) {
    setPreviousPlanRevealKey(planRevealKey);
    if (planRevealEnabled && autoRevealPlanNonce > 0) {
      setMarkdownViewMode("preview");
      setSelectedEntry({ kind: "plan" });
    }
  }

  const fileRevealRequestKey = JSON.stringify([
    fileRevealEnabled,
    autoRevealFileNonce,
    fileRevealAbsolutePath,
    fileRevealColumn,
    fileRevealDirectoryOnly,
    fileRevealLine,
    fileRevealPath,
    fileRevealScope,
    fileRevealViewMode,
  ]);
  const [previousFileRevealRequestKey, setPreviousFileRevealRequestKey] = useState<string | null>(
    fileRevealEnabled && autoRevealFileNonce > 0 ? null : fileRevealRequestKey,
  );
  if (previousFileRevealRequestKey !== fileRevealRequestKey) {
    setPreviousFileRevealRequestKey(fileRevealRequestKey);
    if (fileRevealEnabled && autoRevealFileNonce > 0) {
      if (fileRevealDirectoryOnly) {
        setFileTreeOpen(true);
        setFileSearchOpen(false);
        setDirectoryRevealPath(fileRevealPath);
        setDirectoryRevealNonce((current) => current + 1);
      } else {
        setMarkdownViewMode(fileRevealViewMode);
        if (fileRevealScope === "external") {
          if (fileRevealAbsolutePath) {
            setSelectedEntry({ kind: "external", absolutePath: fileRevealAbsolutePath });
          }
        } else if (fileRevealPath) {
          setSelectedEntry({ kind: "workspace", relativePath: fileRevealPath });
          if (fileRevealLine != null && fileRevealLine > 0) {
            setEditorRevealLocation({
              line: fileRevealLine,
              column: fileRevealColumn ?? undefined,
            });
          } else {
            setEditorRevealLocation(null);
          }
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

  const onOpenPlan = useCallback(() => {
    setEditorRevealLocation(null);
    setMarkdownViewMode("preview");
    setSelectedEntry({ kind: "plan" });
  }, []);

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
    onOpenPlan,
    onWorkspaceEntryRemapped,
    onWorkspaceEntryDeleted,
    selectWorkspaceEntry,
    prepareSearchMatchReveal,
  };
}
