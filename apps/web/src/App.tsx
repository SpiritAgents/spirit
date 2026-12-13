import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import { ComposerLabelsProvider, WorkspaceFileIconProvider } from "@spiritagent/ui/composer";

import { getElectronShellBridge } from "@/adapters/electron";
import { AppGlobalOverlays } from "@/components/app-shell/app-global-overlays";
import { AppMainFrame } from "@/components/app-shell/app-main-frame";
import { useShellOverlayState } from "@/components/app-shell/use-shell-overlay-state";
import { DesktopTitleBar } from "@/components/desktop-title-bar";
import { LaunchSplash } from "@/components/launch-splash";
import { WebHostAuthGate } from "@/components/web-host-auth-gate";
import {
  HostConnectionErrorScreen,
  WebHostReconnectBanner,
} from "@/components/web-host-connection-status";
import { WorkspaceFileIcon } from "@spiritagent/ui/rendering/workspace-file-icon";
import { WorkspaceMarkdownLinkProvider } from "@/components/workspace-markdown-link-context";
import { AppNavigationHistoryProvider } from "@/contexts/app-navigation-history-context";
import { EditCommandStateProvider } from "@/contexts/edit-command-state-context";
import { ExtensionUiGrantProvider } from "@/contexts/extension-ui-grant-context";
import { ThreadSidebarChromeProvider } from "@/contexts/thread-sidebar-chrome-context";
import { useWorkspaceToolsChromeActions } from "@/contexts/workspace-tools-chrome-context";
import { useDesktopQuestionErrorToast } from "@/hooks/use-desktop-question-error-toast";
import { useDesktopRuntimeErrorToast } from "@/hooks/use-desktop-runtime-error-toast";
import { useSettledSidebarActiveSessionId } from "@/hooks/use-settled-sidebar-active-session-id";
import { useAppearanceSetter } from "@/hooks/useAppearance";
import { useAppSurfaceNavigation } from "@/hooks/useAppSurfaceNavigation";
import { useApprovalPreviewDemo } from "@/hooks/useApprovalPreviewDemo";
import { useClickablePointerCursor } from "@/hooks/useClickablePointerCursor";
import { useCompactionUiDemo } from "@/hooks/useCompactionUiDemo";
import { useComposerController } from "@/hooks/useComposerController";
import { useConversationViewState } from "@/hooks/useConversationViewState";
import { useDesktopKeyboardShortcuts } from "@/hooks/useDesktopKeyboardShortcuts";
import { useDesktopRuntime } from "@/hooks/useDesktopRuntime";
import { useDesktopShellEffects } from "@/hooks/useDesktopShellEffects";
import { useFont } from "@/hooks/useFont";
import { useFontSmoothing } from "@/hooks/useFontSmoothing";
import { useLongConversationListDemo } from "@/hooks/useLongConversationListDemo";
import { useMessageRewind } from "@/hooks/useMessageRewind";
import { useSubagentViewer } from "@/hooks/useSubagentViewer";
import { useToolCardPreviewDemo } from "@/hooks/useToolCardPreviewDemo";
import { useUiLayoutScale } from "@/hooks/useUiLayoutScale";
import { useWorkspaceToolsController } from "@/hooks/useWorkspaceToolsController";
import type { ConversationAbortShortcutTarget } from "@/lib/conversation-abort-shortcut";
import {
  isDarwinElectronShell,
  isElectronChrome,
  isWin32ElectronShell,
  resolveUseContentTranslucency,
  resolveUseTranslucency,
} from "@/lib/desktop-shell";
import type { FocusedPaneComposerControls } from "@/lib/focused-pane-composer-controls";
import { tryHandleMarkdownWorkspaceLink } from "@/lib/markdown-workspace-link";
import type { MoveBackgroundShortcutTarget } from "@/lib/move-background-shortcut";
import { initTaskRunService } from "@/lib/task-run-service";
import { applyUiLayoutScale, UI_LAYOUT_SCALE_ROOT_ID } from "@/lib/ui-layout-scale";
import { desktopComposerLabels } from "@/lib/ui-labels";
import { cn } from "@spiritagent/ui/cn";
import { tryHandleDesktopWorkspaceLink } from "@/lib/workspace-navigation-link";

const OnboardingWizard = lazy(() =>
  import("@/components/onboarding/onboarding-wizard").then((mod) => ({
    default: mod.OnboardingWizard,
  })),
);

export default function App() {
  const { t, i18n } = useTranslation();
  // Subscribe only to the constant-reference setter: App does not re-render on appearance value changes (a full re-render of the invisible app-body measured 40–55ms)
  useAppearanceSetter();
  const composerLabels = useMemo(() => desktopComposerLabels(t), [t]);
  const { font, setFont } = useFont();
  const { clickablePointerCursor, setClickablePointerCursor } = useClickablePointerCursor();
  const { fontSmoothing, setFontSmoothing } = useFontSmoothing();
  const uiLayoutScale = useUiLayoutScale();
  const runtime = useDesktopRuntime();
  useDesktopRuntimeErrorToast(runtime.runtimeError);
  useDesktopQuestionErrorToast(runtime.questionError);
  const snapshot = runtime.snapshot;

  /** Decoupled from the Host API `kind`: the shell may be Electron while still going through the Web Host via a Vite proxy (the sidebar would show Localhost Web Host). translucency and `spirit-desktop-native` should still apply to the Electron window. */
  const isElectronShell = isElectronChrome();
  const winElectronChrome = isWin32ElectronShell();
  const darwinElectronChrome = isDarwinElectronShell();
  const desktopTitleBarChrome = winElectronChrome || darwinElectronChrome;
  // Read from disk while the snapshot is not ready, so the settings default cannot
  // wrongly enable transparency/material during the launch overlay
  const translucencySetting = snapshot != null ? runtime.settings.translucency : undefined;
  const useTranslucency = resolveUseTranslucency(translucencySetting);
  const useContentTranslucency = resolveUseContentTranslucency(translucencySetting);

  useDesktopShellEffects({
    isElectronShell,
    darwinElectronChrome,
    useTranslucency,
    extensionCss: snapshot?.extensionCss,
  });

  const compactionDemo = useCompactionUiDemo();
  const longConversationListDemo = useLongConversationListDemo();
  const approvalPreviewDemo = useApprovalPreviewDemo();
  const toolCardPreviewDemo = useToolCardPreviewDemo();
  const subagentViewer = useSubagentViewer(runtime.setSubagentViewerTarget);
  const subagentViewActive = subagentViewer.active && Boolean(snapshot?.subagentViewer);
  const sessionMessages = snapshot?.conversation.messages ?? [];
  const sessionNavigationBusy = runtime.busyAction === "session";
  const sessionMutationBusy = runtime.busyAction === "session-mutation";
  const newThreadBusy = runtime.busyAction === "reset";
  const conversationNavigationPending = sessionNavigationBusy || runtime.layoutNavigationPending;
  const activeSessionId =
    runtime.hostKind === "web"
      ? (runtime.viewingSessionId ?? snapshot?.activeSession?.sessionId ?? null)
      : (snapshot?.activeSession?.sessionId ?? null);
  const sidebarActiveSessionId = useSettledSidebarActiveSessionId(
    activeSessionId,
    conversationNavigationPending,
  );
  const composerAutomationApiRef = useRef<FocusedPaneComposerControls | null>(null);
  const beginSideChatRef = useRef<(() => void) | null>(null);
  const registerBeginSideChat = useCallback((handler: (() => void) | null) => {
    beginSideChatRef.current = handler;
  }, []);
  const conversationAbortShortcutTargetRef = useRef<ConversationAbortShortcutTarget>({
    eligible: false,
  });
  const moveBackgroundShortcutTargetRef = useRef<MoveBackgroundShortcutTarget>({
    eligible: false,
  });
  const handleMoveBackgroundShortcutTargetChange = useCallback(
    (target: MoveBackgroundShortcutTarget) => {
      moveBackgroundShortcutTargetRef.current = target;
    },
    [],
  );

  const { dismissForNewThread: dismissWorkspaceToolsForNewThread } =
    useWorkspaceToolsChromeActions();

  // Hook order is intentional — do not reorder without checking cross-hook deps:
  // 1. surfaceNav — session surface routing; handleGenerateAutomation reads composerAutomationApiRef
  // 2. conversation — message list / pending approval state consumed by composer + rewind
  // 3. workspaceTools — independent of composer; safe after conversation
  // 4. composer — needs surfaceNav.isEmptySession + conversation pending flags
  // 5. messageRewind — needs composer.messageRewindComposerEnabled
  // 6. keyboard shortcuts — reads refs from surfaceNav / conversation / composer
  const surfaceNav = useAppSurfaceNavigation({
    runtime,
    snapshot,
    activeSessionId,
    sessionMessages,
    subagentViewActive,
    compactionDemoActive: compactionDemo.active,
    longConversationListDemoActive: longConversationListDemo.active,
    approvalPreviewDemoActive: approvalPreviewDemo.active,
    toolCardPreviewDemoActive: toolCardPreviewDemo.active,
    newThreadBusy,
    t,
    composerAutomationApiRef,
    onBeforeNewThreadNavigation: dismissWorkspaceToolsForNewThread,
  });

  const surfaceHandleNewThread = surfaceNav.handleNewThread;
  const surfaceHandleNewThreadInWorkspace = surfaceNav.handleNewThreadInWorkspace;
  const beginSessionNavigation = surfaceNav.beginSessionNavigation;
  const handleOpenAutomationDetail = surfaceNav.handleOpenAutomationDetail;
  // Every new-thread path (chrome bar, sidebar, keyboard shortcut, app menu) funnels through
  // these wrappers so a full-screen tools panel never lingers into the new thread's space.
  const handleNewThread = useCallback(() => {
    dismissWorkspaceToolsForNewThread();
    surfaceHandleNewThread();
  }, [dismissWorkspaceToolsForNewThread, surfaceHandleNewThread]);
  const handleNewThreadInWorkspace = useCallback(
    (workspaceRoot: string) => {
      dismissWorkspaceToolsForNewThread();
      void surfaceHandleNewThreadInWorkspace(workspaceRoot);
    },
    [dismissWorkspaceToolsForNewThread, surfaceHandleNewThreadInWorkspace],
  );

  const conversation = useConversationViewState({
    runtime,
    snapshot,
    subagentViewActive,
    subagentViewer,
    compactionDemo,
    longConversationListDemo,
    approvalPreviewDemo,
    toolCardPreviewDemo,
    t,
    language: i18n.language,
    conversationAbortShortcutTargetRef,
  });

  const workspaceTools = useWorkspaceToolsController({
    runtime,
    snapshot,
    activeSessionId,
  });

  useEffect(() => {
    initTaskRunService({
      resolveTaskForRun: runtime.resolveTaskForRun,
      resolveTaskByLabel: runtime.resolveTaskByLabel,
      getTabs: workspaceTools.getWorkspaceToolTabs,
      setTabs: workspaceTools.setWorkspaceToolTabs,
      getActiveTabId: workspaceTools.getActiveWorkspaceToolTabId,
      setActiveTabId: workspaceTools.setActiveWorkspaceToolTabId,
      setToolsOpen: workspaceTools.setWorkspaceToolsOpen,
      getWorkspaceRoot: () => snapshot?.workspaceRoot ?? "",
    });
  }, [
    runtime.resolveTaskForRun,
    runtime.resolveTaskByLabel,
    workspaceTools.getWorkspaceToolTabs,
    workspaceTools.setWorkspaceToolTabs,
    workspaceTools.getActiveWorkspaceToolTabId,
    workspaceTools.setActiveWorkspaceToolTabId,
    workspaceTools.setWorkspaceToolsOpen,
    snapshot?.workspaceRoot,
  ]);

  const handleBeginSideChat = useCallback(() => {
    beginSideChatRef.current?.();
  }, []);

  const composer = useComposerController({
    runtime,
    snapshot,
    t,
    isEmptySession: surfaceNav.isEmptySession,
    activeSessionReadOnly: conversation.activeSessionReadOnly,
    compactionDemoActive: compactionDemo.active,
    longConversationListDemoActive: longConversationListDemo.active,
    approvalPreviewDemoActive: approvalPreviewDemo.active,
    toolCardPreviewDemoActive: toolCardPreviewDemo.active,
    subagentViewActive,
    pendingApproval: conversation.pendingApproval,
    pendingQuestions: conversation.pendingQuestions,
    conversationInterruptible: conversation.conversationInterruptible,
    handleNewThread,
    onEnsureConversationSurface: surfaceNav.handleEnsureConversationSurface,
    subscribeComposerDraft: false,
    onBeginSideChat: handleBeginSideChat,
  });

  useMessageRewind({
    runtime,
    messages: conversation.messages,
    subagentViewer,
    messageRewindComposerEnabled: composer.messageRewindComposerEnabled,
    activeSessionReadOnly: conversation.activeSessionReadOnly,
  });

  const handleSelectSession = useCallback(
    (sessionId: string) => {
      beginSessionNavigation(sessionId);
    },
    [beginSessionNavigation],
  );

  useDesktopKeyboardShortcuts({
    runtime,
    activeSurfaceRef: surfaceNav.activeSurfaceRef,
    conversationAbortShortcutEligibleRef: conversation.conversationAbortShortcutEligibleRef,
    conversationAbortShortcutTargetRef,
    moveBackgroundShortcutTargetRef,
    threadSidebarChromeApiRef: surfaceNav.threadSidebarChromeApiRef,
    handleNewThread,
    handleSelectSession,
    handleOpenSettings: surfaceNav.handleOpenSettings,
    handleCloseSettings: surfaceNav.handleCloseSettings,
    handleGoBack: surfaceNav.goBack,
    handleGoForward: surfaceNav.goForward,
    setActionPickerOpen: composer.setActionPickerOpen,
    setFilePickerOpen: composer.setFilePickerOpen,
    uiLayoutScaleApi: uiLayoutScale,
    workspaceToolTabs: workspaceTools.visibleWorkspaceToolTabs,
    focusWorkspaceToolTab: workspaceTools.focusWorkspaceToolTab,
  });

  const authGateBlocksLaunchSplash = runtime.webHostAuthRequired && runtime.hostKind === "web";
  const startupConnectionError =
    snapshot == null ? runtime.hostConnectionError.trim() || runtime.runtimeError.trim() : "";
  const overlays = useShellOverlayState({
    snapshot,
    onboardingCompleted: runtime.settings.onboardingCompleted,
    hostConnectionError: runtime.hostConnectionError,
    runtimeError: runtime.runtimeError,
    authGateBlocksLaunchSplash,
    saveSettingsPatch: runtime.saveSettingsPatch,
  });

  const conversationSurfaceActive = surfaceNav.activeSurface === "conversation";
  // In-page settle (session switch, split layout, launch overlay) stays separate
  // from which surface is showing, so re-entering the conversation page focuses
  // the composer even when the session key is unchanged.
  const focusComposerReady =
    snapshot != null &&
    !sessionNavigationBusy &&
    !runtime.layoutNavigationPending &&
    !newThreadBusy &&
    !overlays.shellUnderlayHidden;
  const focusComposerEnabled = conversationSurfaceActive && focusComposerReady;

  useLayoutEffect(() => {
    applyUiLayoutScale(uiLayoutScale.scale);
  }, [uiLayoutScale.scale]);

  const handleWorkspaceMarkdownLinkClick = useCallback(
    (href: string) => {
      if (
        tryHandleDesktopWorkspaceLink(
          href,
          { openUrl: workspaceTools.openWorkspaceUrl },
          { hostKind: runtime.hostKind ?? undefined },
        )
      ) {
        return true;
      }
      const workspaceRoot = snapshot?.workspaceRoot ?? "";
      if (!workspaceRoot) {
        return false;
      }
      return tryHandleMarkdownWorkspaceLink(
        href,
        {
          openWorkspaceFileInNewTab: workspaceTools.openWorkspaceFileInNewTab,
          revealWorkspaceDirectory: workspaceTools.revealWorkspaceDirectory,
          statHostTextFile: runtime.statHostTextFile,
        },
        { baseDir: workspaceRoot, workspaceRoot },
      );
    },
    [
      runtime.hostKind,
      runtime.statHostTextFile,
      snapshot?.workspaceRoot,
      workspaceTools.openWorkspaceUrl,
      workspaceTools.openWorkspaceFileInNewTab,
      workspaceTools.revealWorkspaceDirectory,
    ],
  );

  useEffect(() => {
    return getElectronShellBridge()?.subscribeAutomationNotification(({ automationId }) => {
      handleOpenAutomationDetail(automationId);
    });
  }, [handleOpenAutomationDetail]);

  if (authGateBlocksLaunchSplash) {
    return (
      <WebHostAuthGate
        busy={runtime.busyAction === "bootstrap"}
        onRetry={() => void runtime.bootstrap()}
      />
    );
  }

  return (
    <ExtensionUiGrantProvider requestGrant={runtime.requestExtensionUiGrant}>
      <ComposerLabelsProvider value={composerLabels}>
        <WorkspaceFileIconProvider value={WorkspaceFileIcon}>
          <WorkspaceMarkdownLinkProvider
            onLinkClick={handleWorkspaceMarkdownLinkClick}
            fetchLinkPreview={runtime.fetchLinkPreview}
          >
            <EditCommandStateProvider>
              <AppNavigationHistoryProvider
                canGoBack={surfaceNav.canGoBack}
                canGoForward={surfaceNav.canGoForward}
                goBack={surfaceNav.goBack}
                goForward={surfaceNav.goForward}
              >
                <ThreadSidebarChromeProvider apiRef={surfaceNav.threadSidebarChromeApiRef}>
                  <div
                    data-spirit-surface="desktop-chrome-root"
                    className="flex h-full min-h-0 flex-col text-foreground"
                  >
                    {winElectronChrome ? (
                      <DesktopTitleBar
                        useTranslucency={useTranslucency}
                        useContentTranslucency={useContentTranslucency}
                        onNewThread={handleNewThread}
                        onZoomIn={uiLayoutScale.zoomIn}
                        onZoomOut={uiLayoutScale.zoomOut}
                        onZoomReset={uiLayoutScale.resetScale}
                        onOpenSettings={surfaceNav.handleOpenSettings}
                      />
                    ) : null}
                    <div
                      id={UI_LAYOUT_SCALE_ROOT_ID}
                      className="flex min-h-0 min-w-0 flex-1 flex-col"
                    >
                      <div
                        data-spirit-surface="app-shell"
                        data-spirit-shell-kind={isElectronShell ? "electron" : "web"}
                        data-spirit-mica={useTranslucency ? "true" : "false"}
                        data-spirit-content-translucency={useContentTranslucency ? "true" : "false"}
                        className={cn(
                          "flex h-full min-h-0 flex-col",
                          useTranslucency ? "bg-transparent" : "bg-background",
                        )}
                      >
                        <LaunchSplash
                          active={overlays.launchSplashActive}
                          useTranslucency={useTranslucency}
                          onPhaseChange={overlays.setLaunchSplashPhase}
                        />
                        {overlays.onboardingOverlayUp ? (
                          <Suspense fallback={null}>
                            <OnboardingWizard
                              active={overlays.onboardingVisible}
                              useTranslucency={useTranslucency}
                              settings={runtime.settings}
                              onSavePatch={runtime.saveSettingsPatch}
                              providerCatalog={runtime.providerCatalog}
                              modelsBusy={runtime.busyAction === "models"}
                              onProviderConnect={runtime.providerConnect}
                              onProviderModelsRefresh={runtime.providerModelsRefresh}
                              onProviderManualModelsAdd={runtime.providerManualModelsAdd}
                              onProviderAuthBegin={runtime.providerAuthBegin}
                              onProviderAuthPoll={runtime.providerAuthPoll}
                              onProviderAuthCancel={runtime.providerAuthCancel}
                              onOpenExternalUrl={runtime.openExternalUrl}
                              onDone={overlays.handleOnboardingDone}
                              onPhaseChange={overlays.setOnboardingPhase}
                            />
                          </Suspense>
                        ) : null}
                        <div
                          data-spirit-surface="app-body"
                          inert={overlays.shellUnderlayHidden}
                          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
                        >
                          {!desktopTitleBarChrome ? (
                            <div
                              className={cn(
                                "h-px w-full shrink-0",
                                // Non-Electron: shell top separator line
                                useTranslucency
                                  ? "bg-black/5 dark:bg-white/10"
                                  : "bg-border/30 dark:bg-white/12",
                              )}
                              role="separator"
                              aria-orientation="horizontal"
                            />
                          ) : null}
                          {startupConnectionError ? (
                            <HostConnectionErrorScreen
                              error={startupConnectionError}
                              busy={runtime.busyAction === "bootstrap" || runtime.hostRetrying}
                              onRetry={() => void runtime.bootstrap()}
                            />
                          ) : (
                            <>
                              {runtime.webHostReconnecting && snapshot != null ? (
                                <WebHostReconnectBanner
                                  busy={runtime.busyAction === "bootstrap"}
                                  onReconnect={() => void runtime.bootstrap()}
                                />
                              ) : null}
                              <AppMainFrame
                                useTranslucency={useTranslucency}
                                useContentTranslucency={useContentTranslucency}
                                isElectronShell={isElectronShell}
                                runtime={runtime}
                                snapshot={snapshot}
                                surfaceNav={surfaceNav}
                                conversation={conversation}
                                composer={composer}
                                workspaceTools={workspaceTools}
                                subagentViewActive={subagentViewActive}
                                subagentViewer={subagentViewer}
                                compactionDemo={compactionDemo}
                                longConversationListDemo={longConversationListDemo}
                                approvalPreviewDemo={approvalPreviewDemo}
                                toolCardPreviewDemo={toolCardPreviewDemo}
                                sidebarActiveSessionId={sidebarActiveSessionId}
                                conversationSurfaceActive={conversationSurfaceActive}
                                focusComposerReady={focusComposerReady}
                                focusComposerEnabled={focusComposerEnabled}
                                newThreadBusy={newThreadBusy}
                                sessionMutationBusy={sessionMutationBusy}
                                font={font}
                                onFontChange={setFont}
                                clickablePointerCursor={clickablePointerCursor}
                                onClickablePointerCursorChange={setClickablePointerCursor}
                                fontSmoothing={fontSmoothing}
                                onFontSmoothingChange={setFontSmoothing}
                                composerAutomationApiRef={composerAutomationApiRef}
                                conversationAbortShortcutTargetRef={
                                  conversationAbortShortcutTargetRef
                                }
                                onMoveBackgroundShortcutTargetChange={
                                  handleMoveBackgroundShortcutTargetChange
                                }
                                registerBeginSideChat={registerBeginSideChat}
                                onNewThread={handleNewThread}
                                onNewThreadInWorkspace={handleNewThreadInWorkspace}
                                onSelectSession={handleSelectSession}
                                t={t}
                                language={i18n.language}
                              />
                            </>
                          )}
                        </div>

                        <AppGlobalOverlays
                          runtime={runtime}
                          snapshot={snapshot}
                          composer={composer}
                          workspaceTools={workspaceTools}
                          shellUnderlayHidden={overlays.shellUnderlayHidden}
                        />
                      </div>
                    </div>
                  </div>
                </ThreadSidebarChromeProvider>
              </AppNavigationHistoryProvider>
            </EditCommandStateProvider>
          </WorkspaceMarkdownLinkProvider>
        </WorkspaceFileIconProvider>
      </ComposerLabelsProvider>
    </ExtensionUiGrantProvider>
  );
}
