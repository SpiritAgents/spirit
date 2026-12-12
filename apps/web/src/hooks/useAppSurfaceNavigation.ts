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
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import {
  canGoBack as canGoBackHistory,
  canGoForward as canGoForwardHistory,
  createEmptyNavigationHistory,
  getCurrentNavigationHistoryEntry,
  pruneNavigationHistory,
  pushNavigationHistory,
  replaceCurrentNavigationHistoryEntry,
  stepNavigationHistory,
  type AppNavigationHistoryDirection,
  type AppNavigationHistoryEntry,
  type AppNavigationHistoryState,
} from "@/lib/app-navigation-history";
import { resolveEffectiveEmptySession } from "@/lib/conversation-empty-session";
import {
  resolveSessionNavPending,
  type SessionNavTarget,
} from "@/lib/conversation-navigation-pending";
import type { FocusedPaneComposerControls } from "@/lib/focused-pane-composer-controls";
import { sameWorkspacePath } from "@spiritagent/ui/chrome/workspace-display-label";
import type { DesktopSnapshot } from "@spiritagent/api/types";

export type AppSurface =
  | "conversation"
  | "settings"
  | "marketplace"
  | "automations"
  | "automation-detail";

export type NonSettingsSurface = "conversation" | "marketplace" | "automations";

type PendingSessionNav = SessionNavTarget & {
  fromSurface: AppSurface;
  recordHistory: boolean;
  traversalId?: number;
  direction?: AppNavigationHistoryDirection;
};

type PendingHistorySession = {
  traversalId: number;
  sessionId: string | null;
};

export type UseAppSurfaceNavigationOptions = {
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  activeSessionId?: string | null;
  sessionMessages: DesktopSnapshot["conversation"]["messages"];
  subagentViewActive: boolean;
  compactionDemoActive: boolean;
  longConversationListDemoActive: boolean;
  approvalPreviewDemoActive: boolean;
  toolCardPreviewDemoActive: boolean;
  newThreadBusy: boolean;
  t: TFunction;
  composerAutomationApiRef?: MutableRefObject<FocusedPaneComposerControls | null>;
  onBeforeNewThreadNavigation?: () => void;
};

export function useAppSurfaceNavigation({
  runtime,
  snapshot,
  activeSessionId,
  sessionMessages,
  subagentViewActive,
  compactionDemoActive,
  longConversationListDemoActive,
  approvalPreviewDemoActive,
  toolCardPreviewDemoActive,
  newThreadBusy,
  t,
  composerAutomationApiRef,
  onBeforeNewThreadNavigation,
}: UseAppSurfaceNavigationOptions) {
  const [activeSurface, setActiveSurface] = useState<AppSurface>("conversation");
  const [composerFocusRequestId, setComposerFocusRequestId] = useState(0);
  const requestComposerFocus = useCallback(() => {
    setComposerFocusRequestId((count) => count + 1);
  }, []);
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
  const selectedAutomationIdRef = useRef(selectedAutomationId);
  useLayoutEffect(() => {
    selectedAutomationIdRef.current = selectedAutomationId;
  }, [selectedAutomationId]);
  const [selectedMarketplaceExtensionId, setSelectedMarketplaceExtensionId] = useState<
    string | null
  >(null);
  const selectedMarketplaceExtensionIdRef = useRef(selectedMarketplaceExtensionId);
  useLayoutEffect(() => {
    selectedMarketplaceExtensionIdRef.current = selectedMarketplaceExtensionId;
  }, [selectedMarketplaceExtensionId]);
  const [createAutomationDialogOpen, setCreateAutomationDialogOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsSidebarTab>("models");
  const settingsTabRef = useRef(settingsTab);
  useLayoutEffect(() => {
    settingsTabRef.current = settingsTab;
  }, [settingsTab]);
  const [extensionSettingsId, setExtensionSettingsId] = useState<string | null>(null);
  const extensionSettingsIdRef = useRef(extensionSettingsId);
  useLayoutEffect(() => {
    extensionSettingsIdRef.current = extensionSettingsId;
  }, [extensionSettingsId]);
  const threadSidebarChromeApiRef = useRef<ThreadSidebarChromeApi | null>(null);

  const [historyState, setHistoryState] = useState<AppNavigationHistoryState>(
    createEmptyNavigationHistory,
  );
  const historyStateRef = useRef(historyState);
  const historyTraversalIdRef = useRef(0);
  const pendingHistorySessionRef = useRef<PendingHistorySession | null>(null);

  const commitHistoryState = useCallback((next: AppNavigationHistoryState) => {
    if (next === historyStateRef.current) {
      return;
    }
    historyStateRef.current = next;
    setHistoryState(next);
  }, []);

  const recordHistoryEntry = useCallback(
    (entry: AppNavigationHistoryEntry) => {
      historyTraversalIdRef.current += 1;
      pendingHistorySessionRef.current = null;
      commitHistoryState(pushNavigationHistory(historyStateRef.current, entry));
    },
    [commitHistoryState],
  );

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

  useEffect(() => {
    const open = (event: Event) => {
      const extensionId = (event as CustomEvent<{ extensionId: string }>).detail?.extensionId;
      if (!extensionId) return;
      setSelectedMarketplaceExtensionId(extensionId);
      setLastNonSettingsSurface("marketplace");
      setActiveSurface("marketplace");
      recordHistoryEntry({ surface: "marketplace", extensionId });
    };
    window.addEventListener(OPEN_EXTENSION_DETAILS_EVENT, open);
    return () => window.removeEventListener(OPEN_EXTENSION_DETAILS_EVENT, open);
  }, [recordHistoryEntry]);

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
  const effectiveActiveSessionId = activeSessionId ?? snapshotActiveSessionId ?? null;
  const currentConversationSessionId = isEmptySession ? null : effectiveActiveSessionId;
  const currentConversationSessionIdRef = useRef(currentConversationSessionId);
  useLayoutEffect(() => {
    currentConversationSessionIdRef.current = currentConversationSessionId;
  }, [currentConversationSessionId]);
  const snapshotWorkspaceBinding = snapshot?.workspaceBinding;
  const snapshotWorkspaceRoot = snapshot?.workspaceRoot;
  const snapshotLoadedRef = useRef(snapshot !== null);
  useLayoutEffect(() => {
    snapshotLoadedRef.current = snapshot !== null;
  }, [snapshot]);

  const buildCurrentSurfaceHistoryEntry = useCallback((): AppNavigationHistoryEntry => {
    const surface = activeSurfaceRef.current;
    if (surface === "settings") {
      return {
        surface: "settings",
        settingsTab: settingsTabRef.current,
        extensionSettingsId: extensionSettingsIdRef.current,
      };
    }
    if (surface === "marketplace") {
      return {
        surface: "marketplace",
        extensionId: selectedMarketplaceExtensionIdRef.current,
      };
    }
    if (surface === "automations") {
      return { surface: "automations" };
    }
    if (surface === "automation-detail" && selectedAutomationIdRef.current) {
      return {
        surface: "automation-detail",
        automationId: selectedAutomationIdRef.current,
      };
    }
    return {
      surface: "conversation",
      sessionId: currentConversationSessionIdRef.current,
    };
  }, []);

  const commitPrunedHistory = useCallback(
    (
      baseState: AppNavigationHistoryState,
      shouldKeep: (entry: AppNavigationHistoryEntry) => boolean,
    ) => {
      const pruned = pruneNavigationHistory(baseState, shouldKeep);
      if (pruned.entries.length === 0 && snapshotLoadedRef.current) {
        commitHistoryState(pushNavigationHistory(pruned, buildCurrentSurfaceHistoryEntry()));
        return;
      }
      commitHistoryState(pruned);
    },
    [buildCurrentSurfaceHistoryEntry, commitHistoryState],
  );

  const seenSessionIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (runtime.sessionsLoadError) {
      return;
    }
    const currentIds = new Set(runtime.sessions.map((session) => session.sessionId));
    const deletedIds = new Set<string>();
    for (const previousId of seenSessionIdsRef.current) {
      if (!currentIds.has(previousId)) {
        deletedIds.add(previousId);
      }
    }
    seenSessionIdsRef.current = currentIds;
    if (deletedIds.size === 0) {
      return;
    }
    commitPrunedHistory(
      historyStateRef.current,
      (entry) =>
        entry.surface !== "conversation" ||
        entry.sessionId === null ||
        !deletedIds.has(entry.sessionId),
    );
  }, [commitPrunedHistory, runtime.sessions, runtime.sessionsLoadError]);

  const seenAutomationIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!snapshot) {
      return;
    }
    const currentIds = new Set((snapshot.automationsList ?? []).map((automation) => automation.id));
    const deletedIds = new Set<string>();
    for (const previousId of seenAutomationIdsRef.current) {
      if (!currentIds.has(previousId)) {
        deletedIds.add(previousId);
      }
    }
    seenAutomationIdsRef.current = currentIds;
    if (deletedIds.size === 0) {
      return;
    }
    commitPrunedHistory(
      historyStateRef.current,
      (entry) => entry.surface !== "automation-detail" || !deletedIds.has(entry.automationId),
    );
  }, [commitPrunedHistory, snapshot]);

  // Tracks the active empty draft's session ID so New Thread is promoted in place
  // only when that same draft materializes, while external switches push a new entry.
  const emptyDraftSessionIdRef = useRef<string | null>(null);

  // Seed initial history once the first snapshot arrives, promote New Thread in-place
  // when its first message materializes into a persisted session, and record external
  // conversation switches (e.g. split pane focus or session chip links).
  useEffect(() => {
    if (!snapshot) {
      return;
    }
    if (runtimeBusyAction === "session" || runtimeBusyAction === "reset") {
      return;
    }
    if (sessionNavTargetRef.current !== null) {
      return;
    }
    const pendingHistory = pendingHistorySessionRef.current;
    if (pendingHistory !== null) {
      if (
        activeSurface === "conversation" &&
        currentConversationSessionId === pendingHistory.sessionId
      ) {
        pendingHistorySessionRef.current = null;
      }
      return;
    }
    const currentEntry = getCurrentNavigationHistoryEntry(historyStateRef.current);
    if (currentEntry === null) {
      commitHistoryState(
        pushNavigationHistory(historyStateRef.current, buildCurrentSurfaceHistoryEntry()),
      );
      return;
    }
    if (activeSurface !== "conversation" || currentEntry.surface !== "conversation") {
      return;
    }
    if (currentEntry.sessionId === currentConversationSessionId) {
      return;
    }
    if (
      currentEntry.sessionId === null &&
      currentConversationSessionId !== null &&
      emptyDraftSessionIdRef.current !== null &&
      currentConversationSessionId === emptyDraftSessionIdRef.current
    ) {
      commitHistoryState(
        replaceCurrentNavigationHistoryEntry(historyStateRef.current, {
          surface: "conversation",
          sessionId: currentConversationSessionId,
        }),
      );
      return;
    }
    commitHistoryState(
      pushNavigationHistory(historyStateRef.current, {
        surface: "conversation",
        sessionId: currentConversationSessionId,
      }),
    );
  }, [
    activeSurface,
    buildCurrentSurfaceHistoryEntry,
    commitHistoryState,
    currentConversationSessionId,
    runtimeBusyAction,
    snapshot,
  ]);

  useEffect(() => {
    if (
      activeSurface === "conversation" &&
      isEmptySession &&
      !newThreadBusy &&
      runtimeBusyAction !== "session" &&
      runtimeBusyAction !== "reset" &&
      sessionNavTarget === null &&
      effectiveActiveSessionId !== null
    ) {
      emptyDraftSessionIdRef.current = effectiveActiveSessionId;
      return;
    }
    emptyDraftSessionIdRef.current = null;
  }, [
    activeSurface,
    effectiveActiveSessionId,
    isEmptySession,
    newThreadBusy,
    runtimeBusyAction,
    sessionNavTarget,
  ]);

  const handleNewThread = useCallback(() => {
    if (runtimeBusyAction === "reset") {
      return;
    }
    requestComposerFocus();
    updateSessionNavTarget(null);
    const traversalId = ++historyTraversalIdRef.current;
    pendingHistorySessionRef.current = { traversalId, sessionId: null };
    setLastNonSettingsSurface("conversation");
    setActiveSurface("conversation");
    void runtimeResetSession().then((resetOk) => {
      if (pendingHistorySessionRef.current?.traversalId === traversalId) {
        pendingHistorySessionRef.current = null;
      }
      if (historyTraversalIdRef.current !== traversalId) {
        return;
      }
      if (resetOk) {
        recordHistoryEntry({ surface: "conversation", sessionId: null });
        return;
      }
      if (activeSurfaceRef.current === "conversation") {
        recordHistoryEntry({
          surface: "conversation",
          sessionId: currentConversationSessionIdRef.current,
        });
      }
    });
  }, [
    recordHistoryEntry,
    requestComposerFocus,
    runtimeBusyAction,
    runtimeResetSession,
    updateSessionNavTarget,
  ]);

  const handleNewThreadInWorkspace = useCallback(
    async (workspaceRoot: string) => {
      const trimmed = workspaceRoot.trim();
      if (!trimmed) {
        return;
      }

      requestComposerFocus();
      updateSessionNavTarget(null);
      const traversalId = ++historyTraversalIdRef.current;
      pendingHistorySessionRef.current = { traversalId, sessionId: null };
      setLastNonSettingsSurface("conversation");
      setActiveSurface("conversation");

      let resetOk = false;
      try {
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

        resetOk = await runtimeResetSession();
      } finally {
        if (pendingHistorySessionRef.current?.traversalId === traversalId) {
          pendingHistorySessionRef.current = null;
        }
        if (historyTraversalIdRef.current === traversalId) {
          if (resetOk) {
            recordHistoryEntry({ surface: "conversation", sessionId: null });
          } else if (activeSurfaceRef.current === "conversation") {
            recordHistoryEntry({
              surface: "conversation",
              sessionId: currentConversationSessionIdRef.current,
            });
          }
        }
      }
    },
    [
      recordHistoryEntry,
      requestComposerFocus,
      runtimeResetSession,
      runtimeSwitchWorkspaceRoot,
      snapshotWorkspaceBinding,
      snapshotWorkspaceRoot,
      updateSessionNavTarget,
    ],
  );

  const navigateToSession = useCallback(
    (
      sessionId: string,
      options: {
        recordHistory: boolean;
        traversalId?: number;
        direction?: AppNavigationHistoryDirection;
        hadInFlightTransition?: boolean;
      },
    ) => {
      // Re-clicking the foreground session is a plain surface switch: its data
      // is already on screen, so there is nothing to freeze on. Opening it again
      // with sessionNavTarget set would fulfill the intent at birth (navPending
      // is false from the start), which would abort .then before openSession
      // resolved. If another session/reset transition is already in flight, still
      // clear sessionNavTarget and invoke runtimeOpenSession without setting
      // sessionNavTarget so runtime bumps navGeneration and drops stale responses.
      if (snapshotActiveSessionId && snapshotActiveSessionId === sessionId) {
        const hadInFlightSessionNav = sessionNavTargetRef.current !== null;
        const hadOtherPendingHistorySession =
          pendingHistorySessionRef.current !== null &&
          pendingHistorySessionRef.current.traversalId !== options.traversalId;
        const hasInFlightTransition =
          hadInFlightSessionNav ||
          hadOtherPendingHistorySession ||
          options.hadInFlightTransition === true ||
          runtimeBusyAction === "session" ||
          runtimeBusyAction === "reset";
        updateSessionNavTarget(null);
        setLastNonSettingsSurface("conversation");
        setActiveSurface("conversation");
        if (options.recordHistory) {
          recordHistoryEntry({ surface: "conversation", sessionId });
        }
        if (hasInFlightTransition) {
          const traversalId = options.traversalId ?? historyTraversalIdRef.current;
          pendingHistorySessionRef.current = { traversalId, sessionId };
          void runtimeOpenSession(sessionId).finally(() => {
            if (pendingHistorySessionRef.current?.traversalId === traversalId) {
              pendingHistorySessionRef.current = null;
            }
          });
          return;
        }
        if (
          options.traversalId !== undefined &&
          pendingHistorySessionRef.current?.traversalId === options.traversalId
        ) {
          pendingHistorySessionRef.current = null;
        }
        return;
      }
      const intent: PendingSessionNav = {
        sessionId,
        fromSurface: activeSurfaceRef.current,
        recordHistory: options.recordHistory,
        traversalId: options.traversalId,
        direction: options.direction,
      };
      updateSessionNavTarget(intent);
      void runtimeOpenSession(sessionId).then((opened) => {
        if (sessionNavTargetRef.current !== intent) {
          return; // superseded by a newer navigation intent, which owns the outcome
        }
        if (
          intent.traversalId !== undefined &&
          pendingHistorySessionRef.current?.traversalId === intent.traversalId
        ) {
          pendingHistorySessionRef.current = null;
        }
        if (!opened) {
          updateSessionNavTarget(null);
          if (
            intent.traversalId !== undefined &&
            historyTraversalIdRef.current === intent.traversalId
          ) {
            let baseState = historyStateRef.current;
            const currentEntry = getCurrentNavigationHistoryEntry(baseState);
            if (
              intent.direction &&
              currentEntry?.surface === "conversation" &&
              currentEntry.sessionId === sessionId
            ) {
              const restoredIndex =
                intent.direction === "back"
                  ? Math.min(baseState.entries.length - 1, baseState.index + 1)
                  : Math.max(0, baseState.index - 1);
              baseState = { entries: baseState.entries, index: restoredIndex };
            }
            commitPrunedHistory(
              baseState,
              (entry) => entry.surface !== "conversation" || entry.sessionId !== sessionId,
            );
          }
          return;
        }
        if (
          intent.traversalId !== undefined &&
          historyTraversalIdRef.current !== intent.traversalId
        ) {
          updateSessionNavTarget(null);
          return;
        }
        // Freeze navigation: switch only once the target session's snapshot has
        // landed, and only if the user has not headed to another page meanwhile.
        if (activeSurfaceRef.current === intent.fromSurface) {
          setLastNonSettingsSurface("conversation");
          setActiveSurface("conversation");
          if (intent.recordHistory) {
            recordHistoryEntry({ surface: "conversation", sessionId });
          }
          return;
        }
        updateSessionNavTarget(null);
      });
    },
    [
      commitPrunedHistory,
      recordHistoryEntry,
      runtimeBusyAction,
      runtimeOpenSession,
      snapshotActiveSessionId,
      updateSessionNavTarget,
    ],
  );

  const beginSessionNavigation = useCallback(
    (sessionId: string) => {
      navigateToSession(sessionId, { recordHistory: true });
    },
    [navigateToSession],
  );

  const handlePrefillComposerSkillChip = useCallback(
    (skillName: string) => {
      setLastNonSettingsSurface("conversation");
      setActiveSurface("conversation");
      recordHistoryEntry({
        surface: "conversation",
        sessionId: currentConversationSessionIdRef.current,
      });
      queueMicrotask(() => {
        composerAutomationApiRef?.current?.prefillSkillChip(skillName);
      });
    },
    [composerAutomationApiRef, recordHistoryEntry],
  );

  const handleGenerateAutomation = useCallback(async () => {
    updateSessionNavTarget(null);
    const traversalId = ++historyTraversalIdRef.current;
    pendingHistorySessionRef.current = { traversalId, sessionId: null };
    setLastNonSettingsSurface("conversation");
    setActiveSurface("conversation");
    const seed = t("automations.generateComposerSeed");
    let resetOk = false;
    try {
      resetOk = await runtimeResetSession({ composerSeed: seed });
    } finally {
      if (pendingHistorySessionRef.current?.traversalId === traversalId) {
        pendingHistorySessionRef.current = null;
      }
      if (historyTraversalIdRef.current === traversalId) {
        if (resetOk) {
          recordHistoryEntry({ surface: "conversation", sessionId: null });
        } else if (activeSurfaceRef.current === "conversation") {
          recordHistoryEntry({
            surface: "conversation",
            sessionId: currentConversationSessionIdRef.current,
          });
        }
      }
    }
    if (!resetOk) {
      return;
    }
    const composerApi = composerAutomationApiRef?.current;
    composerApi?.setSlashSelectedIndex(-1);
    queueMicrotask(() => {
      composerApi?.focusComposer();
    });
  }, [
    composerAutomationApiRef,
    recordHistoryEntry,
    runtimeResetSession,
    t,
    updateSessionNavTarget,
  ]);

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
    recordHistoryEntry({
      surface: "settings",
      settingsTab: settingsTabRef.current,
      extensionSettingsId: extensionSettingsIdRef.current,
    });
  }, [recordHistoryEntry]);

  const handleCloseSettings = useCallback(() => {
    if (activeSurfaceRef.current !== "settings") {
      return;
    }
    if (lastNonSettingsSurface === "marketplace") {
      setActiveSurface("marketplace");
      recordHistoryEntry({
        surface: "marketplace",
        extensionId: selectedMarketplaceExtensionIdRef.current,
      });
      return;
    }
    if (lastNonSettingsSurface === "automations") {
      setSelectedAutomationId(null);
      setActiveSurface("automations");
      recordHistoryEntry({ surface: "automations" });
      return;
    }
    setActiveSurface("conversation");
    recordHistoryEntry({
      surface: "conversation",
      sessionId: currentConversationSessionIdRef.current,
    });
  }, [lastNonSettingsSurface, recordHistoryEntry]);

  const handleEnsureConversationSurface = useCallback(() => {
    setLastNonSettingsSurface("conversation");
    setActiveSurface("conversation");
    recordHistoryEntry({
      surface: "conversation",
      sessionId: currentConversationSessionIdRef.current,
    });
  }, [recordHistoryEntry]);

  const handleOpenMarketplace = useCallback(() => {
    threadSidebarChromeApiRef.current?.openSidebar();
    setSelectedMarketplaceExtensionId(null);
    setLastNonSettingsSurface("marketplace");
    setActiveSurface("marketplace");
    recordHistoryEntry({ surface: "marketplace", extensionId: null });
  }, [recordHistoryEntry]);

  const handleOpenMarketplaceDetail = useCallback(
    (extensionId: string) => {
      setSelectedMarketplaceExtensionId(extensionId);
      setLastNonSettingsSurface("marketplace");
      setActiveSurface("marketplace");
      recordHistoryEntry({ surface: "marketplace", extensionId });
    },
    [recordHistoryEntry],
  );

  const handleCloseMarketplaceDetail = useCallback(() => {
    setSelectedMarketplaceExtensionId(null);
    setLastNonSettingsSurface("marketplace");
    setActiveSurface("marketplace");
    recordHistoryEntry({ surface: "marketplace", extensionId: null });
  }, [recordHistoryEntry]);

  const handleOpenAutomations = useCallback(() => {
    threadSidebarChromeApiRef.current?.openSidebar();
    setLastNonSettingsSurface("automations");
    setSelectedAutomationId(null);
    setActiveSurface("automations");
    recordHistoryEntry({ surface: "automations" });
  }, [recordHistoryEntry]);

  const handleOpenAutomationDetail = useCallback(
    (automationId: string) => {
      setLastNonSettingsSurface("automations");
      setSelectedAutomationId(automationId);
      setActiveSurface("automation-detail");
      recordHistoryEntry({ surface: "automation-detail", automationId });
    },
    [recordHistoryEntry],
  );

  const handleBackToAutomations = useCallback(() => {
    setLastNonSettingsSurface("automations");
    setSelectedAutomationId(null);
    setActiveSurface("automations");
    recordHistoryEntry({ surface: "automations" });
  }, [recordHistoryEntry]);

  const handleSettingsTabChange = useCallback(
    (tab: SettingsSidebarTab) => {
      setExtensionSettingsId(null);
      setSettingsTab(tab);
      recordHistoryEntry({
        surface: "settings",
        settingsTab: tab,
        extensionSettingsId: null,
      });
    },
    [recordHistoryEntry],
  );

  const handleExtensionSettingsChange = useCallback(
    (id: string | null) => {
      setExtensionSettingsId(id);
      recordHistoryEntry({
        surface: "settings",
        settingsTab: settingsTabRef.current,
        extensionSettingsId: id,
      });
    },
    [recordHistoryEntry],
  );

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
  const extensionSettingsItemsRef = useRef(extensionSettingsItems);
  useLayoutEffect(() => {
    extensionSettingsItemsRef.current = extensionSettingsItems;
  }, [extensionSettingsItems]);

  const applyHistoryEntry = useCallback(
    (target: AppNavigationHistoryEntry, direction: AppNavigationHistoryDirection) => {
      const traversalId = ++historyTraversalIdRef.current;
      switch (target.surface) {
        case "conversation": {
          const hadInFlightSessionNav = sessionNavTargetRef.current !== null;
          const hadPendingHistorySession = pendingHistorySessionRef.current !== null;
          if (target.sessionId === null) {
            requestComposerFocus();
            updateSessionNavTarget(null);
            pendingHistorySessionRef.current = { traversalId, sessionId: null };
            onBeforeNewThreadNavigation?.();
            setLastNonSettingsSurface("conversation");
            setActiveSurface("conversation");
            if (
              currentConversationSessionIdRef.current !== null ||
              hadInFlightSessionNav ||
              hadPendingHistorySession ||
              runtimeBusyAction === "session"
            ) {
              void runtimeResetSession().finally(() => {
                if (pendingHistorySessionRef.current?.traversalId === traversalId) {
                  pendingHistorySessionRef.current = null;
                }
              });
            } else {
              pendingHistorySessionRef.current = null;
            }
            return;
          }
          pendingHistorySessionRef.current = { traversalId, sessionId: target.sessionId };
          navigateToSession(target.sessionId, {
            recordHistory: false,
            traversalId,
            direction,
            hadInFlightTransition: hadInFlightSessionNav || hadPendingHistorySession,
          });
          return;
        }
        case "automations":
          updateSessionNavTarget(null);
          pendingHistorySessionRef.current = null;
          setSelectedAutomationId(null);
          setLastNonSettingsSurface("automations");
          setActiveSurface("automations");
          return;
        case "automation-detail":
          updateSessionNavTarget(null);
          pendingHistorySessionRef.current = null;
          setSelectedAutomationId(target.automationId);
          setLastNonSettingsSurface("automations");
          setActiveSurface("automation-detail");
          return;
        case "marketplace":
          updateSessionNavTarget(null);
          pendingHistorySessionRef.current = null;
          setSelectedMarketplaceExtensionId(target.extensionId);
          setLastNonSettingsSurface("marketplace");
          setActiveSurface("marketplace");
          return;
        case "settings": {
          updateSessionNavTarget(null);
          pendingHistorySessionRef.current = null;
          const validExtensionId =
            target.extensionSettingsId !== null &&
            extensionSettingsItemsRef.current.some((item) => item.id === target.extensionSettingsId)
              ? target.extensionSettingsId
              : null;
          setSettingsTab(target.settingsTab);
          setExtensionSettingsId(validExtensionId);
          setActiveSurface("settings");
          return;
        }
      }
    },
    [
      navigateToSession,
      onBeforeNewThreadNavigation,
      requestComposerFocus,
      runtimeBusyAction,
      runtimeResetSession,
      updateSessionNavTarget,
    ],
  );

  const goBack = useCallback((): boolean => {
    const stepped = stepNavigationHistory(historyStateRef.current, "back");
    if (!stepped) {
      return false;
    }
    commitHistoryState(stepped.state);
    applyHistoryEntry(stepped.target, "back");
    return true;
  }, [applyHistoryEntry, commitHistoryState]);

  const goForward = useCallback((): boolean => {
    const stepped = stepNavigationHistory(historyStateRef.current, "forward");
    if (!stepped) {
      return false;
    }
    commitHistoryState(stepped.state);
    applyHistoryEntry(stepped.target, "forward");
    return true;
  }, [applyHistoryEntry, commitHistoryState]);

  const canGoBack = canGoBackHistory(historyState);
  const canGoForward = canGoForwardHistory(historyState);

  return {
    selectedMarketplaceExtensionId,
    activeSurface,
    activeSurfaceRef,
    beginSessionNavigation,
    lastNonSettingsSurface,
    selectedAutomationId,
    createAutomationDialogOpen,
    setCreateAutomationDialogOpen,
    settingsTab,
    extensionSettingsId,
    threadSidebarChromeApiRef,
    settingsMode,
    marketplaceMode,
    automationsMode,
    automationDetailMode,
    preserveConversationSurface,
    isEmptySession,
    composerFocusRequestId,
    handleNewThread,
    handleNewThreadInWorkspace,
    handleGenerateAutomation,
    handlePrefillComposerSkillChip,
    handleOpenSettings,
    handleCloseSettings,
    handleEnsureConversationSurface,
    handleOpenMarketplace,
    handleOpenMarketplaceDetail,
    handleCloseMarketplaceDetail,
    handleOpenAutomations,
    handleOpenAutomationDetail,
    handleBackToAutomations,
    handleSettingsTabChange,
    handleExtensionSettingsChange,
    extensionSettingsItems,
    canGoBack,
    canGoForward,
    goBack,
    goForward,
  };
}
