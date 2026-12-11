import { Pencil } from "@spiritagent/icons/pencil";
import { Pin } from "@spiritagent/icons/pin";
import { PinSlash } from "@spiritagent/icons/pin-slash";
import { Trash2 } from "lucide-react";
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
import type { SessionListItem } from "@spiritagent/api/types";

export type SessionContextMenuItemsProps = {
  canTogglePinSession: boolean;
  canRenameSession: boolean;
  canDeleteSession: boolean;
  contextMenuSession: SessionListItem | null;
  contextMenuSessionRef: RefObject<SessionListItem | null>;
  renameSessionBusy?: boolean;
  deleteSessionBusy?: boolean;
  onRequestRename(session: SessionListItem): void;
  onRequestTogglePin(session: SessionListItem): void;
  onRequestDelete(session: SessionListItem): void;
};

export function SessionContextMenuItems({
  canTogglePinSession,
  canRenameSession,
  canDeleteSession,
  contextMenuSession,
  contextMenuSessionRef,
  renameSessionBusy,
  deleteSessionBusy,
  onRequestRename,
  onRequestTogglePin,
  onRequestDelete,
}: SessionContextMenuItemsProps) {
  const { t } = useTranslation();
  const busy = contextMenuSession?.isBusy === true;
  const togglePinTargetPinned = typeof contextMenuSession?.pinnedAtUnixMs === "number";
  const togglePinLabel = togglePinTargetPinned
    ? t("threadSidebar.unpinThread")
    : t("threadSidebar.pinThread");

  return (
    <>
      {canTogglePinSession ? (
        <ContextMenuItem
          onSelect={() => {
            const session = contextMenuSessionRef.current ?? contextMenuSession;
            if (session) {
              onRequestTogglePin(session);
            }
          }}
        >
          {togglePinTargetPinned ? (
            <PinSlash aria-hidden strokeWidth={1.75} />
          ) : (
            <Pin aria-hidden strokeWidth={1.75} />
          )}
          {togglePinLabel}
        </ContextMenuItem>
      ) : null}
      {canRenameSession ? (
        <ContextMenuItem
          disabled={renameSessionBusy || busy}
          title={busy ? t("threadSidebar.cannotRenameBusyThread") : undefined}
          onSelect={() => {
            const session = contextMenuSessionRef.current ?? contextMenuSession;
            if (session) {
              onRequestRename(session);
            }
          }}
        >
          <Pencil aria-hidden strokeWidth={1.75} />
          {t("threadSidebar.renameThread")}
        </ContextMenuItem>
      ) : null}
      {(canTogglePinSession || canRenameSession) && canDeleteSession ? (
        <ContextMenuSeparator />
      ) : null}
      {canDeleteSession ? (
        <ContextMenuItem
          variant="destructive"
          disabled={deleteSessionBusy || busy}
          title={busy ? t("threadSidebar.cannotDeleteBusyThread") : undefined}
          onSelect={() => {
            const session = contextMenuSessionRef.current ?? contextMenuSession;
            if (session) {
              onRequestDelete(session);
            }
          }}
        >
          <Trash2 aria-hidden strokeWidth={1.75} />
          {t("common.delete")}
        </ContextMenuItem>
      ) : null}
    </>
  );
}

type SessionListNavProps = SessionContextMenuItemsProps & {
  ariaLabel: string;
  onSessionContextMenuCapture(event: MouseEvent<HTMLElement>): void;
  onContextMenuOpenChange(open: boolean): void;
  onContextMenuCloseAutoFocus(event: Event): void;
  children: ReactNode;
};

export function SessionListNav({
  ariaLabel,
  canTogglePinSession,
  canRenameSession,
  canDeleteSession,
  contextMenuSession,
  contextMenuSessionRef,
  renameSessionBusy,
  deleteSessionBusy,
  onSessionContextMenuCapture,
  onContextMenuOpenChange,
  onContextMenuCloseAutoFocus,
  onRequestRename,
  onRequestTogglePin,
  onRequestDelete,
  children,
}: SessionListNavProps) {
  const { t } = useTranslation();
  const canSessionContextMenu = canTogglePinSession || canRenameSession || canDeleteSession;

  const nav = (
    <RovingFocusGroup asChild orientation="vertical" tabIndex={-1}>
      <nav
        className="flex min-w-0 flex-col gap-0.5"
        aria-label={ariaLabel}
        onContextMenuCapture={canSessionContextMenu ? onSessionContextMenuCapture : undefined}
      >
        {children}
      </nav>
    </RovingFocusGroup>
  );

  if (!canSessionContextMenu) {
    return nav;
  }

  return (
    <ContextMenu onOpenChange={onContextMenuOpenChange}>
      <ContextMenuTrigger asChild>{nav}</ContextMenuTrigger>
      <ContextMenuContent
        aria-label={t("threadSidebar.threadActions")}
        onCloseAutoFocus={onContextMenuCloseAutoFocus}
      >
        <SessionContextMenuItems
          canTogglePinSession={canTogglePinSession}
          canRenameSession={canRenameSession}
          canDeleteSession={canDeleteSession}
          contextMenuSession={contextMenuSession}
          contextMenuSessionRef={contextMenuSessionRef}
          renameSessionBusy={renameSessionBusy}
          deleteSessionBusy={deleteSessionBusy}
          onRequestRename={onRequestRename}
          onRequestTogglePin={onRequestTogglePin}
          onRequestDelete={onRequestDelete}
        />
      </ContextMenuContent>
    </ContextMenu>
  );
}
