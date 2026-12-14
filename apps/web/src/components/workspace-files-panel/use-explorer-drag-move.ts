import { useCallback, useState, type DragEvent } from "react";

import type { WorkspaceExplorerContextTarget } from "@/components/workspace-file-context-menu";
import type { HostApi } from "@/host-api";
import { runAfterRadixOverlayClose } from "@spiritagent/ui/overlay-motion";

import {
  WORKSPACE_ENTRY_DRAG_MIME,
  describeError,
  fileBasename,
  parentWorkspaceRelativePath,
} from "./helpers";
import type { PendingMoveTarget } from "./types";

export type UseExplorerDragMoveParams = {
  api: HostApi | null;
  isElectron: boolean;
  workspaceRootLabel: string;
  invalidateDir: (relativePath: string) => void;
  evictExplorerPathPrefix: (prefixRel: string) => void;
  onWorkspaceEntryMoved?: (oldRelativePath: string, newRelativePath: string) => void;
};

export function useExplorerDragMove({
  api,
  isElectron,
  workspaceRootLabel,
  invalidateDir,
  evictExplorerPathPrefix,
  onWorkspaceEntryMoved,
}: UseExplorerDragMoveParams) {
  const [dragOverDirectory, setDragOverDirectory] = useState<string | null>(null);
  const [moveTarget, setMoveTarget] = useState<PendingMoveTarget | null>(null);
  const [moveDialogOpen, setMoveDialogOpen] = useState(false);
  const [moveBusy, setMoveBusy] = useState(false);
  const [moveError, setMoveError] = useState("");

  const dismissMoveDialog = useCallback(() => {
    setMoveDialogOpen(false);
    runAfterRadixOverlayClose(() => {
      setMoveTarget(null);
      setMoveError("");
    });
  }, []);

  const handleMoveDialogOpenChange = useCallback(
    (open: boolean) => {
      if (open) {
        setMoveDialogOpen(true);
      } else if (!moveBusy) {
        dismissMoveDialog();
      }
    },
    [dismissMoveDialog, moveBusy],
  );

  const handleConfirmMove = useCallback(async () => {
    const pending = moveTarget;
    if (!isElectron || !pending || !api) {
      return;
    }
    setMoveBusy(true);
    setMoveError("");
    try {
      const result = await api.moveWorkspaceEntry(
        pending.sourceRelativePath,
        pending.targetDirectoryRel,
      );
      if (result.relativePath === pending.sourceRelativePath) {
        dismissMoveDialog();
        return;
      }
      invalidateDir(parentWorkspaceRelativePath(pending.sourceRelativePath));
      invalidateDir(pending.targetDirectoryRel);
      evictExplorerPathPrefix(pending.sourceRelativePath);
      onWorkspaceEntryMoved?.(pending.sourceRelativePath, result.relativePath);
      dismissMoveDialog();
    } catch (error) {
      setMoveError(describeError(error));
    } finally {
      setMoveBusy(false);
    }
  }, [
    api,
    dismissMoveDialog,
    evictExplorerPathPrefix,
    invalidateDir,
    isElectron,
    moveTarget,
    onWorkspaceEntryMoved,
  ]);

  const handleDragStart = useCallback(
    (event: DragEvent<HTMLButtonElement>, target: WorkspaceExplorerContextTarget) => {
      if (!isElectron) {
        event.preventDefault();
        return;
      }
      event.dataTransfer.setData(
        WORKSPACE_ENTRY_DRAG_MIME,
        JSON.stringify({ relativePath: target.relativePath, kind: target.kind }),
      );
      event.dataTransfer.effectAllowed = "move";
    },
    [isElectron],
  );

  const handleDirectoryDragOver = useCallback(
    (event: DragEvent<HTMLElement>, directoryRel: string) => {
      if (!isElectron) {
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setDragOverDirectory(directoryRel);
    },
    [isElectron],
  );

  const handleClearDragOverDirectory = useCallback((directoryRel: string) => {
    setDragOverDirectory((current) => (current === directoryRel ? null : current));
  }, []);

  const handleDirectoryDrop = useCallback(
    (event: DragEvent<HTMLElement>, targetDirectoryRel: string) => {
      if (!isElectron) {
        return;
      }
      event.preventDefault();
      setDragOverDirectory(null);
      const raw = event.dataTransfer.getData(WORKSPACE_ENTRY_DRAG_MIME);
      if (!raw) {
        return;
      }
      let payload: { relativePath?: string; kind?: string };
      try {
        payload = JSON.parse(raw) as { relativePath?: string; kind?: string };
      } catch {
        return;
      }
      if (!payload.relativePath) {
        return;
      }
      const sourceRel = payload.relativePath.replace(/\\/g, "/");
      const targetDir = targetDirectoryRel.replace(/\\/g, "/");
      const sourceParent = parentWorkspaceRelativePath(sourceRel);
      if (sourceRel === targetDir || sourceParent === targetDir) {
        return;
      }
      setMoveTarget({
        sourceRelativePath: sourceRel,
        sourceName: fileBasename(sourceRel),
        targetDirectoryRel: targetDir,
        targetDirectoryLabel: targetDir === "" ? workspaceRootLabel : targetDir,
      });
      setMoveError("");
      setMoveDialogOpen(true);
    },
    [isElectron, workspaceRootLabel],
  );

  return {
    dragEnabled: isElectron,
    dragOverDirectory,
    handleClearDragOverDirectory,
    moveTarget,
    moveDialogOpen,
    moveBusy,
    moveError,
    handleMoveDialogOpenChange,
    handleConfirmMove,
    handleDragStart,
    handleDirectoryDragOver,
    handleDirectoryDrop,
  };
}
