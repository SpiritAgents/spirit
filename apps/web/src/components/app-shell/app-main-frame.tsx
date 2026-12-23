import { useCallback, useMemo, useState, type MutableRefObject, type ReactNode } from "react";
import type { TFunction } from "i18next";

import { AppExtensionPageSurface } from "@/components/app-shell/app-extension-page-surface";
import type { ExtensionPageTarget } from "@/lib/extension-navigation";
import { AppConversationSurface } from "@/components/app-shell/app-conversation-surface";
import { AppMarketplaceSurface } from "@/components/app-shell/app-marketplace-surface";
import { AppSettingsSurface } from "@/components/app-shell/app-settings-surface";
import { ConversationSessionFocusComposerBridge } from "@/components/conversation/conversation-session-focus-composer-bridge";
import { ConversationTypingFocusRedirectBridge } from "@/components/conversation/conversation-typing-focus-redirect-bridge";
import { DarwinPinnedTopChrome } from "@/components/layout/app-history-navigation-buttons";
import { McpAppGlobalHostProvider } from "@/components/mcp-app/mcp-app-pane-host";
import type { SettingsRevealRequest } from "@/components/settings/settings-anchor";
import { ThreadSidebar } from "@/components/thread-sidebar";
import type { SettingsSearchTarget } from "@/components/thread-sidebar/settings-search";
import { ThreadSidebarShell } from "@/components/thread-sidebar-shell";
import { ConversationSplitProvider } from "@/contexts/conversation-split-context";
import { FocusedPaneComposerProvider } from "@/contexts/focused-pane-composer-context";
import { McpAppWorkspaceTabBridgeProvider } from "@/contexts/mcp-app-workspace-tab-bridge";
import { useThreadSidebarChrome } from "@/contexts/thread-sidebar-chrome-context";
import type { useAppSurfaceNavigation } from "@/hooks/useAppSurfaceNavigation";
import type { useApprovalPreviewDemo } from "@/hooks/useApprovalPreviewDemo";
import type { useCompactionUiDemo } from "@/hooks/useCompactionUiDemo";
import type { useComposerController } from "@/hooks/useComposerController";
import type { useConversationViewState } from "@/hooks/useConversationViewState";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { useLongConversationListDemo } from "@/hooks/useLongConversationListDemo";
import type { useSubagentViewer } from "@/hooks/useSubagentViewer";
import type { useToolCardPreviewDemo } from "@/hooks/useToolCardPreviewDemo";
import type { useWorkspaceToolsController } from "@/hooks/useWorkspaceToolsController";
import type { ConversationAbortShortcutTarget } from "@/lib/conversation-abort-shortcut";
import type { FocusedPaneComposerControls } from "@/lib/focused-pane-composer-controls";
import { cn } from "@spiritagent/ui/cn";
import type { FontPreference } from "@/lib/font";
import { overlaySidebarTranslucencyMaskStyle } from "@/lib/mask-styles";
import { useIsRtl } from "@/lib/direction";
import type { MoveBackgroundShortcutTarget } from "@/lib/move-background-shortcut";
import type { DesktopSnapshot } from "@spiritagent/api/types";

export interface AppMainFrameProps {
  useTranslucency: boolean;
  useContentTranslucency: boolean;
  isElectronShell: boolean;
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  surfaceNav: ReturnType<typeof useAppSurfaceNavigation>;
  onExtensionPageShortcut: (action: unknown) => void;
  conversation: ReturnType<typeof useConversationViewState>;
  composer: ReturnType<typeof useComposerController>;
  workspaceTools: ReturnType<typeof useWorkspaceToolsController>;
  subagentViewActive: boolean;
  subagentViewer: ReturnType<typeof useSubagentViewer>;
  compactionDemo: ReturnType<typeof useCompactionUiDemo>;
  longConversationListDemo: ReturnType<typeof useLongConversationListDemo>;
  approvalPreviewDemo: ReturnType<typeof useApprovalPreviewDemo>;
  toolCardPreviewDemo: ReturnType<typeof useToolCardPreviewDemo>;
  sidebarActiveSessionId: string | null;
  conversationSurfaceActive: boolean;
  focusComposerReady: boolean;
  focusComposerEnabled: boolean;
  newThreadBusy: boolean;
  sessionMutationBusy: boolean;
  font: FontPreference;
  onFontChange: (next: FontPreference) => void;
  composerControlsRef: MutableRefObject<FocusedPaneComposerControls | null>;
  conversationAbortShortcutTargetRef: MutableRefObject<ConversationAbortShortcutTarget>;
  onMoveBackgroundShortcutTargetChange: (target: MoveBackgroundShortcutTarget) => void;
  registerBeginSideChat: (handler: (() => void) | null) => void;
  onNewThread: () => void;
  onNewThreadInWorkspace: (workspaceRoot: string) => void;
  onSelectSession: (sessionId: string) => void;
  t: TFunction;
  language: string;
}

export function MainFrameContent({
  useTranslucency,
  children,
}: {
  useTranslucency: boolean;
  children: ReactNode;
}) {
  const { open, overlayMode, overlayWidth } = useThreadSidebarChrome();
  const isRtl = useIsRtl();
  const overlayTranslucencyMaskActive = overlayMode && useTranslucency;

  return (
    <div
      data-spirit-surface="main-frame-content"
      data-sidebar-translucency-mask={overlayTranslucencyMaskActive ? "true" : undefined}
      className={cn(
        "flex min-h-0 min-w-0 flex-1 overflow-hidden",
        overlayTranslucencyMaskActive &&
          "transition-[clip-path] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none motion-reduce:duration-0",
      )}
      style={
        overlayTranslucencyMaskActive
          ? overlaySidebarTranslucencyMaskStyle(open, overlayWidth, isRtl)
          : undefined
      }
    >
      {children}
    </div>
  );
}

export function AppMainFrame({
  useTranslucency,
  useContentTranslucency,
  isElectronShell,
  runtime,
  snapshot,
  surfaceNav,
  onExtensionPageShortcut,
  conversation,
  composer,
  workspaceTools,
  subagentViewActive,
  subagentViewer,
  compactionDemo,
  longConversationListDemo,
  approvalPreviewDemo,
  toolCardPreviewDemo,
  sidebarActiveSessionId,
  conversationSurfaceActive,
  focusComposerReady,
  focusComposerEnabled,
  newThreadBusy,
  sessionMutationBusy,
  font,
  onFontChange,
  composerControlsRef,
  conversationAbortShortcutTargetRef,
  onMoveBackgroundShortcutTargetChange,
  registerBeginSideChat,
  onNewThread,
  onNewThreadInWorkspace,
  onSelectSession,
  t,
  language,
}: AppMainFrameProps) {
  const { compactViewport, closeSidebar, openSidebar } = useThreadSidebarChrome();

  const closeSidebarIfCompact = useCallback(() => {
    if (compactViewport) {
      closeSidebar();
    }
  }, [closeSidebar, compactViewport]);

  const handleSidebarNewThread = useCallback(() => {
    closeSidebarIfCompact();
    onNewThread();
  }, [closeSidebarIfCompact, onNewThread]);

  const handleSidebarNewThreadInWorkspace = useCallback(
    (workspaceRoot: string) => {
      closeSidebarIfCompact();
      onNewThreadInWorkspace(workspaceRoot);
    },
    [closeSidebarIfCompact, onNewThreadInWorkspace],
  );

  const handleSidebarSelectSession = useCallback(
    (sessionId: string) => {
      closeSidebarIfCompact();
      onSelectSession(sessionId);
    },
    [closeSidebarIfCompact, onSelectSession],
  );

  const handleSidebarOpenMarketplace = useCallback(() => {
    closeSidebarIfCompact();
    surfaceNav.handleOpenMarketplace();
  }, [closeSidebarIfCompact, surfaceNav]);

  const handleSidebarOpenExtensionPage = useCallback(
    (page: ExtensionPageTarget) => {
      if (compactViewport) closeSidebar();
      else openSidebar();
      surfaceNav.handleOpenExtensionPage(page);
    },
    [compactViewport, closeSidebar, openSidebar, surfaceNav],
  );

  const handleSidebarOpenSettings = useCallback(() => {
    closeSidebarIfCompact();
    surfaceNav.handleOpenSettings();
  }, [closeSidebarIfCompact, surfaceNav]);

  const handleSidebarSettingsTabChange = useCallback(
    (tab: Parameters<typeof surfaceNav.handleSettingsTabChange>[0]) => {
      closeSidebarIfCompact();
      surfaceNav.handleSettingsTabChange(tab);
    },
    [closeSidebarIfCompact, surfaceNav],
  );

  const handleSidebarExtensionSettingsChange = useCallback(
    (extensionId: string) => {
      closeSidebarIfCompact();
      surfaceNav.handleExtensionSettingsChange(extensionId);
    },
    [closeSidebarIfCompact, surfaceNav],
  );

  const { settingsMode } = surfaceNav;
  const { providerInstances, providerCatalog } = runtime;
  const settingsItemSource = useMemo(
    () => (settingsMode ? { snapshot, providerInstances, providerCatalog } : undefined),
    [settingsMode, snapshot, providerInstances, providerCatalog],
  );
  const [settingsRevealRequest, setSettingsRevealRequest] = useState<SettingsRevealRequest | null>(
    null,
  );
  // A handled request must not run again when settings are reopened.
  if (!settingsMode && settingsRevealRequest) {
    setSettingsRevealRequest(null);
  }

  const handleSidebarSettingsSearchSelect = useCallback(
    ({ page, anchor }: SettingsSearchTarget) => {
      if (page.kind === "extension") {
        handleSidebarExtensionSettingsChange(page.id);
      } else {
        handleSidebarSettingsTabChange(page.id);
      }
      setSettingsRevealRequest({ anchor });
    },
    [handleSidebarExtensionSettingsChange, handleSidebarSettingsTabChange],
  );

  return (
    <div
      data-spirit-surface="main-frame"
      className="relative isolate flex min-h-0 min-w-0 flex-1 overflow-hidden"
    >
      <McpAppWorkspaceTabBridgeProvider
        openMcpAppTab={workspaceTools.openMcpAppTab}
        closeMcpAppTab={workspaceTools.closeMcpAppTab}
      >
        <McpAppGlobalHostProvider
          activeSessionKey={conversation.sessionId || "__no-session__"}
          sandboxUrl={snapshot?.mcpAppSandboxUrl}
          runtime={runtime}
          conversationSurfaceVisible={conversationSurfaceActive}
          onEnsureConversationSurface={surfaceNav.handleEnsureConversationSurface}
        >
          <FocusedPaneComposerProvider>
            <ConversationSplitProvider
              runtime={runtime}
              snapshot={snapshot}
              conversationAbortShortcutTargetRef={conversationAbortShortcutTargetRef}
              onMoveBackgroundShortcutTargetChange={onMoveBackgroundShortcutTargetChange}
              registerBeginSideChat={registerBeginSideChat}
              onEnsureConversationSurface={surfaceNav.handleEnsureConversationSurface}
            >
              <ConversationSessionFocusComposerBridge
                sessionId={conversation.sessionId}
                surfaceActive={conversationSurfaceActive}
                ready={focusComposerReady}
                focusRequestId={surfaceNav.composerFocusRequestId}
                composerControlsRef={composerControlsRef}
              />
              <ConversationTypingFocusRedirectBridge enabled={focusComposerEnabled} />
              <DarwinPinnedTopChrome />
              <ThreadSidebarShell
                useTranslucency={useTranslucency}
                useContentTranslucency={useContentTranslucency}
              >
                <ThreadSidebar
                  narrow={false}
                  mode={surfaceNav.settingsMode ? "settings" : "sessions"}
                  userHomeDirectory={snapshot?.userHomeDirectory ?? null}
                  sessions={runtime.sessions}
                  activeSessionId={sidebarActiveSessionId}
                  onNewThread={handleSidebarNewThread}
                  onNewThreadInWorkspace={handleSidebarNewThreadInWorkspace}
                  onSelectSession={handleSidebarSelectSession}
                  onOpenMarketplace={handleSidebarOpenMarketplace}
                  extensionPages={surfaceNav.extensionPages}
                  onOpenExtensionPage={handleSidebarOpenExtensionPage}
                  onOpenSettings={handleSidebarOpenSettings}
                  onBackToSessions={surfaceNav.handleCloseSettings}
                  marketplaceActive={surfaceNav.marketplaceMode}
                  activeExtensionPage={surfaceNav.activePage}
                  settingsTab={surfaceNav.settingsTab}
                  extensionSettingsId={surfaceNav.extensionSettingsId}
                  extensionSettingsItems={surfaceNav.extensionSettingsItems}
                  onSettingsTabChange={handleSidebarSettingsTabChange}
                  onExtensionSettingsChange={handleSidebarExtensionSettingsChange}
                  settingsItemSource={settingsItemSource}
                  onSettingsSearchSelect={handleSidebarSettingsSearchSelect}
                  translucency={useTranslucency}
                  newThreadBusy={newThreadBusy}
                  deleteSessionBusy={sessionMutationBusy}
                  onDeleteSession={runtime.deleteSession}
                  renameSessionBusy={sessionMutationBusy}
                  onRenameSession={runtime.renameSession}
                  onTogglePinSession={runtime.setSessionPinned}
                  removeWorkspaceBusy={sessionMutationBusy}
                  onRemoveWorkspace={runtime.removeWorkspace}
                  unseenCompletedSessionIds={runtime.unseenCompletedSessionIds}
                />
              </ThreadSidebarShell>

              <MainFrameContent useTranslucency={useTranslucency}>
                {surfaceNav.settingsMode ? (
                  <AppSettingsSurface
                    useTranslucency={useTranslucency}
                    useContentTranslucency={useContentTranslucency}
                    isElectronShell={isElectronShell}
                    runtime={runtime}
                    snapshot={snapshot}
                    surfaceNav={surfaceNav}
                    revealRequest={settingsRevealRequest}
                    font={font}
                    onFontChange={onFontChange}
                    compactionDemo={compactionDemo}
                    longConversationListDemo={longConversationListDemo}
                    approvalPreviewDemo={approvalPreviewDemo}
                    toolCardPreviewDemo={toolCardPreviewDemo}
                  />
                ) : surfaceNav.activePage && snapshot ? (
                  <AppExtensionPageSurface
                    useTranslucency={useTranslucency}
                    useContentTranslucency={useContentTranslucency}
                    runtime={runtime}
                    snapshot={snapshot}
                    page={surfaceNav.activePage}
                    surfaceNav={surfaceNav}
                    onShortcut={onExtensionPageShortcut}
                  />
                ) : surfaceNav.marketplaceMode ? (
                  <AppMarketplaceSurface
                    useTranslucency={useTranslucency}
                    useContentTranslucency={useContentTranslucency}
                    runtime={runtime}
                    snapshot={snapshot}
                    surfaceNav={surfaceNav}
                  />
                ) : null}

                {surfaceNav.preserveConversationSurface ? (
                  <AppConversationSurface
                    useContentTranslucency={useContentTranslucency}
                    hidden={surfaceNav.settingsMode}
                    runtime={runtime}
                    snapshot={snapshot}
                    composer={composer}
                    workspaceTools={workspaceTools}
                    subagentViewActive={subagentViewActive}
                    subagentViewer={subagentViewer}
                    compactionDemo={compactionDemo}
                    longConversationListDemo={longConversationListDemo}
                    approvalPreviewDemo={approvalPreviewDemo}
                    toolCardPreviewDemo={toolCardPreviewDemo}
                    newThreadBusy={newThreadBusy}
                    sessionMutationBusy={sessionMutationBusy}
                    onNewThread={onNewThread}
                    t={t}
                    language={language}
                  />
                ) : null}
              </MainFrameContent>
            </ConversationSplitProvider>
          </FocusedPaneComposerProvider>
        </McpAppGlobalHostProvider>
      </McpAppWorkspaceTabBridgeProvider>
    </div>
  );
}
