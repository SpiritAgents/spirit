import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { X } from "@spiritagent/icons/x";
import { CircleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { sidebarSessionsScrollInsetClass } from "@/lib/mask-styles";
import { Button } from "@spiritagent/ui/button";
import { cn } from "@spiritagent/ui/cn";

import { FlatSessionList } from "./flat-session-list";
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
  sessionsLoadError?: boolean;
  onRetryLoadSessions?: () => void | Promise<void>;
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
  sessionsLoadError = false,
  onRetryLoadSessions,
  isSessionSelected,
  onSelectSession,
  onNewThreadInWorkspace,
}: SessionsSidebarContentProps) {
  const { t } = useTranslation();
  const [retryingSessions, setRetryingSessions] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleRetryLoadSessions = async () => {
    if (!onRetryLoadSessions || retryingSessions || disabled) {
      return;
    }
    setRetryingSessions(true);
    try {
      await onRetryLoadSessions();
    } catch {
      // Runtime owns error state; avoid unhandled rejections on retry.
    } finally {
      if (mountedRef.current) {
        setRetryingSessions(false);
      }
    }
  };

  const showPinned = model.pinnedSessions.length > 0;
  const showWorkspaces = model.workspaceGroups.length > 0;
  const showUnbound = model.unboundSessions.length > 0;

  return (
    <div className={cn("min-w-0 px-1.5", sidebarSessionsScrollInsetClass)}>
      {sessionsLoadError ? (
        <div
          role="alert"
          className="mx-1 my-2 flex flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-xs text-foreground"
        >
          <div className="flex items-start gap-1.5">
            <CircleAlert
              className="mt-0.5 size-3.5 shrink-0 text-destructive"
              strokeWidth={1.75}
              aria-hidden
            />
            <span className="min-w-0 leading-relaxed">{t("threadSidebar.sessionsLoadError")}</span>
          </div>
          {onRetryLoadSessions ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="w-full"
              disabled={disabled || retryingSessions}
              onClick={() => void handleRetryLoadSessions()}
            >
              {retryingSessions ? (
                <LoaderCircle
                  className="size-3.5 animate-spin motion-reduce:animate-none"
                  strokeWidth={1.75}
                  aria-hidden
                />
              ) : null}
              {t("common.retry")}
            </Button>
          ) : null}
        </div>
      ) : null}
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
            ariaLabel={t("threadSidebar.workspaceThreadsAria")}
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
