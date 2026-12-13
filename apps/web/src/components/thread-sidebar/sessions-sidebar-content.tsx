import { X } from "@spiritagent/icons/x";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { useHostApi } from "@/hooks/useHostApi";
import { sidebarSessionsScrollInsetClass } from "@/lib/mask-styles";
import { cn } from "@spiritagent/ui/cn";

import { FlatSessionList } from "./flat-session-list";
import type { SessionRowActionsConfig } from "./row-action-menus";
import { SIDEBAR_SESSION_PAGE_SIZE } from "./session-grouping";
import { SessionListNav } from "./session-list-nav";
import { SidebarSectionCollapsible } from "@spiritagent/ui/chrome/thread-sidebar-primitives";
import type { SidebarActionsAndDialogsState } from "./use-sidebar-actions-and-dialogs";
import type { SidebarSessionRenameState } from "./use-sidebar-session-rename";
import type { SidebarSessionsModel } from "./use-sidebar-sessions-model";
import { WorkspaceListNav } from "./workspace-list-nav";
import { WorkspaceSessionGroupCollapsible } from "./workspace-session-group";

type SessionsSidebarContentProps = {
  model: SidebarSessionsModel;
  rename: SidebarSessionRenameState;
  actions: SidebarActionsAndDialogsState;
  disabled?: boolean;
  translucency?: boolean;
  newThreadBusy: boolean;
  renameSessionBusy: boolean;
  deleteSessionBusy: boolean;
  removeWorkspaceBusy: boolean;
  sectionBulkBusy: boolean;
  canTogglePinSession: boolean;
  canRenameSession: boolean;
  canDeleteSession: boolean;
  canRemoveWorkspace: boolean;
  unseenCompletedSessionIds?: ReadonlySet<string>;
  isSessionSelected: (sessionId: string) => boolean;
  onSelectSession: (sessionId: string) => void;
  onNewThreadInWorkspace?: (workspaceRoot: string) => void;
};

export function SessionsSidebarContent({
  model,
  rename,
  actions,
  disabled,
  translucency,
  newThreadBusy,
  renameSessionBusy,
  deleteSessionBusy,
  removeWorkspaceBusy,
  sectionBulkBusy,
  canTogglePinSession,
  canRenameSession,
  canDeleteSession,
  canRemoveWorkspace,
  unseenCompletedSessionIds,
  isSessionSelected,
  onSelectSession,
  onNewThreadInWorkspace,
}: SessionsSidebarContentProps) {
  const { t } = useTranslation();
  const { api, kind, ready: hostReady } = useHostApi();
  const showPinned = model.pinnedSessions.length > 0;
  const showWorkspaces = model.workspaceGroups.length > 0;
  const showUnbound = model.unboundSessions.length > 0;

  const sessionActions = useMemo<SessionRowActionsConfig>(
    () => ({
      canTogglePinSession,
      canRenameSession,
      canDeleteSession,
      renameSessionBusy,
      deleteSessionBusy,
      onRequestTogglePin: actions.handleTogglePin,
      onRequestRename: actions.handleRenameStartFromMenu,
      onRequestDelete: actions.handleContextMenuDelete,
      onMenuCloseAutoFocus: actions.handleContextMenuCloseAutoFocus,
    }),
    [
      actions.handleContextMenuCloseAutoFocus,
      actions.handleContextMenuDelete,
      actions.handleRenameStartFromMenu,
      actions.handleTogglePin,
      canDeleteSession,
      canRenameSession,
      canTogglePinSession,
      deleteSessionBusy,
      renameSessionBusy,
    ],
  );

  const onRevealWorkspace = useMemo(
    () =>
      kind === "electron" && hostReady && api != null
        ? (rootPath: string) => {
            void api.revealWorkspaceEntry("", rootPath);
          }
        : undefined,
    [api, hostReady, kind],
  );

  return (
    <div className={cn("min-w-0 px-1.5", sidebarSessionsScrollInsetClass)}>
      {showPinned ? (
        <SidebarSectionCollapsible
          label={t("threadSidebar.pinned")}
          expanded={model.pinnedSectionExpanded}
          disabled={disabled}
          onOpenChange={model.setPinnedSectionExpandedPersisted}
        >
          <SessionListNav
            ariaLabel={t("threadSidebar.pinned")}
            canTogglePinSession={canTogglePinSession}
            canRenameSession={canRenameSession}
            canDeleteSession={canDeleteSession}
            contextMenuSession={actions.contextMenuSession}
            contextMenuSessionRef={actions.contextMenuSessionRef}
            renameSessionBusy={renameSessionBusy}
            deleteSessionBusy={deleteSessionBusy}
            onSessionContextMenuCapture={actions.handleSessionContextMenuCapture}
            onContextMenuOpenChange={actions.handleContextMenuOpenChange}
            onContextMenuCloseAutoFocus={actions.handleContextMenuCloseAutoFocus}
            onRequestRename={actions.handleRenameStartFromMenu}
            onRequestTogglePin={actions.handleTogglePin}
            onRequestDelete={actions.handleContextMenuDelete}
          >
            <FlatSessionList
              sessions={model.pinnedSessions}
              visibleCount={model.pinnedVisibleCount}
              loadMoreTabStopId="pinned-load-more"
              disabled={disabled}
              translucency={translucency}
              unseenCompletedSessionIds={unseenCompletedSessionIds}
              canRenameSession={canRenameSession}
              rename={rename}
              sessionActions={sessionActions}
              isSessionSelected={isSessionSelected}
              onSelectSession={onSelectSession}
              onLoadMore={model.loadMorePinnedSessions}
            />
          </SessionListNav>
        </SidebarSectionCollapsible>
      ) : null}
      {showPinned && (showWorkspaces || showUnbound) ? <div className="h-2" aria-hidden /> : null}
      {showWorkspaces ? (
        <SidebarSectionCollapsible
          label={t("threadSidebar.workspaces")}
          expanded={model.workspaceSectionExpanded}
          disabled={disabled}
          onOpenChange={model.setWorkspaceSectionExpandedPersisted}
          contextMenu={
            canRemoveWorkspace
              ? {
                  ariaLabel: t("threadSidebar.sectionActions"),
                  itemLabel: t("common.remove"),
                  icon: <X aria-hidden strokeWidth={1.75} />,
                  disabled: sectionBulkBusy || model.workspaceSectionHasBusySession,
                  disabledTitle: model.workspaceSectionHasBusySession
                    ? t("threadSidebar.cannotRemoveBusyInSection")
                    : undefined,
                  onSelect: () => {
                    actions.openSectionBulkDialog("workspace-section");
                  },
                }
              : undefined
          }
        >
          <WorkspaceListNav
            canRemoveWorkspace={canRemoveWorkspace}
            canTogglePinSession={canTogglePinSession}
            canRenameSession={canRenameSession}
            canDeleteSession={canDeleteSession}
            contextMenuWorkspaceGroup={actions.contextMenuWorkspaceGroup}
            contextMenuWorkspaceGroupRef={actions.contextMenuWorkspaceGroupRef}
            contextMenuSession={actions.contextMenuSession}
            contextMenuSessionRef={actions.contextMenuSessionRef}
            removeWorkspaceBusy={removeWorkspaceBusy}
            renameSessionBusy={renameSessionBusy}
            deleteSessionBusy={deleteSessionBusy}
            onContextMenuCapture={actions.handleWorkspaceContextMenuCapture}
            onContextMenuCloseAutoFocus={actions.handleContextMenuCloseAutoFocus}
            onRequestRemoveWorkspace={actions.handleWorkspaceContextMenuRemove}
            onRequestRenameSession={actions.handleRenameStartFromMenu}
            onRequestTogglePin={actions.handleTogglePin}
            onRequestDeleteSession={actions.handleContextMenuDelete}
          >
            {model.workspaceGroups.map((group) => {
              const expanded = model.collapsedWorkspaceIds[group.id] !== false;
              const visibleCount =
                model.visibleCountByWorkspaceGroupId[group.id] ?? SIDEBAR_SESSION_PAGE_SIZE;
              const visibleSessions = group.sessions.slice(0, visibleCount);
              const hiddenSessionCount = group.sessions.length - visibleSessions.length;

              return (
                <WorkspaceSessionGroupCollapsible
                  key={group.id}
                  group={group}
                  expanded={expanded}
                  disabled={disabled}
                  translucency={translucency}
                  visibleSessions={visibleSessions}
                  hiddenSessionCount={hiddenSessionCount}
                  unseenCompletedSessionIds={unseenCompletedSessionIds}
                  isSessionSelected={isSessionSelected}
                  onOpenChange={(open) => {
                    if (disabled) {
                      return;
                    }
                    model.setWorkspaceGroupExpanded(group.id, open);
                  }}
                  onSelectSession={onSelectSession}
                  onLoadMore={() =>
                    model.loadMoreWorkspaceGroupSessions(group.id, group.sessions.length)
                  }
                  onNewThreadInWorkspace={onNewThreadInWorkspace}
                  newThreadBusy={newThreadBusy}
                  renamingSessionId={rename.renamingSessionId}
                  renameValue={rename.renameValue}
                  onRenameValueChange={rename.setRenameValue}
                  onRenameCommit={rename.commitRename}
                  onRenameCancel={rename.handleRenameCancel}
                  onRenameStart={rename.handleRenameStart}
                  canRenameSession={canRenameSession}
                  sessionActions={sessionActions}
                  canRemoveWorkspace={canRemoveWorkspace}
                  removeWorkspaceBusy={removeWorkspaceBusy}
                  onRevealWorkspace={onRevealWorkspace}
                  onRequestRemoveWorkspace={actions.handleWorkspaceContextMenuRemove}
                  onMenuCloseAutoFocus={actions.handleContextMenuCloseAutoFocus}
                  groupNodeRef={(node) =>
                    model.workspaceGroupReorder.registerGroupNode(group.id, node)
                  }
                  headerPointerHandlers={model.workspaceGroupReorder.getHeaderPointerHandlers(
                    group.id,
                  )}
                  onHeaderClickCapture={model.workspaceGroupReorder.handleHeaderClickCapture}
                  isDragging={model.workspaceGroupReorder.draggingGroupId === group.id}
                  isPressing={model.workspaceGroupReorder.pressingGroupId === group.id}
                  workspaceReorderActive={model.workspaceGroupReorder.draggingGroupId !== null}
                />
              );
            })}
          </WorkspaceListNav>
        </SidebarSectionCollapsible>
      ) : null}
      {showWorkspaces && showUnbound ? <div className="h-2" aria-hidden /> : null}
      {showUnbound ? (
        <SidebarSectionCollapsible
          label={t("threadSidebar.noWorkspaceThreads")}
          expanded={model.noWorkspaceSectionExpanded}
          disabled={disabled}
          headerClassName="pt-1"
          onOpenChange={model.setNoWorkspaceSectionExpandedPersisted}
          contextMenu={
            canDeleteSession
              ? {
                  ariaLabel: t("threadSidebar.sectionActions"),
                  itemLabel: t("common.delete"),
                  disabled: sectionBulkBusy || model.noWorkspaceSectionHasBusySession,
                  disabledTitle: model.noWorkspaceSectionHasBusySession
                    ? t("threadSidebar.cannotDeleteBusyInSection")
                    : undefined,
                  onSelect: () => {
                    actions.openSectionBulkDialog("no-workspace-section");
                  },
                }
              : undefined
          }
        >
          <SessionListNav
            ariaLabel={t("threadSidebar.noWorkspaceThreads")}
            canTogglePinSession={canTogglePinSession}
            canRenameSession={canRenameSession}
            canDeleteSession={canDeleteSession}
            contextMenuSession={actions.contextMenuSession}
            contextMenuSessionRef={actions.contextMenuSessionRef}
            renameSessionBusy={renameSessionBusy}
            deleteSessionBusy={deleteSessionBusy}
            onSessionContextMenuCapture={actions.handleSessionContextMenuCapture}
            onContextMenuOpenChange={actions.handleContextMenuOpenChange}
            onContextMenuCloseAutoFocus={actions.handleContextMenuCloseAutoFocus}
            onRequestRename={actions.handleRenameStartFromMenu}
            onRequestTogglePin={actions.handleTogglePin}
            onRequestDelete={actions.handleContextMenuDelete}
          >
            <FlatSessionList
              sessions={model.unboundSessions}
              visibleCount={model.unboundVisibleCount}
              loadMoreTabStopId="unbound-load-more"
              disabled={disabled}
              translucency={translucency}
              unseenCompletedSessionIds={unseenCompletedSessionIds}
              canRenameSession={canRenameSession}
              rename={rename}
              sessionActions={sessionActions}
              isSessionSelected={isSessionSelected}
              onSelectSession={onSelectSession}
              onLoadMore={model.loadMoreUnboundSessions}
            />
          </SessionListNav>
        </SidebarSectionCollapsible>
      ) : null}
    </div>
  );
}
