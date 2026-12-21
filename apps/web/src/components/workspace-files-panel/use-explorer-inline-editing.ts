import { useCallback, useLayoutEffect, useRef, useState } from "react";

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
  const creatingEntryRef = useRef(creatingEntry);
  const renamingPathRef = useRef(renamingPath);
  const renameValueRef = useRef(renameValue);

  useLayoutEffect(() => {
    creatingEntryRef.current = creatingEntry;
    renamingPathRef.current = renamingPath;
    renameValueRef.current = renameValue;
  });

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
    const currentCreating = creatingEntryRef.current;
    if (!currentCreating || !api) {
      handleCreateCancel();
      return;
    }
    const trimmed = currentCreating.value.trim();
    if (!trimmed) {
      handleCreateCancel();
      return;
    }
    createCommitInFlightRef.current = true;
    try {
      const result = await api.createWorkspaceEntry(
        currentCreating.parentRel,
        trimmed,
        currentCreating.kind,
      );
      const parentRel = currentCreating.parentRel;
      const createdKind = currentCreating.kind;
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
  }, [api, handleCreateCancel, invalidateDir, onOpenFile]);

  const handleRenameCommit = useCallback(async () => {
    if (renameCommitInFlightRef.current) {
      return;
    }
    const currentRenamingPath = renamingPathRef.current;
    if (!isElectron || !currentRenamingPath || !api) {
      handleRenameCancel();
      return;
    }
    const trimmed = renameValueRef.current.trim();
    const currentName = fileBasename(currentRenamingPath);
    if (!trimmed || trimmed === currentName) {
      handleRenameCancel();
      return;
    }
    renameCommitInFlightRef.current = true;
    try {
      const result = await api.renameWorkspaceEntry(currentRenamingPath, trimmed);
      const parentRel = parentWorkspaceRelativePath(currentRenamingPath);
      invalidateDir(parentRel);
      evictExplorerPathPrefix(currentRenamingPath);
      onWorkspaceEntryRenamed?.(currentRenamingPath, result.relativePath);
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
