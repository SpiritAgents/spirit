import { useCallback, useRef, useState } from "react";

import type { WorkspaceExplorerContextTarget } from "@/components/workspace-file-context-menu";
import type { HostApi } from "@/host-api";

import { describeError, fileBasename, parentWorkspaceRelativePath } from "./helpers";
import type { CreatingEntryState } from "./types";

export type UseExplorerInlineEditingParams = {
  api: HostApi | null;
  isElectron: boolean;
  invalidateDir: (relativePath: string) => void;
  evictExplorerPathPrefix: (prefixRel: string) => void;
  clearFocusedDirectory: () => void;
  resolveCreateParentDir: () => string;
  ensureParentDirectoryExpanded: (parentRel: string) => void;
  onOpenFile?: (relativePath: string) => void;
  onWorkspaceEntryRenamed?: (oldRelativePath: string, newRelativePath: string) => void;
};

export function useExplorerInlineEditing({
  api,
  isElectron,
  invalidateDir,
  evictExplorerPathPrefix,
  clearFocusedDirectory,
  resolveCreateParentDir,
  ensureParentDirectoryExpanded,
  onOpenFile,
  onWorkspaceEntryRenamed,
}: UseExplorerInlineEditingParams) {
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState("");
  const [creatingEntry, setCreatingEntry] = useState<CreatingEntryState | null>(null);
  const pendingRenameFocusPathRef = useRef<string | null>(null);
  const renameCommitInFlightRef = useRef(false);
  const createCommitInFlightRef = useRef(false);

  const handleRenameCancel = useCallback(() => {
    setRenamingPath(null);
    setRenameValue("");
    setRenameError("");
  }, []);

  const handleCreateCancel = useCallback(() => {
    setCreatingEntry(null);
  }, []);

  const handleCreateValueChange = useCallback((value: string) => {
    setCreatingEntry((current) => (current ? { ...current, value, error: "" } : null));
  }, []);

  const handleRenameValueChange = useCallback((value: string) => {
    setRenameValue(value);
    setRenameError("");
  }, []);

  const handleRenameStart = useCallback(
    (target: WorkspaceExplorerContextTarget) => {
      if (!isElectron) {
        return;
      }
      setCreatingEntry(null);
      clearFocusedDirectory();
      setRenamingPath(target.relativePath);
      setRenameValue(target.name);
      setRenameError("");
    },
    [clearFocusedDirectory, isElectron],
  );

  const handleRenameStartFromMenu = useCallback(
    (target: WorkspaceExplorerContextTarget) => {
      if (!isElectron) {
        return;
      }
      pendingRenameFocusPathRef.current = target.relativePath;
      handleRenameStart(target);
    },
    [handleRenameStart, isElectron],
  );

  const handleFileContextMenuCloseAutoFocus = useCallback((event: Event) => {
    if (!pendingRenameFocusPathRef.current) {
      return;
    }
    event.preventDefault();
    pendingRenameFocusPathRef.current = null;
  }, []);

  const handleCreateStart = useCallback(
    (kind: CreatingEntryState["kind"]) => {
      if (!isElectron) {
        return;
      }
      handleRenameCancel();
      const parentRel = resolveCreateParentDir();
      clearFocusedDirectory();
      ensureParentDirectoryExpanded(parentRel);
      setCreatingEntry({ parentRel, kind, value: "", error: "" });
    },
    [
      clearFocusedDirectory,
      ensureParentDirectoryExpanded,
      handleRenameCancel,
      isElectron,
      resolveCreateParentDir,
    ],
  );

  const handleCreateCommit = useCallback(async () => {
    if (createCommitInFlightRef.current) {
      return;
    }
    if (!creatingEntry || !api) {
      handleCreateCancel();
      return;
    }
    const trimmed = creatingEntry.value.trim();
    if (!trimmed) {
      handleCreateCancel();
      return;
    }
    createCommitInFlightRef.current = true;
    try {
      const result = await api.createWorkspaceEntry(
        creatingEntry.parentRel,
        trimmed,
        creatingEntry.kind,
      );
      const parentRel = creatingEntry.parentRel;
      const createdKind = creatingEntry.kind;
      handleCreateCancel();
      invalidateDir(parentRel);
      if (createdKind === "file") {
        onOpenFile?.(result.relativePath);
      }
    } catch (error) {
      setCreatingEntry((current) => (current ? { ...current, error: describeError(error) } : null));
    } finally {
      createCommitInFlightRef.current = false;
    }
  }, [api, creatingEntry, handleCreateCancel, invalidateDir, onOpenFile]);

  const handleRenameCommit = useCallback(async () => {
    if (renameCommitInFlightRef.current) {
      return;
    }
    if (!isElectron || !renamingPath || !api) {
      handleRenameCancel();
      return;
    }
    const trimmed = renameValue.trim();
    const currentName = fileBasename(renamingPath);
    if (!trimmed || trimmed === currentName) {
      handleRenameCancel();
      return;
    }
    renameCommitInFlightRef.current = true;
    try {
      const result = await api.renameWorkspaceEntry(renamingPath, trimmed);
      const parentRel = parentWorkspaceRelativePath(renamingPath);
      invalidateDir(parentRel);
      evictExplorerPathPrefix(renamingPath);
      onWorkspaceEntryRenamed?.(renamingPath, result.relativePath);
      handleRenameCancel();
    } catch (error) {
      setRenameError(describeError(error));
    } finally {
      renameCommitInFlightRef.current = false;
    }
  }, [
    api,
    evictExplorerPathPrefix,
    handleRenameCancel,
    invalidateDir,
    isElectron,
    onWorkspaceEntryRenamed,
    renameValue,
    renamingPath,
  ]);

  return {
    renamingPath,
    renameValue,
    setRenameValue: handleRenameValueChange,
    renameError,
    creatingEntry,
    handleRenameStartFromMenu,
    handleRenameCancel,
    handleRenameCommit,
    handleFileContextMenuCloseAutoFocus,
    handleCreateStart,
    handleCreateValueChange,
    handleCreateCancel,
    handleCreateCommit,
  };
}
