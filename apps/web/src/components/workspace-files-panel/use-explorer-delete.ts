import { useCallback, useState } from "react";

import type { WorkspaceExplorerContextTarget } from "@/components/workspace-file-context-menu";
import type { HostApi } from "@/host-api";
import { runAfterRadixOverlayClose } from "@spiritagent/ui/overlay-motion";

import { describeError, parentWorkspaceRelativePath } from "./helpers";

export type UseExplorerDeleteParams = {
  api: HostApi | null;
  invalidateDir: (relativePath: string) => void;
  evictExplorerPathPrefix: (prefixRel: string) => void;
  onWorkspaceEntryDeleted?: (relativePath: string) => void;
};

export function useExplorerDelete({
  api,
  invalidateDir,
  evictExplorerPathPrefix,
  onWorkspaceEntryDeleted,
}: UseExplorerDeleteParams) {
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceExplorerContextTarget | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const [forceDeleteTarget, setForceDeleteTarget] = useState<WorkspaceExplorerContextTarget | null>(
    null,
  );
  const [forceDeleteReason, setForceDeleteReason] = useState("");
  const [forceDeleteBusy, setForceDeleteBusy] = useState(false);
  const [forceDeleteDialogOpen, setForceDeleteDialogOpen] = useState(false);

  const dismissDeleteDialog = useCallback(() => {
    setDeleteDialogOpen(false);
    runAfterRadixOverlayClose(() => {
      setDeleteTarget(null);
    });
  }, []);

  const dismissForceDeleteDialog = useCallback(() => {
    setForceDeleteDialogOpen(false);
    runAfterRadixOverlayClose(() => {
      setForceDeleteTarget(null);
      setForceDeleteReason("");
    });
  }, []);

  const handleDeleteDialogOpenChange = useCallback(
    (open: boolean) => {
      if (open) {
        setDeleteDialogOpen(true);
      } else if (!deleteBusy) {
        dismissDeleteDialog();
      }
    },
    [deleteBusy, dismissDeleteDialog],
  );

  const handleForceDeleteDialogOpenChange = useCallback(
    (open: boolean) => {
      if (open) {
        setForceDeleteDialogOpen(true);
      } else if (!forceDeleteBusy) {
        dismissForceDeleteDialog();
      }
    },
    [dismissForceDeleteDialog, forceDeleteBusy],
  );

  const handleDeleteRequest = useCallback((target: WorkspaceExplorerContextTarget) => {
    setDeleteTarget(target);
    setDeleteDialogOpen(true);
  }, []);

  const handleConfirmMoveToTrash = useCallback(async () => {
    const target = deleteTarget;
    if (!target || !api) {
      return;
    }
    setDeleteBusy(true);
    try {
      await api.trashWorkspaceEntry(target.relativePath);
      invalidateDir(parentWorkspaceRelativePath(target.relativePath));
      evictExplorerPathPrefix(target.relativePath);
      onWorkspaceEntryDeleted?.(target.relativePath);
      dismissDeleteDialog();
    } catch (error) {
      setDeleteDialogOpen(false);
      runAfterRadixOverlayClose(() => {
        setDeleteTarget(null);
      });
      setForceDeleteTarget(target);
      setForceDeleteReason(describeError(error));
      setForceDeleteDialogOpen(true);
    } finally {
      setDeleteBusy(false);
    }
  }, [
    api,
    deleteTarget,
    dismissDeleteDialog,
    evictExplorerPathPrefix,
    invalidateDir,
    onWorkspaceEntryDeleted,
  ]);

  const handleForceDelete = useCallback(async () => {
    const target = forceDeleteTarget;
    if (!target || !api) {
      return;
    }
    setForceDeleteBusy(true);
    try {
      await api.forceDeleteWorkspaceEntry(target.relativePath);
      invalidateDir(parentWorkspaceRelativePath(target.relativePath));
      evictExplorerPathPrefix(target.relativePath);
      onWorkspaceEntryDeleted?.(target.relativePath);
      dismissForceDeleteDialog();
    } catch (error) {
      setForceDeleteReason(describeError(error));
    } finally {
      setForceDeleteBusy(false);
    }
  }, [
    api,
    dismissForceDeleteDialog,
    evictExplorerPathPrefix,
    forceDeleteTarget,
    invalidateDir,
    onWorkspaceEntryDeleted,
  ]);

  return {
    deleteTarget,
    deleteDialogOpen,
    deleteBusy,
    handleDeleteDialogOpenChange,
    handleDeleteRequest,
    handleConfirmMoveToTrash,
    forceDeleteReason,
    forceDeleteBusy,
    forceDeleteDialogOpen,
    handleForceDeleteDialogOpenChange,
    handleForceDelete,
  };
}
