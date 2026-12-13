import { Ellipsis } from "@spiritagent/icons/ellipsis";
import { Pencil } from "@spiritagent/icons/pencil";
import { Pin } from "@spiritagent/icons/pin";
import { PinSlash } from "@spiritagent/icons/pin-slash";
import { X } from "@spiritagent/icons/x";
import { FolderOpen, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { useRevealInExplorerLabel } from "@/components/workspace-file-context-menu";
import type { SessionListItem } from "@spiritagent/api/types";
import { Button } from "@spiritagent/ui/button";
import {
  sidebarInteractionMotionClass,
  sidebarItemDefaultTextClass,
  sidebarItemHoverClass,
} from "@spiritagent/ui/chrome/sidebar-styles";
import { cn } from "@spiritagent/ui/cn";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@spiritagent/ui/dropdown-menu";
import { RovingFocusAction } from "@spiritagent/ui/roving-focus-group";

import type { SessionWorkspaceGroup } from "./types";

export type SessionRowActionsConfig = {
  canTogglePinSession: boolean;
  canRenameSession: boolean;
  canDeleteSession: boolean;
  renameSessionBusy?: boolean;
  deleteSessionBusy?: boolean;
  onRequestTogglePin(session: SessionListItem): void;
  onRequestRename(session: SessionListItem): void;
  onRequestDelete(session: SessionListItem): void;
  onMenuCloseAutoFocus?: (event: Event) => void;
};

export function SessionRowActionsMenu({
  session,
  disabled,
  translucency,
  actions,
}: {
  session: SessionListItem;
  disabled?: boolean;
  translucency?: boolean;
  actions: SessionRowActionsConfig;
}) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);

  const hasActions =
    actions.canTogglePinSession || actions.canRenameSession || actions.canDeleteSession;
  if (!hasActions) {
    return null;
  }

  const busy = session.isBusy === true;
  const isPinned = typeof session.pinnedAtUnixMs === "number";
  const togglePinLabel = isPinned ? t("threadSidebar.unpinThread") : t("threadSidebar.pinThread");

  return (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger asChild>
        <RovingFocusAction tabStopId={`session:${session.sessionId}`}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            data-session-actions-trigger=""
            disabled={disabled}
            aria-label={t("threadSidebar.threadActions")}
            className={cn(
              "mr-0.5 size-6 shrink-0 focus-visible:ring-2 focus-visible:ring-inset",
              menuOpen
                ? "pointer-events-auto visible"
                : "pointer-events-none invisible [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:visible group-hover/session-row:pointer-events-auto group-hover/session-row:visible group-focus-within/session-row:pointer-events-auto group-focus-within/session-row:visible",
              sidebarItemDefaultTextClass,
              sidebarInteractionMotionClass,
              sidebarItemHoverClass(translucency),
            )}
          >
            <Ellipsis className="size-3.5" aria-hidden strokeWidth={1.75} />
          </Button>
        </RovingFocusAction>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        sideOffset={4}
        aria-label={t("threadSidebar.threadActions")}
        onCloseAutoFocus={actions.onMenuCloseAutoFocus}
      >
        {actions.canTogglePinSession ? (
          <DropdownMenuItem onSelect={() => actions.onRequestTogglePin(session)}>
            {isPinned ? (
              <PinSlash aria-hidden strokeWidth={1.75} />
            ) : (
              <Pin aria-hidden strokeWidth={1.75} />
            )}
            {togglePinLabel}
          </DropdownMenuItem>
        ) : null}
        {actions.canRenameSession ? (
          <DropdownMenuItem
            disabled={actions.renameSessionBusy || busy}
            title={busy ? t("threadSidebar.cannotRenameBusyThread") : undefined}
            onSelect={() => actions.onRequestRename(session)}
          >
            <Pencil aria-hidden strokeWidth={1.75} />
            {t("threadSidebar.renameThread")}
          </DropdownMenuItem>
        ) : null}
        {(actions.canTogglePinSession || actions.canRenameSession) && actions.canDeleteSession ? (
          <DropdownMenuSeparator />
        ) : null}
        {actions.canDeleteSession ? (
          <DropdownMenuItem
            variant="destructive"
            disabled={actions.deleteSessionBusy || busy}
            title={busy ? t("threadSidebar.cannotDeleteBusyThread") : undefined}
            onSelect={() => actions.onRequestDelete(session)}
          >
            <Trash2 aria-hidden strokeWidth={1.75} />
            {t("common.delete")}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function WorkspaceRowActionsMenu({
  group,
  disabled,
  translucency,
  rowHovered,
  canRemoveWorkspace,
  removeWorkspaceBusy,
  onRevealWorkspace,
  onRequestRemoveWorkspace,
  onMenuCloseAutoFocus,
}: {
  group: SessionWorkspaceGroup;
  disabled?: boolean;
  translucency?: boolean;
  rowHovered: boolean;
  canRemoveWorkspace: boolean;
  removeWorkspaceBusy?: boolean;
  onRevealWorkspace?: (rootPath: string) => void;
  onRequestRemoveWorkspace?: (group: SessionWorkspaceGroup) => void;
  onMenuCloseAutoFocus?: (event: Event) => void;
}) {
  const { t } = useTranslation();
  const revealInExplorerLabel = useRevealInExplorerLabel();
  const [menuOpen, setMenuOpen] = useState(false);

  const rootPath = group.rootPath?.trim() ?? "";
  const showRevealInExplorer = Boolean(onRevealWorkspace && rootPath);
  const showRemoveWorkspace = Boolean(canRemoveWorkspace && onRequestRemoveWorkspace);
  if (!showRevealInExplorer && !showRemoveWorkspace) {
    return null;
  }

  return (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger asChild>
        <RovingFocusAction tabStopId={`workspace:${group.id}`}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            data-workspace-actions-trigger=""
            disabled={disabled}
            aria-label={t("threadSidebar.workspaceActions")}
            className={cn(
              "mr-0.5 size-6 shrink-0 focus-visible:ring-2 focus-visible:ring-inset",
              rowHovered || menuOpen
                ? "pointer-events-auto visible"
                : "pointer-events-none invisible [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:visible group-hover/workspace-row:pointer-events-auto group-hover/workspace-row:visible group-focus-within/workspace-row:pointer-events-auto group-focus-within/workspace-row:visible",
              sidebarItemDefaultTextClass,
              sidebarInteractionMotionClass,
              sidebarItemHoverClass(translucency),
            )}
          >
            <Ellipsis className="size-3.5" aria-hidden strokeWidth={1.75} />
          </Button>
        </RovingFocusAction>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        sideOffset={4}
        aria-label={t("threadSidebar.workspaceActions")}
        onCloseAutoFocus={onMenuCloseAutoFocus}
      >
        {showRevealInExplorer ? (
          <DropdownMenuItem onSelect={() => onRevealWorkspace?.(rootPath)}>
            <FolderOpen aria-hidden strokeWidth={1.75} />
            {revealInExplorerLabel}
          </DropdownMenuItem>
        ) : null}
        {showRevealInExplorer && showRemoveWorkspace ? <DropdownMenuSeparator /> : null}
        {showRemoveWorkspace ? (
          <DropdownMenuItem
            variant="destructive"
            disabled={removeWorkspaceBusy}
            onSelect={() => onRequestRemoveWorkspace?.(group)}
          >
            <X aria-hidden strokeWidth={1.75} />
            {t("common.remove")}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
