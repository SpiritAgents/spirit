import { X } from "@spiritagent/icons/x";
import { FolderOpen } from "lucide-react";
import type { MouseEvent, ReactNode, RefObject } from "react";
import { useTranslation } from "react-i18next";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@spiritagent/ui/context-menu";
import { RovingFocusGroup } from "@spiritagent/ui/roving-focus-group";
import { useRevealInExplorerLabel } from "@/components/workspace-file-context-menu";
import { useHostApi } from "@/hooks/useHostApi";
import type { SessionListItem } from "@spiritagent/api/types";

import { SessionContextMenuItems } from "./session-list-nav";
import type { SessionWorkspaceGroup } from "./types";

type WorkspaceListNavProps = {
  canRemoveWorkspace: boolean;
  canTogglePinSession: boolean;
  canRenameSession: boolean;
  canDeleteSession: boolean;
  contextMenuWorkspaceGroup: SessionWorkspaceGroup | null;
  contextMenuWorkspaceGroupRef: RefObject<SessionWorkspaceGroup | null>;
  contextMenuSession: SessionListItem | null;
  contextMenuSessionRef: RefObject<SessionListItem | null>;
  removeWorkspaceBusy?: boolean;
  renameSessionBusy?: boolean;
  deleteSessionBusy?: boolean;
  onContextMenuCapture(event: MouseEvent<HTMLElement>, canRevealInExplorer: boolean): void;
  onContextMenuCloseAutoFocus(event: Event): void;
  onRequestRemoveWorkspace(group: SessionWorkspaceGroup): void;
  onRequestRenameSession(session: SessionListItem): void;
  onRequestTogglePin(session: SessionListItem): void;
  onRequestDeleteSession(session: SessionListItem): void;
  children: ReactNode;
};

export function WorkspaceListNav({
  canRemoveWorkspace,
  canTogglePinSession,
  canRenameSession,
  canDeleteSession,
  contextMenuWorkspaceGroup,
  contextMenuWorkspaceGroupRef,
  contextMenuSession,
  contextMenuSessionRef,
  removeWorkspaceBusy,
  renameSessionBusy,
  deleteSessionBusy,
  onContextMenuCapture,
  onContextMenuCloseAutoFocus,
  onRequestRemoveWorkspace,
  onRequestRenameSession,
  onRequestTogglePin,
  onRequestDeleteSession,
  children,
}: WorkspaceListNavProps) {
  const { t } = useTranslation();
  const revealInExplorerLabel = useRevealInExplorerLabel();
  const { api, kind, ready: hostReady } = useHostApi();
  const canRevealInExplorer = kind === "electron" && hostReady && api != null;

  const canShowMenu =
    canRemoveWorkspace ||
    canTogglePinSession ||
    canRenameSession ||
    canDeleteSession ||
    canRevealInExplorer;

  const inner = (
    <RovingFocusGroup asChild orientation="vertical">
      <div
        className="min-w-0"
        onContextMenuCapture={
          canShowMenu ? (event) => onContextMenuCapture(event, canRevealInExplorer) : undefined
        }
      >
        {children}
      </div>
    </RovingFocusGroup>
  );

  if (!canShowMenu) {
    return inner;
  }

  const isWorkspaceTarget = Boolean(contextMenuWorkspaceGroup);
  const workspaceTarget = contextMenuWorkspaceGroup;
  const showRevealInExplorer =
    isWorkspaceTarget && canRevealInExplorer && Boolean(workspaceTarget?.rootPath);
  const showRemoveWorkspace = isWorkspaceTarget && canRemoveWorkspace;

  // Do not clear target in onOpenChange(false): the Content is still mounted while the Radix exit
  // animation (duration-100) runs, and clearing it immediately would flip isWorkspaceTarget to
  // false, making the final exit frames flash into "delete session". Updating on capture / delete
  // confirmation is enough.
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{inner}</ContextMenuTrigger>
      <ContextMenuContent
        aria-label={
          isWorkspaceTarget ? t("threadSidebar.workspaceActions") : t("threadSidebar.threadActions")
        }
        onCloseAutoFocus={onContextMenuCloseAutoFocus}
      >
        {showRevealInExplorer ? (
          <ContextMenuItem
            onSelect={() => {
              const group = contextMenuWorkspaceGroupRef.current ?? contextMenuWorkspaceGroup;
              const rootPath = group?.rootPath?.trim();
              if (rootPath && api) {
                void api.revealWorkspaceEntry("", rootPath);
              }
            }}
          >
            <FolderOpen aria-hidden strokeWidth={1.75} />
            {revealInExplorerLabel}
          </ContextMenuItem>
        ) : null}
        {showRevealInExplorer && showRemoveWorkspace ? <ContextMenuSeparator /> : null}
        {showRemoveWorkspace ? (
          <ContextMenuItem
            variant="destructive"
            disabled={removeWorkspaceBusy}
            onSelect={() => {
              const group = contextMenuWorkspaceGroupRef.current ?? contextMenuWorkspaceGroup;
              if (group) {
                onRequestRemoveWorkspace(group);
              }
            }}
          >
            <X aria-hidden strokeWidth={1.75} />
            {t("common.remove")}
          </ContextMenuItem>
        ) : null}
        {!isWorkspaceTarget ? (
          <SessionContextMenuItems
            canTogglePinSession={canTogglePinSession}
            canRenameSession={canRenameSession}
            canDeleteSession={canDeleteSession}
            contextMenuSession={contextMenuSession}
            contextMenuSessionRef={contextMenuSessionRef}
            renameSessionBusy={renameSessionBusy}
            deleteSessionBusy={deleteSessionBusy}
            onRequestRename={onRequestRenameSession}
            onRequestTogglePin={onRequestTogglePin}
            onRequestDelete={onRequestDeleteSession}
          />
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}
