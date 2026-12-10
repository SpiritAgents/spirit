import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { ThreadSidebarChromeProvider } from "@/contexts/thread-sidebar-chrome-context";
import { useWorkspaceToolsChromeActions } from "@/contexts/workspace-tools-chrome-context";
import { ExtensionMessageBoxHost } from "@/components/extension-message-box-host";
import { ExtensionViewHost } from "@/components/extension-view-host";
import { ExtensionUiGrantProvider } from "@/contexts/extension-ui-grant-context";
import { ConversationPaneHost } from "@/components/conversation/conversation-pane-host";
import { ConversationSplitRoot } from "@/components/conversation/conversation-split-root";
import { ConversationWorkspaceToolsDock } from "@/components/conversation/conversation-workspace-tools-dock";
import { ConversationSplitProvider } from "@/contexts/conversation-split-context";
import { FocusedPaneComposerProvider } from "@/contexts/focused-pane-composer-context";
import { McpAppWorkspaceTabBridgeProvider } from "@/contexts/mcp-app-workspace-tab-bridge";
import { McpAppGlobalHostProvider } from "@/components/mcp-app/mcp-app-pane-host";
import type { AutomationTriggerRuntime } from "@/components/automation-trigger-menu";
import { DesktopTitleBar } from "@/components/desktop-title-bar";
import { DesktopLayoutChromeBar } from "@/components/layout/desktop-layout-chrome-bar";
import { LaunchSplash } from "@/components/launch-splash";
import { ThreadSidebar } from "@/components/thread-sidebar";
import { ThreadSidebarShell } from "@/components/thread-sidebar-shell";
import { TaskInstanceLimitDialog } from "@/components/task-instance-limit-dialog";

const SettingsView = lazy(() =>
  import("@/components/settings-view").then((mod) => ({ default: mod.SettingsView })),
);
const MarketplaceView = lazy(() =>
  import("@/components/marketplace-view").then((mod) => ({ default: mod.MarketplaceView })),
);
const AutomationsView = lazy(() =>
  import("@/components/automations-view").then((mod) => ({ default: mod.AutomationsView })),
);
const AutomationDetailView = lazy(() =>
  import("@/components/automation-detail-view").then((mod) => ({
    default: mod.AutomationDetailView,
  })),
);
const CreateAutomationDialog = lazy(() =>
  import("@/components/create-automation-dialog").then((mod) => ({
    default: mod.CreateAutomationDialog,
  })),
);
const OnboardingWizard = lazy(() =>
  import("@/components/onboarding/onboarding-wizard").then((mod) => ({
    default: mod.OnboardingWizard,
  })),
);
const ActionPickerDialog = lazy(() =>
  import("@/components/action-picker-dialog").then((mod) => ({
    default: mod.ActionPickerDialog,
  })),
);
const WorkspaceFilePickerDialog = lazy(() =>
  import("@/components/workspace-file-picker-dialog").then((mod) => ({
    default: mod.WorkspaceFilePickerDialog,
  })),
);
import { WebHostPairingGate } from "@/components/web-host-pairing-gate";
import { WorkspaceCapabilityTrustDialog } from "@/components/workspace-capability-trust-dialog";
import { WorkspaceMarkdownLinkProvider } from "@/components/workspace-markdown-link-context";
import { WorkspaceFileIcon } from "@/components/workspace-file-icon";
import { desktopComposerLabels } from "@/lib/ui-labels";
import { ComposerLabelsProvider, WorkspaceFileIconProvider } from "@spiritagent/ui/composer";
import { useAppSurfaceNavigation } from "@/hooks/useAppSurfaceNavigation";
import { useClickablePointerCursor } from "@/hooks/useClickablePointerCursor";
import { useCompactionUiDemo } from "@/hooks/useCompactionUiDemo";
import { useFontSmoothing } from "@/hooks/useFontSmoothing";
import { useLongConversationListDemo } from "@/hooks/useLongConversationListDemo";
import { useApprovalPreviewDemo } from "@/hooks/useApprovalPreviewDemo";
import { useToolCardPreviewDemo } from "@/hooks/useToolCardPreviewDemo";
import { useComposerController } from "@/hooks/useComposerController";
import { ConversationSessionFocusComposerBridge } from "@/components/conversation/conversation-session-focus-composer-bridge";
import { ConversationTypingFocusRedirectBridge } from "@/components/conversation/conversation-typing-focus-redirect-bridge";
import type { FocusedPaneComposerControls } from "@/lib/focused-pane-composer-controls";
import { useConversationViewState } from "@/hooks/useConversationViewState";
import type { ConversationAbortShortcutTarget } from "@/lib/conversation-abort-shortcut";
import type { MoveBackgroundShortcutTarget } from "@/lib/move-background-shortcut";
import { useUiLayoutScale } from "@/hooks/useUiLayoutScale";
import { EditCommandStateProvider } from "@/contexts/edit-command-state-context";
import { useDesktopKeyboardShortcuts } from "@/hooks/useDesktopKeyboardShortcuts";
import { useDesktopRuntime } from "@/hooks/useDesktopRuntime";
import { useDesktopRuntimeErrorToast } from "@/hooks/use-desktop-runtime-error-toast";
import { useDesktopQuestionErrorToast } from "@/hooks/use-desktop-question-error-toast";
import { useDesktopShellEffects } from "@/hooks/useDesktopShellEffects";
import { useSettledSidebarActiveSessionId } from "@/hooks/use-settled-sidebar-active-session-id";
import { useFont } from "@/hooks/useFont";
import { useMessageRewind } from "@/hooks/useMessageRewind";
import { useSubagentViewer } from "@/hooks/useSubagentViewer";
import { useAppearanceSetter } from "@/hooks/useAppearance";

import { useWorkspaceToolsController } from "@/hooks/useWorkspaceToolsController";
import {
  desktopTranslucencyTintClass,
  desktopTranslucencyTintInnerClass,
} from "@/lib/desktop-translucency-surface";
import {
  isDarwinElectronShell,
  isElectronChrome,
  isWin32ElectronShell,
  readStoredOnboardingCompleted,
  resolveUseContentTranslucency,
  resolveUseTranslucency,
  syncLaunchSplashChromeToDocument,
  type ShellOverlayPhase,
} from "@/lib/desktop-shell";
import { isMarkdownPath } from "@/lib/file-picker-path";
import { initTaskRunService, runTaskByKey } from "@/lib/task-run-service";
import {
  isWorkspaceReferenceDirectoryPath,
  normalizeWorkspaceReferenceDirectoryPath,
} from "@spiritagent/api/workspace-file-reference-query";
import { tryHandleDesktopWorkspaceLink } from "@/lib/workspace-navigation-link";
import { tryHandleMarkdownWorkspaceLink } from "@/lib/markdown-workspace-link";
import { applyUiLayoutScale, UI_LAYOUT_SCALE_ROOT_ID } from "@/lib/ui-layout-scale";
import {
  resolveLaunchSplashActive,
  resolveOnboardingCompletedKnown,
  resolveOnboardingVisible,
} from "@/lib/onboarding";
import { cn } from "@/lib/utils";

/** Mounts a lazy dialog on its first open and keeps it mounted so Radix exit animations play cleanly. */
function useLatchedOpen(open: boolean): boolean {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) {
    setMounted(true);
  }
  return mounted;
}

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

  // Hook order is intentional — do not reorder without checking cross-hook deps:
  // 1. surfaceNav — session surface routing; handleGenerateAutomation reads composerAutomationApiRef
  // 2. conversation — message list / pending approval state consumed by composer + rewind
  // 3. workspaceTools — independent of composer; safe after conversation
  // 4. composer — needs surfaceNav.isEmptySession + conversation pending flags
  // 5. composerAutomationApiRef effect — bridges composer into surfaceNav (after composer exists)
  // 6. messageRewind — needs composer.messageRewindComposerEnabled
  // 7. keyboard shortcuts — reads refs from surfaceNav / conversation / composer
  const surfaceNav = useAppSurfaceNavigation({
    runtime,
    snapshot,
    sessionMessages,
    subagentViewActive,
    compactionDemoActive: compactionDemo.active,
    longConversationListDemoActive: longConversationListDemo.active,
    approvalPreviewDemoActive: approvalPreviewDemo.active,
    toolCardPreviewDemoActive: toolCardPreviewDemo.active,
    newThreadBusy,
    t,
    composerAutomationApiRef,
  });

  const { dismissForNewThread: dismissWorkspaceToolsForNewThread } =
    useWorkspaceToolsChromeActions();
  const surfaceHandleNewThread = surfaceNav.handleNewThread;
  const surfaceHandleNewThreadInWorkspace = surfaceNav.handleNewThreadInWorkspace;
  const beginSessionNavigation = surfaceNav.beginSessionNavigation;
  const saveSettingsPatch = runtime.saveSettingsPatch;
  const setSelectedAutomationId = surfaceNav.setSelectedAutomationId;
  const setActiveSurface = surfaceNav.setActiveSurface;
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
    setActiveSurface: surfaceNav.setActiveSurface,
    setLastNonSettingsSurface: surfaceNav.setLastNonSettingsSurface,
    onBeginSideChat: () => {
      beginSideChatRef.current?.();
    },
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
    setActionPickerOpen: composer.setActionPickerOpen,
    setFilePickerOpen: composer.setFilePickerOpen,
    uiLayoutScaleApi: uiLayoutScale,
    workspaceToolTabs: workspaceTools.visibleWorkspaceToolTabs,
    focusWorkspaceToolTab: workspaceTools.focusWorkspaceToolTab,
  });

  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const [launchSplashPhase, setLaunchSplashPhase] = useState<ShellOverlayPhase>("gone");
  const [onboardingPhase, setOnboardingPhase] = useState<ShellOverlayPhase>("gone");
  // Snapshot is the source of truth once ready. Before that, a sync on-disk read (same pattern as
  // translucency) is the only allowed source: the settings default onboardingCompleted:false must
  // not flash OOBE for returning users, but first-run must not wait for snapshot behind LaunchSplash.
  const onboardingCompletedKnown = resolveOnboardingCompletedKnown({
    snapshotReady: snapshot != null,
    snapshotOnboardingCompleted: runtime.settings.onboardingCompleted,
    storedOnboardingCompleted: snapshot == null ? readStoredOnboardingCompleted() : undefined,
  });
  const onboardingVisible = resolveOnboardingVisible({
    snapshotReady: onboardingCompletedKnown.known,
    onboardingCompleted: onboardingCompletedKnown.completed,
    dismissedThisSession: onboardingDismissed,
  });
  const launchSplashActive = resolveLaunchSplashActive({
    snapshotReady: snapshot != null,
    onboardingVisible,
    hasHostError: Boolean(runtime.hostConnectionError.trim()),
    hasRuntimeError: Boolean(runtime.runtimeError.trim()),
  });
  const pairingGateBlocksLaunchSplash =
    runtime.webHostPairingRequired && runtime.hostKind === "web" && !snapshot;
  /**
   * The child's onPhaseChange writes back only in a layout effect; the parent state initial value is gone.
   * If we only trusted the child phase, the first-frame sync would clear the spirit-launch-splash-active
   * already written by index.html / main, while within the same layout pass notifyLaunchSplashReady may
   * have already shown the window → app-body would show through under translucency.
   * When active/visible is true and the child has not entered leaving yet, treat the overlay as still up (pending counts as running).
   */
  const launchSplashOverlayUp =
    launchSplashPhase === "running" ||
    launchSplashPhase === "leaving" ||
    (launchSplashActive && launchSplashPhase === "gone");
  const onboardingOverlayUp =
    onboardingPhase === "running" ||
    onboardingPhase === "leaving" ||
    (onboardingVisible && onboardingPhase === "gone");
  /**
   * Hide app-body while a fullscreen overlay (LaunchSplash / OOBE) is mounted: visual hiding uses the
   * spirit-launch-splash-active opacity rule in styles.css (keeps rasterization so the whole overlay layer
   * can fade out smoothly on exit); here we only add inert to block focus/pointer/screen readers —
   * not visibility:hidden, which suppresses painting, pushes app-body's first rasterization into the
   * exit window, and turns the exit animation into a hard cut.
   */
  const shellUnderlayHidden =
    launchSplashActive || onboardingVisible || launchSplashOverlayUp || onboardingOverlayUp;
  /**
   * The two fullscreen overlays share the same set of html classes (styles.css hides app-body during an overlay based on them),
   * so they must be derived at this single point: if each component synced on its own, the one whose phase is "gone"
   * would clear the still-running other's class on mount, leaking app-body during the launch overlay
   * (with Blur, the translucent tint would reveal the sidebar content).
   * pending (child phase still gone) maps to running to avoid clearing the class.
   */
  const shellOverlayPhase: ShellOverlayPhase = launchSplashOverlayUp
    ? launchSplashPhase === "leaving"
      ? "leaving"
      : "running"
    : onboardingOverlayUp
      ? onboardingPhase === "leaving"
        ? "leaving"
        : "running"
      : "gone";

  useLayoutEffect(() => {
    syncLaunchSplashChromeToDocument(shellOverlayPhase);
  }, [shellOverlayPhase]);

  const conversationSurfaceActive = surfaceNav.activeSurface === "conversation";
  // In-page settle (session switch, split layout, launch overlay) stays separate
  // from which surface is showing, so re-entering the conversation page focuses
  // the composer even when the session key is unchanged.
  const focusComposerReady =
    snapshot != null &&
    !sessionNavigationBusy &&
    !runtime.layoutNavigationPending &&
    !newThreadBusy &&
    !shellUnderlayHidden;
  const focusComposerEnabled = conversationSurfaceActive && focusComposerReady;

  const handleOnboardingDone = useCallback(() => {
    void (async () => {
      await saveSettingsPatch({ onboardingCompleted: true });
      setOnboardingDismissed(true);
    })();
  }, [saveSettingsPatch]);

  useLayoutEffect(() => {
    applyUiLayoutScale(uiLayoutScale.scale);
  }, [uiLayoutScale.scale]);

  const createAutomationDialogMounted = useLatchedOpen(surfaceNav.createAutomationDialogOpen);
  const actionPickerMounted = useLatchedOpen(composer.actionPickerOpen);
  const filePickerMounted = useLatchedOpen(composer.filePickerOpen);

  useLayoutEffect(() => {
    if (launchSplashActive && !pairingGateBlocksLaunchSplash) {
      return;
    }
    if (onboardingVisible && onboardingPhase === "gone") {
      return;
    }
    window.spiritDesktop?.notifyLaunchSplashReady?.();
  }, [launchSplashActive, onboardingPhase, onboardingVisible, pairingGateBlocksLaunchSplash]);

  const handleWorkspaceMarkdownLinkClick = useCallback(
    (href: string) => {
      if (
        tryHandleDesktopWorkspaceLink(
          href,
          {
            openUrl: workspaceTools.openWorkspaceUrl,
          },
          {
            hostKind: runtime.hostKind ?? undefined,
          },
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
    const bridge = window.spiritDesktop;
    return bridge?.subscribeAutomationNotification?.(({ automationId }) => {
      setSelectedAutomationId(automationId);
      setActiveSurface("automation-detail");
    });
  }, [setActiveSurface, setSelectedAutomationId]);

  if (runtime.webHostPairingRequired && runtime.hostKind === "web" && !snapshot) {
    return (
      <WebHostPairingGate busy={runtime.busyAction === "bootstrap"} onPair={runtime.pairWebHost} />
    );
  }

  const automationTriggerRuntime: AutomationTriggerRuntime = {
    contributions:
      snapshot?.extensionsList.flatMap((extension) => extension.automationTriggers ?? []) ?? [],
    supportsExtensionTriggers: isElectronShell,
    resolveMenu: runtime.resolveAutomationTriggerMenu,
    cancelMenu: runtime.cancelAutomationTriggerMenu,
    validate: runtime.validateAutomationTrigger,
    invokeExtensionAction: runtime.invokeExtensionAction,
  };

  return (
    <ExtensionUiGrantProvider requestGrant={runtime.requestExtensionUiGrant}>
      <ComposerLabelsProvider value={composerLabels}>
        <WorkspaceFileIconProvider value={WorkspaceFileIcon}>
          <WorkspaceMarkdownLinkProvider
            onLinkClick={handleWorkspaceMarkdownLinkClick}
            fetchLinkPreview={runtime.fetchLinkPreview}
          >
            <EditCommandStateProvider>
              <ThreadSidebarChromeProvider apiRef={surfaceNav.threadSidebarChromeApiRef}>
                <div
                  data-spirit-surface="desktop-chrome-root"
                  className="flex h-full min-h-0 flex-col text-foreground"
                >
                  {winElectronChrome ? (
                    <DesktopTitleBar
                      useTranslucency={useTranslucency}
                      useContentTranslucency={useContentTranslucency}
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
                        active={launchSplashActive}
                        useTranslucency={useTranslucency}
                        onPhaseChange={setLaunchSplashPhase}
                      />
                      {onboardingOverlayUp ? (
                        <Suspense fallback={null}>
                          <OnboardingWizard
                            active={onboardingVisible}
                            useTranslucency={useTranslucency}
                            settings={runtime.settings}
                            onSavePatch={runtime.saveSettingsPatch}
                            providerCatalog={runtime.providerCatalog}
                            modelsBusy={runtime.busyAction === "models"}
                            onProviderConnect={runtime.providerConnect}
                            onProviderModelsRefresh={runtime.providerModelsRefresh}
                            onProviderModelsAdd={runtime.providerModelsAdd}
                            onProviderAuthBegin={runtime.providerAuthBegin}
                            onProviderAuthPoll={runtime.providerAuthPoll}
                            onProviderAuthCancel={runtime.providerAuthCancel}
                            onOpenExternalUrl={runtime.openExternalUrl}
                            onDone={handleOnboardingDone}
                            onPhaseChange={setOnboardingPhase}
                          />
                        </Suspense>
                      ) : null}
                      <div
                        data-spirit-surface="app-body"
                        inert={shellUnderlayHidden}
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
                        <div
                          data-spirit-surface="main-frame"
                          className="flex min-h-0 min-w-0 flex-1 overflow-hidden"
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
                              onEnsureConversationSurface={() => {
                                surfaceNav.setLastNonSettingsSurface("conversation");
                                surfaceNav.setActiveSurface("conversation");
                              }}
                            >
                              <FocusedPaneComposerProvider>
                                <ConversationSplitProvider
                                  runtime={runtime}
                                  snapshot={snapshot}
                                  conversationAbortShortcutTargetRef={
                                    conversationAbortShortcutTargetRef
                                  }
                                  onMoveBackgroundShortcutTargetChange={
                                    handleMoveBackgroundShortcutTargetChange
                                  }
                                  registerBeginSideChat={registerBeginSideChat}
                                  onEnsureConversationSurface={() => {
                                    surfaceNav.setLastNonSettingsSurface("conversation");
                                    surfaceNav.setActiveSurface("conversation");
                                  }}
                                >
                                  <ConversationSessionFocusComposerBridge
                                    sessionId={conversation.sessionId}
                                    surfaceActive={conversationSurfaceActive}
                                    ready={focusComposerReady}
                                    composerAutomationApiRef={composerAutomationApiRef}
                                  />
                                  <ConversationTypingFocusRedirectBridge
                                    enabled={focusComposerEnabled}
                                  />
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
                                      onNewThread={handleNewThread}
                                      onNewThreadInWorkspace={handleNewThreadInWorkspace}
                                      onSelectSession={handleSelectSession}
                                      onOpenMarketplace={() => {
                                        surfaceNav.threadSidebarChromeApiRef.current?.openSidebar();
                                        surfaceNav.setLastNonSettingsSurface("marketplace");
                                        surfaceNav.setActiveSurface("marketplace");
                                      }}
                                      onOpenAutomations={() => {
                                        surfaceNav.threadSidebarChromeApiRef.current?.openSidebar();
                                        surfaceNav.setLastNonSettingsSurface("automations");
                                        surfaceNav.setSelectedAutomationId(null);
                                        surfaceNav.setActiveSurface("automations");
                                      }}
                                      onOpenSettings={surfaceNav.handleOpenSettings}
                                      onBackToSessions={surfaceNav.handleCloseSettings}
                                      marketplaceActive={surfaceNav.marketplaceMode}
                                      automationsActive={surfaceNav.automationsMode}
                                      settingsTab={surfaceNav.settingsTab}
                                      extensionSettingsId={surfaceNav.extensionSettingsId}
                                      extensionSettingsItems={surfaceNav.extensionSettingsItems}
                                      onSettingsTabChange={(tab) => {
                                        surfaceNav.setExtensionSettingsId(null);
                                        surfaceNav.setSettingsTab(tab);
                                      }}
                                      onExtensionSettingsChange={(id) =>
                                        surfaceNav.setExtensionSettingsId(id)
                                      }
                                      translucency={useTranslucency}
                                      newThreadBusy={newThreadBusy}
                                      deleteSessionBusy={sessionMutationBusy}
                                      onDeleteSession={(sessionId) =>
                                        runtime.deleteSession(sessionId)
                                      }
                                      renameSessionBusy={sessionMutationBusy}
                                      onRenameSession={(sessionId, displayName) =>
                                        runtime.renameSession(sessionId, displayName)
                                      }
                                      onTogglePinSession={(sessionId, pinned) =>
                                        runtime.setSessionPinned(sessionId, pinned)
                                      }
                                      removeWorkspaceBusy={sessionMutationBusy}
                                      onRemoveWorkspace={(workspacePath) =>
                                        runtime.removeWorkspace(workspacePath)
                                      }
                                      unseenCompletedSessionIds={runtime.unseenCompletedSessionIds}
                                    />
                                  </ThreadSidebarShell>

                                  {surfaceNav.settingsMode ? (
                                    <div
                                      data-spirit-surface="settings-shell"
                                      className={cn(
                                        "flex min-h-0 min-w-0 flex-1 flex-col",
                                        desktopTranslucencyTintClass(useContentTranslucency),
                                      )}
                                    >
                                      <DesktopLayoutChromeBar
                                        useTranslucency={useTranslucency}
                                        showWorkspaceToggle={false}
                                      />
                                      <Suspense fallback={null}>
                                        <SettingsView
                                          useTranslucency={useTranslucency}
                                          tab={surfaceNav.settingsTab}
                                          extensionSettingsId={surfaceNav.extensionSettingsId}
                                          font={font}
                                          onFontChange={setFont}
                                          clickablePointerCursor={clickablePointerCursor}
                                          onClickablePointerCursorChange={setClickablePointerCursor}
                                          fontSmoothing={fontSmoothing}
                                          onFontSmoothingChange={setFontSmoothing}
                                          settings={runtime.settings}
                                          snapshot={snapshot}
                                          providerCatalog={runtime.providerCatalog}
                                          providerInstances={runtime.providerInstances}
                                          apiReady={runtime.apiReady}
                                          busyAction={runtime.busyAction}
                                          modelsBusy={runtime.busyAction === "models"}
                                          modelsPreviewBusy={runtime.busyAction === "modelsPreview"}
                                          mcpsBusy={runtime.busyAction === "mcps"}
                                          hooksBusy={runtime.busyAction === "hooks"}
                                          skillsBusy={runtime.busyAction === "skills"}
                                          rulesBusy={runtime.busyAction === "rules"}
                                          extensionsBusy={
                                            runtime.busyAction === "extensions" ||
                                            runtime.busyAction === "extensionsImport"
                                          }
                                          isElectronShell={isElectronShell}
                                          onSavePatch={runtime.saveSettingsPatch}
                                          onPairRemoteControl={runtime.pairRemoteControl}
                                          onApproveRemoteControlPairing={
                                            runtime.approveRemoteControlPairing
                                          }
                                          onRejectRemoteControlPairing={
                                            runtime.rejectRemoteControlPairing
                                          }
                                          onCancelRemoteControlPairing={
                                            runtime.cancelRemoteControlPairing
                                          }
                                          onRevokeRemoteControlDevice={
                                            runtime.revokeRemoteControlDevice
                                          }
                                          onProviderConnect={runtime.providerConnect}
                                          onProviderDisconnect={runtime.providerDisconnect}
                                          onProviderModelsRefresh={runtime.providerModelsRefresh}
                                          onProviderModelsAdd={runtime.providerModelsAdd}
                                          onProviderAuthBegin={runtime.providerAuthBegin}
                                          onProviderAuthPoll={runtime.providerAuthPoll}
                                          onProviderAuthCancel={runtime.providerAuthCancel}
                                          onOpenExternalUrl={runtime.openExternalUrl}
                                          onAddMcpServer={runtime.addMcpServer}
                                          onUpdateExtensionSettings={
                                            runtime.updateExtensionSettings
                                          }
                                          onDeleteMcpServer={runtime.deleteMcpServer}
                                          onSaveHookEntry={runtime.saveHookEntry}
                                          onDeleteHookEntry={runtime.deleteHookEntry}
                                          onInspectMcpServer={runtime.inspectMcpServer}
                                          onCreateSkill={runtime.createSkill}
                                          onCreateRule={runtime.createRule}
                                          onStartCompactionUiDemo={() => {
                                            longConversationListDemo.stop();
                                            approvalPreviewDemo.stop();
                                            toolCardPreviewDemo.stop();
                                            surfaceNav.setActiveSurface("conversation");
                                            compactionDemo.start();
                                          }}
                                          onStartLongConversationListDemo={() => {
                                            compactionDemo.stop();
                                            approvalPreviewDemo.stop();
                                            toolCardPreviewDemo.stop();
                                            surfaceNav.setActiveSurface("conversation");
                                            longConversationListDemo.start();
                                          }}
                                          onStartApprovalPreviewDemo={() => {
                                            compactionDemo.stop();
                                            longConversationListDemo.stop();
                                            toolCardPreviewDemo.stop();
                                            surfaceNav.setActiveSurface("conversation");
                                            approvalPreviewDemo.start();
                                          }}
                                          onStartToolCardPreviewDemo={() => {
                                            compactionDemo.stop();
                                            longConversationListDemo.stop();
                                            approvalPreviewDemo.stop();
                                            surfaceNav.setActiveSurface("conversation");
                                            toolCardPreviewDemo.start();
                                          }}
                                          onDeleteSkill={runtime.deleteSkill}
                                          onDeleteRule={runtime.deleteRule}
                                          onListDreamsOverview={runtime.listDreamsOverview}
                                          onGenerateSkillNavigate={() => {
                                            surfaceNav.handlePrefillComposerSkillChip(
                                              "create-skill",
                                            );
                                          }}
                                          onGenerateRuleNavigate={() => {
                                            surfaceNav.handlePrefillComposerSkillChip(
                                              "create-rule",
                                            );
                                          }}
                                          onGenerateHookNavigate={() => {
                                            surfaceNav.handlePrefillComposerSkillChip(
                                              "create-hook",
                                            );
                                          }}
                                        />
                                      </Suspense>
                                    </div>
                                  ) : surfaceNav.automationsMode ? (
                                    <div
                                      data-spirit-surface="automations-layout"
                                      className={cn(
                                        "flex min-h-0 min-w-0 flex-1 flex-col",
                                        desktopTranslucencyTintClass(useContentTranslucency),
                                      )}
                                    >
                                      <DesktopLayoutChromeBar
                                        useTranslucency={useTranslucency}
                                        showWorkspaceToggle={false}
                                      />
                                      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                                        <Suspense fallback={null}>
                                          {surfaceNav.automationDetailMode &&
                                          surfaceNav.selectedAutomationId ? (
                                            <AutomationDetailView
                                              automationId={surfaceNav.selectedAutomationId}
                                              snapshot={snapshot}
                                              pickerModels={runtime.pickerModels}
                                              pickerProviders={runtime.pickerProviders}
                                              pickerProviderCatalog={runtime.pickerProviderCatalog}
                                              onBack={() => {
                                                surfaceNav.setSelectedAutomationId(null);
                                                surfaceNav.setActiveSurface("automations");
                                              }}
                                              onOpenSession={(sessionId) => {
                                                surfaceNav.beginSessionNavigation(sessionId);
                                              }}
                                              getAutomation={runtime.getAutomation}
                                              updateAutomation={(id, patch) =>
                                                void runtime.updateAutomation(id, patch)
                                              }
                                              settingsDisabled={
                                                !runtime.apiReady ||
                                                runtime.busyAction === "automation"
                                              }

                                              triggerRuntime={automationTriggerRuntime}
                                              onAddWorkspace={() =>
                                                void runtime
                                                  .pickWorkspaceDirectory?.()
                                                  .then((path) => {
                                                    if (path) {
                                                      void runtime.rememberWorkspaceRoot(path);
                                                    }
                                                  })
                                              }
                                            />
                                          ) : (
                                            <AutomationsView
                                              snapshot={snapshot}
                                              apiReady={runtime.apiReady}
                                              busyAction={runtime.busyAction}

                                              onGenerateAutomation={() =>
                                                void surfaceNav.handleGenerateAutomation()
                                              }
                                              onCreateAutomation={() =>
                                                surfaceNav.setCreateAutomationDialogOpen(true)
                                              }
                                              onOpenAutomation={(automationId) => {
                                                surfaceNav.setSelectedAutomationId(automationId);
                                                surfaceNav.setActiveSurface("automation-detail");
                                              }}
                                              onDeleteAutomation={async (automationId) => {
                                                await runtime.deleteAutomation(automationId);
                                                if (
                                                  surfaceNav.selectedAutomationId === automationId
                                                ) {
                                                  surfaceNav.setSelectedAutomationId(null);
                                                  surfaceNav.setActiveSurface("automations");
                                                }
                                              }}
                                            />
                                          )}
                                        </Suspense>
                                        <Suspense fallback={null}>
                                          {createAutomationDialogMounted ? (
                                            <CreateAutomationDialog
                                              open={surfaceNav.createAutomationDialogOpen}
                                              onOpenChange={
                                                surfaceNav.setCreateAutomationDialogOpen
                                              }
                                              snapshot={snapshot}
                                              pickerModels={runtime.pickerModels}
                                              pickerProviders={runtime.pickerProviders}
                                              pickerProviderCatalog={runtime.pickerProviderCatalog}
                                              disabled={
                                                !runtime.apiReady ||
                                                runtime.busyAction === "automation"
                                              }

                                              triggerRuntime={automationTriggerRuntime}
                                              onSubmit={(request) =>
                                                void runtime.createAutomation(request)
                                              }
                                              onAddWorkspace={() =>
                                                void runtime
                                                  .pickWorkspaceDirectory?.()
                                                  .then((path) => {
                                                    if (path) {
                                                      void runtime.rememberWorkspaceRoot(path);
                                                    }
                                                  })
                                              }
                                            />
                                          ) : null}
                                        </Suspense>
                                      </div>
                                    </div>
                                  ) : surfaceNav.marketplaceMode ? (
                                    <div
                                      data-spirit-surface="marketplace-layout"
                                      className={cn(
                                        "flex min-h-0 min-w-0 flex-1 flex-col",
                                        desktopTranslucencyTintClass(useContentTranslucency),
                                      )}
                                    >
                                      <DesktopLayoutChromeBar
                                        useTranslucency={useTranslucency}
                                        showWorkspaceToggle={false}
                                      />
                                      <Suspense fallback={null}>
                                        <MarketplaceView
                                          revealRequest={surfaceNav.marketplaceReveal}
                                          useTranslucency={useContentTranslucency}
                                          snapshot={snapshot}
                                          providerCatalog={runtime.providerCatalog}
                                          extensionsBusy={
                                            runtime.busyAction === "extensions" ||
                                            runtime.busyAction === "extensionsImport"
                                          }
                                          extensionsInstalling={
                                            runtime.busyAction === "extensionsImport"
                                          }
                                          onImportExtension={runtime.importExtension}
                                          onInstallMarketplaceExtension={
                                            runtime.installMarketplaceExtension
                                          }
                                          onUpdateExtension={runtime.updateExtension}
                                          onAddMarketplaceSource={runtime.addMarketplaceSource}
                                          onRemoveMarketplaceSource={
                                            runtime.removeMarketplaceSource
                                          }
                                          onPickMarketplaceDirectory={
                                            runtime.pickWorkspaceDirectory
                                          }
                                          onDeleteExtension={runtime.deleteExtension}
                                          onSetExtensionEnabled={runtime.setExtensionEnabled}
                                          onInvokeExtensionAction={runtime.invokeExtensionAction}
                                          supportsExtensionActions={true}
                                          onGenerateExtensionNavigate={() => {
                                            surfaceNav.handlePrefillComposerSkillChip(
                                              "create-extension",
                                            );
                                          }}
                                        />
                                      </Suspense>
                                    </div>
                                  ) : null}

                                  {surfaceNav.preserveConversationSurface ? (
                                    <div
                                      className={cn(
                                        "flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden",
                                        desktopTranslucencyTintInnerClass(useContentTranslucency),
                                        surfaceNav.settingsMode && "hidden",
                                      )}
                                      aria-hidden={surfaceNav.settingsMode}
                                    >
                                      <div className="flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden">
                                        <div
                                          data-spirit-surface="conversation-main-column"
                                          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
                                        >
                                          <ConversationSplitRoot
                                            useTranslucency={useContentTranslucency}
                                            renderPane={(pane) => (
                                              <ConversationPaneHost
                                                key={pane.paneId}
                                                runtime={runtime}
                                                baseSnapshot={snapshot}
                                                sessionId={pane.sessionId}
                                                paneId={pane.paneId}
                                                isFocused={pane.isFocused}
                                                isAnchorPane={pane.isAnchorPane}
                                                isThreadSidebarAnchorPane={
                                                  pane.isThreadSidebarAnchorPane
                                                }
                                                useIsolatedPane={pane.useIsolatedPane}
                                                splitPaneCount={pane.splitPaneCount}
                                                onFocusPane={pane.onFocusPane}
                                                onSideChat={pane.onSideChat}
                                                onSplit={pane.onSplit}
                                                onSplitVertical={pane.onSplitVertical}
                                                onClosePane={pane.onClosePane}
                                                showClosePane={pane.showClosePane}
                                                paneReorderEnabled={pane.paneReorderEnabled}
                                                onPaneDragStart={pane.onPaneDragStart}
                                                onPaneDragLeave={pane.onPaneDragLeave}
                                                onPaneDrop={pane.onPaneDrop}
                                                onSidebarSessionDrop={pane.onSidebarSessionDrop}
                                                paneDropOverlayActive={pane.paneDropOverlayActive}
                                                paneDragSourcePaneId={pane.paneDragSourcePaneId}
                                                sidebarSessionDragActive={
                                                  pane.sidebarSessionDragActive
                                                }
                                                useTranslucency={useContentTranslucency}
                                                subagentViewActive={subagentViewActive}
                                                subagentViewer={subagentViewer}
                                                compactionDemo={compactionDemo}
                                                longConversationListDemo={longConversationListDemo}
                                                approvalPreviewDemo={approvalPreviewDemo}
                                                toolCardPreviewDemo={toolCardPreviewDemo}
                                                newThreadBusy={newThreadBusy}
                                                onNewThread={handleNewThread}
                                                deleteSessionBusy={sessionMutationBusy}
                                                onDeleteSession={(sessionId) =>
                                                  runtime.deleteSession(sessionId)
                                                }
                                                renameSessionBusy={sessionMutationBusy}
                                                onRenameSession={(sessionId, displayName) =>
                                                  runtime.renameSession(sessionId, displayName)
                                                }
                                                onTogglePinSession={(sessionId, pinned) =>
                                                  runtime.setSessionPinned(sessionId, pinned)
                                                }
                                                workspaceTools={workspaceTools}

                                                onCompactionDemoStop={compactionDemo.stop}
                                                onLongConversationListDemoStop={
                                                  longConversationListDemo.stop
                                                }
                                                onApprovalPreviewDemoStop={approvalPreviewDemo.stop}
                                                onToolCardPreviewDemoStop={toolCardPreviewDemo.stop}
                                                t={t}
                                                language={i18n.language}
                                              />
                                            )}
                                          />
                                        </div>
                                        <ConversationWorkspaceToolsDock
                                          useTranslucency={useContentTranslucency}
                                          snapshot={snapshot}
                                          runtime={runtime}
                                          conversation={conversation}
                                          composer={composer}
                                          workspaceTools={workspaceTools}
                                        />
                                      </div>
                                    </div>
                                  ) : null}
                                </ConversationSplitProvider>
                              </FocusedPaneComposerProvider>
                            </McpAppGlobalHostProvider>
                          </McpAppWorkspaceTabBridgeProvider>
                        </div>
                      </div>

                      <ExtensionViewHost
                        extensionsList={snapshot?.extensionsList}
                        sessionKey={snapshot?.activeSession?.sessionId}
                        hostRequest={snapshot?.pendingExtensionUi}
                        onHostResult={runtime.resolveExtensionUi}
                        onRequest={runtime.invokeExtensionViewRequest}
                      />

                      <ExtensionMessageBoxHost
                        pendingRequests={snapshot?.pendingExtensionHostRequests}
                        onReply={runtime.replyExtensionHostRequest}
                      />

                      <Suspense fallback={null}>
                        {actionPickerMounted ? (
                          <ActionPickerDialog
                            open={composer.actionPickerOpen}
                            onOpenChange={composer.setActionPickerOpen}
                            onSelect={composer.runActionPaletteItem}
                            onSavePatch={runtime.saveSettingsPatch}
                            taskItems={runtime.taskMenuItems}
                            onRunTask={(key) => void runTaskByKey(key)}
                            isItemDisabled={composer.isActionPaletteItemDisabled}
                            shouldIncludeItem={composer.filterActionPaletteItem}
                          />
                        ) : null}
                      </Suspense>

                      <TaskInstanceLimitDialog />

                      <Suspense fallback={null}>
                        {filePickerMounted ? (
                          <WorkspaceFilePickerDialog
                            open={composer.filePickerOpen}
                            onOpenChange={composer.setFilePickerOpen}
                            workspaceRoot={snapshot?.workspaceRoot ?? ""}
                            workspaceBinding={snapshot?.workspaceBinding ?? "project"}
                            recentFiles={composer.recentFilePool.fileDisplayPaths}
                            onValidateRecentFiles={composer.recentFilePool.validateEntries}
                            onOpenPlan={() => workspaceTools.openWorkspacePlan()}
                            onOpenWorkspaceFile={(relativePath) => {
                              if (isWorkspaceReferenceDirectoryPath(relativePath)) {
                                workspaceTools.revealWorkspaceDirectory(
                                  normalizeWorkspaceReferenceDirectoryPath(relativePath),
                                );
                                return;
                              }
                              workspaceTools.openWorkspaceFile(relativePath, {
                                viewMode: isMarkdownPath(relativePath) ? "preview" : "edit",
                              });
                            }}
                            onOpenExternalFile={(absolutePath) => {
                              workspaceTools.openEditorFile({
                                scope: "external",
                                absolutePath,
                                viewMode: isMarkdownPath(absolutePath) ? "preview" : "edit",
                              });
                            }}
                            statHostTextFile={runtime.statHostTextFile}
                            indexReady={composer.workspaceFileIndex.ready}
                            searchWorkspaceFiles={composer.workspaceFileIndex.searchFilesOnly}
                          />
                        ) : null}
                      </Suspense>

                      <WorkspaceCapabilityTrustDialog
                        // The prompt must not preempt the launch overlay: while the splash/OOBE
                        // is up the app body is still hidden, so hold the request until the
                        // exit animation has finished.
                        pending={
                          shellUnderlayHidden
                            ? undefined
                            : snapshot?.pendingWorkspaceCapabilityTrust
                        }
                        busy={runtime.busyAction === "workspaceTrust"}
                        onReply={(decision) => {
                          void runtime.replyWorkspaceCapabilityTrust(decision);
                        }}
                      />
                    </div>
                  </div>
                </div>
              </ThreadSidebarChromeProvider>
            </EditCommandStateProvider>
          </WorkspaceMarkdownLinkProvider>
        </WorkspaceFileIconProvider>
      </ComposerLabelsProvider>
    </ExtensionUiGrantProvider>
  );
}
