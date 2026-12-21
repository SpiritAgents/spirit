import { X } from "@spiritagent/icons/x";
import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import { sidebarSessionsScrollInsetClass } from "@/lib/mask-styles";
import { cn } from "@spiritagent/ui/cn";

import { FlatSessionList } from "./flat-session-list";
import { SIDEBAR_SESSION_PAGE_SIZE } from "./session-grouping";
import { SessionListNav } from "./session-list-nav";
import { SidebarSectionCollapsible } from "@spiritagent/ui/chrome/thread-sidebar-primitives";
import type { SessionWorkspaceGroup } from "./types";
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

function findRenamingSectionTarget(
  renamingSessionId: string | null,
  pinnedSessions: readonly { sessionId: string }[],
  unboundSessions: readonly { sessionId: string }[],
  workspaceGroups: readonly SessionWorkspaceGroup[],
): { kind: "pinned" } | { kind: "unbound" } | { kind: "workspace"; groupId: string } | null {
  if (!renamingSessionId) {
    return null;
  }
  for (const session of pinnedSessions) {
    if (session.sessionId === renamingSessionId) {
      return { kind: "pinned" };
    }
  }
  for (const session of unboundSessions) {
    if (session.sessionId === renamingSessionId) {
      return { kind: "unbound" };
    }
  }
  for (const group of workspaceGroups) {
    for (const session of group.sessions) {
      if (session.sessionId === renamingSessionId) {
        return { kind: "workspace", groupId: group.id };
      }
    }
  }
  return null;
}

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
  const showPinned = model.pinnedSessions.length > 0;
  const showWorkspaces = model.workspaceGroups.length > 0;
  const showUnbound = model.unboundSessions.length > 0;

  const sessionByIdRef = useRef(model.sessionById);
  const renameStartRef = useRef(rename.handleRenameStart);
  useLayoutEffect(() => {
    sessionByIdRef.current = model.sessionById;
    renameStartRef.current = rename.handleRenameStart;
  }, [model.sessionById, rename.handleRenameStart]);

  const handleRenameStartById = useCallback((sessionId: string) => {
    const session = sessionByIdRef.current.get(sessionId);
    if (session) {
      renameStartRef.current(session);
    }
  }, []);

  const { pinnedSessions, unboundSessions, workspaceGroups } = model;
  const { renamingSessionId } = rename;
  const renamingTarget = useMemo(
    () =>
      findRenamingSectionTarget(
        renamingSessionId,
        pinnedSessions,
        unboundSessions,
        workspaceGroups,
      ),
    [pinnedSessions, renamingSessionId, unboundSessions, workspaceGroups],
  );
  const isRenamingPinned = renamingTarget?.kind === "pinned";
  const isRenamingUnbound = renamingTarget?.kind === "unbound";
  const renamingWorkspaceGroupId =
    renamingTarget?.kind === "workspace" ? renamingTarget.groupId : null;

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
              renamingSessionId={isRenamingPinned ? rename.renamingSessionId : null}
              renameValue={isRenamingPinned ? rename.renameValue : undefined}
              onRenameValueChange={isRenamingPinned ? rename.setRenameValue : undefined}
              onRenameCommit={isRenamingPinned ? rename.commitRename : undefined}
              onRenameCancel={isRenamingPinned ? rename.handleRenameCancel : undefined}
              onRenameStart={canRenameSession ? handleRenameStartById : undefined}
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
              const isRenamingInGroup = renamingWorkspaceGroupId === group.id;

              return (
                <WorkspaceSessionGroupCollapsible
                  key={group.id}
                  group={group}
                  expanded={expanded}
                  disabled={disabled}
                  translucency={translucency}
                  visibleCount={visibleCount}
                  unseenCompletedSessionIds={unseenCompletedSessionIds}
                  isSessionSelected={isSessionSelected}
                  onOpenChange={model.setWorkspaceGroupExpanded}
                  onSelectSession={onSelectSession}
                  onLoadMore={model.loadMoreWorkspaceGroupSessions}
                  onNewThreadInWorkspace={onNewThreadInWorkspace}
                  newThreadBusy={newThreadBusy}
                  renamingSessionId={isRenamingInGroup ? rename.renamingSessionId : null}
                  renameValue={isRenamingInGroup ? rename.renameValue : undefined}
                  onRenameValueChange={isRenamingInGroup ? rename.setRenameValue : undefined}
                  onRenameCommit={isRenamingInGroup ? rename.commitRename : undefined}
                  onRenameCancel={isRenamingInGroup ? rename.handleRenameCancel : undefined}
                  onRenameStart={canRenameSession ? handleRenameStartById : undefined}
                  canRenameSession={canRenameSession}
                  onRegisterGroupNode={model.workspaceGroupReorder.registerGroupNode}
                  getHeaderPointerHandlers={model.workspaceGroupReorder.getHeaderPointerHandlers}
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
              renamingSessionId={isRenamingUnbound ? rename.renamingSessionId : null}
              renameValue={isRenamingUnbound ? rename.renameValue : undefined}
              onRenameValueChange={isRenamingUnbound ? rename.setRenameValue : undefined}
              onRenameCommit={isRenamingUnbound ? rename.commitRename : undefined}
              onRenameCancel={isRenamingUnbound ? rename.handleRenameCancel : undefined}
              onRenameStart={canRenameSession ? handleRenameStartById : undefined}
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
