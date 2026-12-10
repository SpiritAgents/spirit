import { OPEN_EXTENSION_DETAILS_EVENT } from "@/lib/extension-navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import type { TFunction } from "i18next";

import type { ThreadSidebarChromeApi } from "@/contexts/thread-sidebar-chrome-context";
import type { SettingsSidebarTab } from "@/components/thread-sidebar";
import type { useDesktopRuntime } from "@/hooks/useDesktopRuntime";
import { resolveEffectiveEmptySession } from "@/lib/conversation-empty-session";
import {
  resolveSessionNavPending,
  type SessionNavTarget,
} from "@/lib/conversation-navigation-pending";
import type { FocusedPaneComposerControls } from "@/lib/focused-pane-composer-controls";
import { sameWorkspacePath } from "@/lib/workspace-display-label";
import type { DesktopSnapshot } from "@/types";

type DesktopRuntime = ReturnType<typeof useDesktopRuntime>;

export type AppSurface =
  | "conversation"
  | "settings"
  | "marketplace"
  | "automations"
  | "automation-detail";

export type NonSettingsSurface = "conversation" | "marketplace" | "automations";

type PendingSessionNav = SessionNavTarget & { fromSurface: AppSurface };

export type UseAppSurfaceNavigationOptions = {
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  sessionMessages: DesktopSnapshot["conversation"]["messages"];
  subagentViewActive: boolean;
  compactionDemoActive: boolean;
  longConversationListDemoActive: boolean;
  approvalPreviewDemoActive: boolean;
  toolCardPreviewDemoActive: boolean;
  newThreadBusy: boolean;
  t: TFunction;
  composerAutomationApiRef?: MutableRefObject<FocusedPaneComposerControls | null>;
};

export function useAppSurfaceNavigation({
  runtime,
  snapshot,
  sessionMessages,
  subagentViewActive,
  compactionDemoActive,
  longConversationListDemoActive,
  approvalPreviewDemoActive,
  toolCardPreviewDemoActive,
  newThreadBusy,
  t,
  composerAutomationApiRef,
}: UseAppSurfaceNavigationOptions) {
  const [activeSurface, setActiveSurface] = useState<AppSurface>("conversation");
  const activeSurfaceRef = useRef(activeSurface);
  useLayoutEffect(() => {
    activeSurfaceRef.current = activeSurface;
  }, [activeSurface]);

  const [sessionNavTarget, setSessionNavTarget] = useState<PendingSessionNav | null>(null);
  const sessionNavTargetRef = useRef<PendingSessionNav | null>(null);
  const updateSessionNavTarget = useCallback((next: PendingSessionNav | null) => {
    sessionNavTargetRef.current = next;
    setSessionNavTarget(next);
  }, []);
  const [lastNonSettingsSurface, setLastNonSettingsSurface] =
    useState<NonSettingsSurface>("conversation");
  const [selectedAutomationId, setSelectedAutomationId] = useState<string | null>(null);
  const [createAutomationDialogOpen, setCreateAutomationDialogOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsSidebarTab>("models");
  const [extensionSettingsId, setExtensionSettingsId] = useState<string | null>(null);
  const threadSidebarChromeApiRef = useRef<ThreadSidebarChromeApi | null>(null);

  const sessionNavPending = resolveSessionNavPending({ navTarget: sessionNavTarget, snapshot });

  // The intent is fulfilled once the snapshot shows the target session; clear it
  // so a later foreground change (new thread, delete-and-open-next) is not mistaken
  // for this navigation still being in flight.
  if (sessionNavTarget && !sessionNavPending) {
    setSessionNavTarget(null);
  }
  useLayoutEffect(() => {
    sessionNavTargetRef.current = sessionNavTarget;
  }, [sessionNavTarget]);

  const [marketplaceReveal, setMarketplaceReveal] = useState<{
    extensionId: string;
    nonce: number;
  } | null>(null);
  useEffect(() => {
    const open = (event: Event) => {
      const extensionId = (event as CustomEvent<{ extensionId: string }>).detail?.extensionId;
      if (!extensionId) return;
      setMarketplaceReveal((previous) => ({ extensionId, nonce: (previous?.nonce ?? 0) + 1 }));
      setLastNonSettingsSurface("marketplace");
      setActiveSurface("marketplace");
    };
    window.addEventListener(OPEN_EXTENSION_DETAILS_EVENT, open);
    return () => window.removeEventListener(OPEN_EXTENSION_DETAILS_EVENT, open);
  }, []);

  const settingsMode = activeSurface === "settings";
  const marketplaceMode = activeSurface === "marketplace";
  const automationsMode = activeSurface === "automations" || activeSurface === "automation-detail";
  const automationDetailMode = activeSurface === "automation-detail";
  // Settings hides the conversation tree instead of unmounting it. Remounting
  // ConversationView reloads the PR tools panel into its skeleton. Returning
  // still focuses the composer; that path keys off surface re-entry, not a remount.
  const preserveConversationSurface =
    activeSurface === "conversation" || (settingsMode && lastNonSettingsSurface === "conversation");

  const isEmptySession = resolveEffectiveEmptySession({
    sessionMessageCount: sessionMessages.length,
    subagentViewActive,
    compactionDemoActive,
    longConversationListDemoActive,
    approvalPreviewDemoActive,
    toolCardPreviewDemoActive,
    newThreadBusy,
  });

  const runtimeBusyAction = runtime.busyAction;
  const runtimeResetSession = runtime.resetSession;
  const runtimeSwitchWorkspaceRoot = runtime.switchWorkspaceRoot;
  const runtimeOpenSession = runtime.openSession;
  const snapshotActiveSessionId = snapshot?.activeSession?.sessionId;
  const snapshotWorkspaceBinding = snapshot?.workspaceBinding;
  const snapshotWorkspaceRoot = snapshot?.workspaceRoot;

  const handleNewThread = useCallback(() => {
    if (runtimeBusyAction === "reset") {
      return;
    }
    updateSessionNavTarget(null);
    setLastNonSettingsSurface("conversation");
    setActiveSurface("conversation");
    void runtimeResetSession();
  }, [runtimeBusyAction, runtimeResetSession, updateSessionNavTarget]);

  const handleNewThreadInWorkspace = useCallback(
    async (workspaceRoot: string) => {
      const trimmed = workspaceRoot.trim();
      if (!trimmed) {
        return;
      }

      updateSessionNavTarget(null);
      setLastNonSettingsSurface("conversation");
      setActiveSurface("conversation");

      const currentRoot = snapshotWorkspaceRoot?.trim() ?? "";
      const needsSwitch =
        snapshotWorkspaceBinding !== "project" ||
        !currentRoot ||
        !sameWorkspacePath(currentRoot, trimmed);

      if (needsSwitch) {
        const switched = await runtimeSwitchWorkspaceRoot(trimmed);
        if (!switched) {
          return;
        }
      }

      await runtimeResetSession();
    },
    [
      runtimeResetSession,
      runtimeSwitchWorkspaceRoot,
      snapshotWorkspaceBinding,
      snapshotWorkspaceRoot,
      updateSessionNavTarget,
    ],
  );

  const beginSessionNavigation = useCallback(
    (sessionId: string) => {
      // Re-clicking the foreground session is a plain surface switch: its data
      // is already on screen, so there is nothing to freeze on. Opening it again
      // would also fulfill the intent at birth (navPending is false from the
      // start), which used to eat the intent before openSession resolved and
      // leave the page stuck.
      if (snapshotActiveSessionId && snapshotActiveSessionId === sessionId) {
        setLastNonSettingsSurface("conversation");
        setActiveSurface("conversation");
        return;
      }
      const intent: PendingSessionNav = { sessionId, fromSurface: activeSurfaceRef.current };
      updateSessionNavTarget(intent);
      void runtimeOpenSession(sessionId).then((opened) => {
        if (sessionNavTargetRef.current !== intent) {
          return; // superseded by a newer navigation intent, which owns the outcome
        }
        if (!opened) {
          updateSessionNavTarget(null);
          return;
        }
        // Freeze navigation: switch only once the target session's snapshot has
        // landed, and only if the user has not headed to another page meanwhile.
        if (activeSurfaceRef.current === intent.fromSurface) {
          setLastNonSettingsSurface("conversation");
          setActiveSurface("conversation");
          return;
        }
        updateSessionNavTarget(null);
      });
    },
    [runtimeOpenSession, snapshotActiveSessionId, updateSessionNavTarget],
  );

  const handlePrefillComposerSkillChip = useCallback(
    (skillName: string) => {
      setLastNonSettingsSurface("conversation");
      setActiveSurface("conversation");
      queueMicrotask(() => {
        composerAutomationApiRef?.current?.prefillSkillChip(skillName);
      });
    },
    [composerAutomationApiRef, setActiveSurface, setLastNonSettingsSurface],
  );

  const handleGenerateAutomation = useCallback(async () => {
    updateSessionNavTarget(null);
    setLastNonSettingsSurface("conversation");
    setActiveSurface("conversation");
    const seed = t("automations.generateComposerSeed");
    const resetOk = await runtimeResetSession({ composerSeed: seed });
    if (!resetOk) {
      return;
    }
    const composerApi = composerAutomationApiRef?.current;
    composerApi?.setSlashSelectedIndex(-1);
    queueMicrotask(() => {
      composerApi?.focusComposer();
    });
  }, [composerAutomationApiRef, runtimeResetSession, t, updateSessionNavTarget]);

  const handleOpenSettings = useCallback(() => {
    threadSidebarChromeApiRef.current?.openSidebar();
    const current = activeSurfaceRef.current;
    if (current !== "settings") {
      setLastNonSettingsSurface(
        current === "marketplace"
          ? "marketplace"
          : current === "automations" || current === "automation-detail"
            ? "automations"
            : "conversation",
      );
    }
    setActiveSurface("settings");
  }, []);

  const handleCloseSettings = useCallback(() => {
    if (activeSurfaceRef.current !== "settings") {
      return;
    }
    setActiveSurface(lastNonSettingsSurface);
  }, [lastNonSettingsSurface]);

  const handleEnsureConversationSurface = useCallback(() => {
    setLastNonSettingsSurface("conversation");
    setActiveSurface("conversation");
  }, []);

  const handleOpenMarketplace = useCallback(() => {
    threadSidebarChromeApiRef.current?.openSidebar();
    setLastNonSettingsSurface("marketplace");
    setActiveSurface("marketplace");
  }, []);

  const handleOpenAutomations = useCallback(() => {
    threadSidebarChromeApiRef.current?.openSidebar();
    setLastNonSettingsSurface("automations");
    setSelectedAutomationId(null);
    setActiveSurface("automations");
  }, []);

  const handleSettingsTabChange = useCallback((tab: SettingsSidebarTab) => {
    setExtensionSettingsId(null);
    setSettingsTab(tab);
  }, []);

  const handleExtensionSettingsChange = useCallback((id: string | null) => {
    setExtensionSettingsId(id);
  }, []);

  const extensionSettingsItems = useMemo(
    () =>
      (snapshot?.extensionsList ?? [])
        .filter((item) => item.enabled && item.desktopSettingsPage)
        .map((item) => ({
          id: item.id,
          label: item.desktopSettingsPage?.title ?? item.displayName,
        })),
    [snapshot?.extensionsList],
  );

  return {
    marketplaceReveal,
    activeSurface,
    setActiveSurface,
    activeSurfaceRef,
    beginSessionNavigation,
    lastNonSettingsSurface,
    setLastNonSettingsSurface,
    selectedAutomationId,
    setSelectedAutomationId,
    createAutomationDialogOpen,
    setCreateAutomationDialogOpen,
    settingsTab,
    setSettingsTab,
    extensionSettingsId,
    setExtensionSettingsId,
    threadSidebarChromeApiRef,
    settingsMode,
    marketplaceMode,
    automationsMode,
    automationDetailMode,
    preserveConversationSurface,
    isEmptySession,
    handleNewThread,
    handleNewThreadInWorkspace,
    handleGenerateAutomation,
    handlePrefillComposerSkillChip,
    handleOpenSettings,
    handleCloseSettings,
    handleEnsureConversationSurface,
    handleOpenMarketplace,
    handleOpenAutomations,
    handleSettingsTabChange,
    handleExtensionSettingsChange,
    extensionSettingsItems,
  };
}
