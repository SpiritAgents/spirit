import { useTranslation } from "react-i18next";

import {
  useMoveToTrashLabel,
  type WorkspaceExplorerContextTarget,
} from "@/components/workspace-file-context-menu";
import { AlertDialog } from "@spiritagent/ui/alert-dialog";

import { workspacePlatformKey } from "./helpers";
import type { PendingMoveTarget } from "./types";

export type ExplorerDeleteDialogState = {
  deleteDialogOpen: boolean;
  deleteBusy: boolean;
  deleteTarget: WorkspaceExplorerContextTarget | null;
  handleDeleteDialogOpenChange: (open: boolean) => void;
  handleConfirmMoveToTrash: () => Promise<void>;
  forceDeleteDialogOpen: boolean;
  forceDeleteBusy: boolean;
  forceDeleteReason: string;
  handleForceDeleteDialogOpenChange: (open: boolean) => void;
  handleForceDelete: () => Promise<void>;
};

export type ExplorerMoveDialogState = {
  moveDialogOpen: boolean;
  moveBusy: boolean;
  moveTarget: PendingMoveTarget | null;
  moveError: string;
  handleMoveDialogOpenChange: (open: boolean) => void;
  handleConfirmMove: () => Promise<void>;
};

export type ExplorerDialogsProps = {
  deleteState: ExplorerDeleteDialogState;
  moveState: ExplorerMoveDialogState;
};

export function ExplorerDialogs({ deleteState, moveState }: ExplorerDialogsProps) {
  const { t } = useTranslation();
  const moveToTrashLabel = useMoveToTrashLabel();

  return (
    <>
      <AlertDialog
        open={deleteState.deleteDialogOpen}
        onOpenChange={deleteState.handleDeleteDialogOpenChange}
        title={t("workspace.deleteEntryConfirmTitle", {
          name: deleteState.deleteTarget?.name ?? "",
        })}
        description={t(workspacePlatformKey("workspace.deleteEntryConfirmDescription"))}
        confirmLabel={moveToTrashLabel}
        cancelLabel={t("common.cancel")}
        busy={deleteState.deleteBusy}
        onConfirm={() => deleteState.handleConfirmMoveToTrash()}
      />

      <AlertDialog
        open={moveState.moveDialogOpen}
        onOpenChange={moveState.handleMoveDialogOpenChange}
        title={t("workspace.moveEntryConfirmTitle", {
          name: moveState.moveTarget?.sourceName ?? "",
        })}
        description={
          <>
            {t("workspace.moveEntryConfirmDescription", {
              folder: moveState.moveTarget?.targetDirectoryLabel ?? "",
            })}
            {moveState.moveError ? (
              <span className="mt-2 block text-destructive/90" role="alert">
                {moveState.moveError}
              </span>
            ) : null}
          </>
        }
        confirmLabel={t("workspace.move")}
        cancelLabel={t("common.cancel")}
        variant="default"
        busy={moveState.moveBusy}
        onConfirm={() => moveState.handleConfirmMove()}
      />

      <AlertDialog
        open={deleteState.forceDeleteDialogOpen}
        onOpenChange={deleteState.handleForceDeleteDialogOpenChange}
        title={t("workspace.forceDeleteConfirmTitle")}
        description={t("workspace.forceDeleteConfirmDescription", {
          reason: deleteState.forceDeleteReason,
        })}
        confirmLabel={t("workspace.forceDelete")}
        cancelLabel={t("common.cancel")}
        busy={deleteState.forceDeleteBusy}
        onConfirm={() => deleteState.handleForceDelete()}
      />
    </>
  );
}
