import { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";

import { ScrollArea } from "@spiritagent/ui/scroll-area";
import { cn } from "@spiritagent/ui/cn";

import {
  SessionsSidebarFooter,
  SessionsSidebarHeader,
} from "./thread-sidebar/sessions-sidebar-chrome";
import { SessionsSidebarContent } from "./thread-sidebar/sessions-sidebar-content";
import { SettingsSearchField, SettingsSearchResults } from "./thread-sidebar/settings-search-menu";
import { SettingsSidebarHeader, SettingsSidebarNav } from "./thread-sidebar/settings-sidebar-nav";
import { SidebarConfirmDialogs } from "./thread-sidebar/sidebar-confirm-dialogs";
import { sidebarScrollAreaMaskStyle } from "@spiritagent/ui/chrome/sidebar-styles";
import { useSidebarScrollFade } from "@spiritagent/ui/chrome/use-sidebar-scroll-fade";
import type { SettingsSidebarTab, ThreadSidebarProps } from "./thread-sidebar/types";
import { useSettingsSearch } from "./thread-sidebar/use-settings-search";
import { useSidebarActionsAndDialogs } from "./thread-sidebar/use-sidebar-actions-and-dialogs";
import { useSidebarSessionRename } from "./thread-sidebar/use-sidebar-session-rename";
import { useSidebarSessionsModel } from "./thread-sidebar/use-sidebar-sessions-model";

export type { SettingsSidebarTab };

function ThreadSidebarInner({
  className,
  narrow,
  mode = "sessions",
  userHomeDirectory,
  sessions,
  activeSessionId,
  onSelectSession,
  onNewThread,
  onNewThreadInWorkspace,
  onOpenMarketplace,
  extensionPages = [],
  onOpenExtensionPage,
  onOpenSettings,
  onBackToSessions,
  marketplaceActive = false,
  activeExtensionPage,
  settingsTab = "models",
  extensionSettingsId = null,
  extensionSettingsItems = [],
  onSettingsTabChange,
  onExtensionSettingsChange,
  settingsItemSource,
  settingsSearchAutoFocus = true,
  onSettingsSearchSelect,
  translucency,
  newThreadBusy = false,
  deleteSessionBusy = false,
  onDeleteSession,
  renameSessionBusy = false,
  onRenameSession,
  onTogglePinSession,
  removeWorkspaceBusy = false,
  onRemoveWorkspace,
  disabled,
  unseenCompletedSessionIds,
}: ThreadSidebarProps) {
  const { t } = useTranslation();
  const settingsMode = mode === "settings";

  const model = useSidebarSessionsModel({
    sessions,
    userHomeDirectory,
    activeSessionId,
    disabled,
    settingsMode,
  });

  const canDeleteSession = Boolean(onDeleteSession) && !disabled;
  const canRenameSession = Boolean(onRenameSession) && !disabled;
  const canTogglePinSession = Boolean(onTogglePinSession) && !disabled;
  const canRemoveWorkspace = Boolean(onRemoveWorkspace) && !disabled;
  const sectionBulkBusy = deleteSessionBusy || removeWorkspaceBusy;

  const rename = useSidebarSessionRename({
    sessionById: model.sessionById,
    onRenameSession,
  });

  const actions = useSidebarActionsAndDialogs({
    sessionById: model.sessionById,
    workspaceGroupById: model.workspaceGroupById,
    canDeleteSession,
    canRenameSession,
    canTogglePinSession,
    canRemoveWorkspace,
    onStartRename: rename.handleRenameStart,
    onTogglePinSession,
  });

  const isSessionSelected = useCallback(
    (sessionId: string) =>
      !marketplaceActive &&
      !activeExtensionPage &&
      !newThreadBusy &&
      activeSessionId !== null &&
      sessionId === activeSessionId,
    [activeSessionId, activeExtensionPage, marketplaceActive, newThreadBusy],
  );

  const isActiveSessionInSidebar =
    activeSessionId !== null && sessions.some((session) => session.sessionId === activeSessionId);

  // The New Thread item is the sidebar's location indicator whenever the current
  // location is not a listed session. It must hold through a frozen navigation
  // window — busy state never factors in, or the indicator would die at click
  // time while the page is still frozen on the previous content.
  const newThreadNavActive =
    !marketplaceActive && !activeExtensionPage && (newThreadBusy || !isActiveSessionInSidebar);

  const settingsSearch = useSettingsSearch({
    enabled: settingsMode && !narrow,
    source: settingsItemSource,
    onSelect: onSettingsSearchSelect,
  });

  const suppressScrollFade = !settingsMode && narrow;
  const scrollFadeLayoutKey = JSON.stringify([
    translucency,
    settingsTab,
    extensionSettingsId,
    extensionSettingsItems.length,
    extensionPages.length,
    sessions.length,
    model.pinnedSessions.length,
    model.workspaceGroups.length,
    model.unboundSessions.length,
    model.collapsedWorkspaceIds,
    model.pinnedSectionExpanded,
    model.workspaceSectionExpanded,
    model.noWorkspaceSectionExpanded,
  ]);
  const { scrollFadeRegionRef, scrollEdgeFades } = useSidebarScrollFade(
    suppressScrollFade,
    scrollFadeLayoutKey,
  );

  return (
    <aside
      className={cn(
        "flex h-full w-full min-w-0 flex-col overflow-hidden text-chrome-secondary-label",
        translucency ? "bg-transparent" : "bg-chrome-background",
        className,
      )}
      data-narrow={narrow || undefined}
      id="thread-sidebar-panel"
      aria-label={
        settingsMode ? t("threadSidebar.settingsNavAria") : t("threadSidebar.threadNavAria")
      }
    >
      {settingsMode ? (
        <SettingsSidebarHeader
          narrow={narrow}
          translucency={translucency}
          onBackToSessions={onBackToSessions}
        >
          {narrow ? null : (
            <SettingsSearchField
              search={settingsSearch}
              disabled={disabled}
              autoFocus={settingsSearchAutoFocus}
            />
          )}
        </SettingsSidebarHeader>
      ) : (
        <SessionsSidebarHeader
          narrow={narrow}
          translucency={translucency}
          disabled={disabled}
          newThreadBusy={newThreadBusy}
          newThreadNavActive={newThreadNavActive}
          activeExtensionPage={activeExtensionPage}
          marketplaceActive={marketplaceActive}
          onNewThread={onNewThread}
          extensionPages={extensionPages}
          onOpenExtensionPage={onOpenExtensionPage}
          onOpenMarketplace={onOpenMarketplace}
        />
      )}

      <div
        ref={scrollFadeRegionRef}
        className={cn(
          "relative min-h-0 w-full min-w-0 flex-1 overflow-hidden",
          !settingsMode && narrow && "hidden min-h-0 flex-none",
        )}
        aria-hidden={!settingsMode && narrow}
      >
        <ScrollArea
          overscroll="contain"
          className="h-full min-h-0 [&>[data-slot=scroll-area-scrollbar]]:me-px"
          type="hover"
          scrollHideDelay={450}
          style={sidebarScrollAreaMaskStyle(scrollEdgeFades.top, scrollEdgeFades.bottom)}
        >
          {settingsMode && settingsSearch.active ? (
            <SettingsSearchResults key={settingsSearch.query} search={settingsSearch} />
          ) : settingsMode ? (
            <SettingsSidebarNav
              narrow={narrow}
              disabled={disabled}
              translucency={translucency}
              settingsTab={settingsTab}
              extensionSettingsId={extensionSettingsId}
              extensionSettingsItems={extensionSettingsItems}
              onSettingsTabChange={onSettingsTabChange}
              onExtensionSettingsChange={onExtensionSettingsChange}
            />
          ) : (
            <SessionsSidebarContent
              model={model}
              rename={rename}
              actions={actions}
              disabled={disabled}
              translucency={translucency}
              newThreadBusy={newThreadBusy}
              renameSessionBusy={renameSessionBusy}
              deleteSessionBusy={deleteSessionBusy}
              removeWorkspaceBusy={removeWorkspaceBusy}
              sectionBulkBusy={sectionBulkBusy}
              canTogglePinSession={canTogglePinSession}
              canRenameSession={canRenameSession}
              canDeleteSession={canDeleteSession}
              canRemoveWorkspace={canRemoveWorkspace}
              unseenCompletedSessionIds={unseenCompletedSessionIds}
              isSessionSelected={isSessionSelected}
              onSelectSession={onSelectSession}
              onNewThreadInWorkspace={onNewThreadInWorkspace}
            />
          )}
        </ScrollArea>
      </div>

      {!settingsMode ? (
        <SessionsSidebarFooter
          narrow={narrow}
          translucency={translucency}
          onOpenSettings={onOpenSettings}
        />
      ) : null}

      <SidebarConfirmDialogs
        actions={actions}
        workspaceGroups={model.workspaceGroups}
        workspaceSectionSessionCount={model.workspaceSectionSessionCount}
        unboundSessions={model.unboundSessions}
        deleteSessionBusy={deleteSessionBusy}
        removeWorkspaceBusy={removeWorkspaceBusy}
        sectionBulkBusy={sectionBulkBusy}
        onDeleteSession={onDeleteSession}
        onRemoveWorkspace={onRemoveWorkspace}
      />
    </aside>
  );
}

export const ThreadSidebar = memo(ThreadSidebarInner);
