import { useTranslation } from "react-i18next";

import { AlertDialog } from "@spiritagent/ui/alert-dialog";
import type { SessionListItem } from "@spiritagent/api/types";

import type { SessionWorkspaceGroup } from "./types";
import type { SidebarActionsAndDialogsState } from "./use-sidebar-actions-and-dialogs";

type SidebarConfirmDialogsProps = {
  actions: SidebarActionsAndDialogsState;
  workspaceGroups: SessionWorkspaceGroup[];
  workspaceSectionSessionCount: number;
  unboundSessions: SessionListItem[];
  deleteSessionBusy: boolean;
  removeWorkspaceBusy: boolean;
  sectionBulkBusy: boolean;
  onDeleteSession?: (sessionId: string) => void | Promise<void>;
  onRemoveWorkspace?: (workspacePath: string) => void | Promise<void>;
};

export function SidebarConfirmDialogs({
  actions,
  workspaceGroups,
  workspaceSectionSessionCount,
  unboundSessions,
  deleteSessionBusy,
  removeWorkspaceBusy,
  sectionBulkBusy,
  onDeleteSession,
  onRemoveWorkspace,
}: SidebarConfirmDialogsProps) {
  const { t } = useTranslation();

  return (
    <>
      <AlertDialog
        open={actions.deleteSessionDialogOpen}
        onOpenChange={(open) => {
          if (open) {
            actions.setDeleteSessionDialogOpen(true);
          } else if (!deleteSessionBusy) {
            actions.dismissDeleteSessionDialog();
          }
        }}
        title={t("threadSidebar.deleteThreadConfirmTitle", {
          name: actions.deleteTarget?.displayName ?? "",
        })}
        description={t("threadSidebar.deleteThreadConfirmDescription")}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        busy={deleteSessionBusy}
        onConfirm={async () => {
          const target = actions.deleteTarget;
          if (!target || !onDeleteSession) {
            return;
          }
          await onDeleteSession(target.sessionId);
          actions.dismissDeleteSessionDialog();
        }}
      />

      <AlertDialog
        open={actions.sectionBulkDialogOpen}
        onOpenChange={(open) => {
          if (open) {
            actions.setSectionBulkDialogOpen(true);
          } else if (!sectionBulkBusy) {
            actions.dismissSectionBulkDialog();
          }
        }}
        title={
          actions.sectionBulkTarget === "workspace-section"
            ? t("threadSidebar.removeAllWorkspacesConfirmTitle")
            : t("threadSidebar.deleteAllNoWorkspaceThreadsConfirmTitle")
        }
        description={
          actions.sectionBulkTarget === "workspace-section"
            ? t("threadSidebar.removeAllWorkspacesConfirmDescription", {
                workspaceCount: workspaceGroups.length,
                threadCount: workspaceSectionSessionCount,
              })
            : t("threadSidebar.deleteAllNoWorkspaceThreadsConfirmDescription", {
                count: unboundSessions.length,
              })
        }
        confirmLabel={
          actions.sectionBulkTarget === "workspace-section"
            ? t("common.remove")
            : t("common.delete")
        }
        cancelLabel={t("common.cancel")}
        busy={sectionBulkBusy}
        onConfirm={async () => {
          const target = actions.sectionBulkTarget;
          if (!target) {
            return;
          }
          if (target === "workspace-section") {
            if (!onRemoveWorkspace) {
              return;
            }
            for (const group of workspaceGroups) {
              await onRemoveWorkspace(group.rootPath ?? group.id);
            }
          } else if (onDeleteSession) {
            for (const session of unboundSessions) {
              await onDeleteSession(session.sessionId);
            }
          }
          actions.dismissSectionBulkDialog();
        }}
      />

      <AlertDialog
        open={actions.removeWorkspaceDialogOpen}
        onOpenChange={(open) => {
          if (open) {
            actions.setRemoveWorkspaceDialogOpen(true);
          } else if (!removeWorkspaceBusy) {
            actions.dismissRemoveWorkspaceDialog();
          }
        }}
        title={t("threadSidebar.removeWorkspaceConfirmTitle", {
          name: actions.removeWorkspaceTarget?.label ?? "",
        })}
        description={t("threadSidebar.removeWorkspaceConfirmDescription", {
          count: actions.removeWorkspaceTarget?.sessions.length ?? 0,
        })}
        confirmLabel={t("common.remove")}
        cancelLabel={t("common.cancel")}
        busy={removeWorkspaceBusy}
        onConfirm={async () => {
          const target = actions.removeWorkspaceTarget;
          if (!target || !onRemoveWorkspace) {
            return;
          }
          await onRemoveWorkspace(target.rootPath ?? target.id);
          actions.dismissRemoveWorkspaceDialog();
        }}
      />
    </>
  );
}
