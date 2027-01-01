import {
  OPEN_EXTENSION_DETAILS_EVENT,
  extensionPageKey,
  listExtensionPages,
  type ExtensionPageLocation,
  type ExtensionPageTarget,
} from "@/lib/extension-navigation";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { flushSync } from "react-dom";

import { getElectronShellBridge } from "@/adapters/electron";
import type { ThreadSidebarChromeApi } from "@/contexts/thread-sidebar-chrome-context";
import type { SettingsRevealRequest } from "@/components/settings/settings-anchor";
import { listExtensionSettingsPages } from "@/components/settings/settings-items";
import type { SettingsSearchTarget } from "@/components/settings/settings-search";
import type { SettingsSidebarTab } from "@/components/thread-sidebar";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import {
  areNavigationHistoryEntriesEqual,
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
import type { DesktopNotificationTarget } from "@spiritagent/api/desktop-bridge";
import type { DesktopSnapshot } from "@spiritagent/api/types";

export type AppSurface = AppNavigationHistoryEntry["surface"];

export type NonSettingsSurface = Exclude<AppSurface, "settings">;

type PendingSessionNav = SessionNavTarget & {
  fromSurface: AppSurface;
  recordHistory: boolean;
  traversalId?: number;
  direction?: AppNavigationHistoryDirection;
};

type PendingHistorySession = {
  traversalId: number;
  sessionId: string | null;
  direction?: AppNavigationHistoryDirection;
};

type ConversationSyncSignature = {
  hasSnapshot: boolean;
  activeSurface: AppSurface;
  currentConversationSessionId: string | null;
  runtimeBusyAction: DesktopRuntime["busyAction"];
  hasSessionNavTarget: boolean;
};

type NavHistorySyncState = {
  history: AppNavigationHistoryState;
  /**
   * Active empty draft's session ID on the last settled conversation frame.
   * Stored alongside `history` so New Thread promotion checks the previous frame's
   * draft ID in a single pure transition without cross-effect ordering coupling.
   */
  emptyDraftSessionId: string | null;
  seenSessionIds: ReadonlySet<string>;
  availablePageKeys: ReadonlySet<string> | null;
  pendingHistorySession: PendingHistorySession | null;
  lastSyncSignature: ConversationSyncSignature;
};

type ReconcileNavSyncInputs = {
  hasSnapshot: boolean;
  sessions: DesktopRuntime["sessions"];
  sessionsLoadError: boolean;
  availablePageKeys: ReadonlySet<string> | null;
  activeSurface: AppSurface;
  settingsTab: SettingsSidebarTab;
  extensionSettingsId: string | null;
  selectedMarketplaceExtensionId: string | null;
  selectedPage: ExtensionPageLocation | null;
  currentConversationSessionId: string | null;
  effectiveActiveSessionId: string | null;
  isEmptySession: boolean;
  runtimeBusyAction: DesktopRuntime["busyAction"];
  hasSessionNavTarget: boolean;
};

const EMPTY_ID_SET: ReadonlySet<string> = new Set();

const INITIAL_SYNC_SIGNATURE: ConversationSyncSignature = {
  hasSnapshot: false,
  activeSurface: "conversation",
  currentConversationSessionId: null,
  runtimeBusyAction: "",
  hasSessionNavTarget: false,
};

function createInitialNavHistorySyncState(): NavHistorySyncState {
  return {
    history: createEmptyNavigationHistory(),
    emptyDraftSessionId: null,
    seenSessionIds: EMPTY_ID_SET,
    availablePageKeys: null,
    pendingHistorySession: null,
    lastSyncSignature: INITIAL_SYNC_SIGNATURE,
  };
}

function normalizeSettingsTab(tab: SettingsSidebarTab): SettingsSidebarTab {
  if (tab === "developer" && !import.meta.env.DEV) {
    return "models";
  }
  return tab;
}

function areSyncSignaturesEqual(
  a: ConversationSyncSignature,
  b: ConversationSyncSignature,
): boolean {
  return (
    a.hasSnapshot === b.hasSnapshot &&
    a.activeSurface === b.activeSurface &&
    a.currentConversationSessionId === b.currentConversationSessionId &&
    a.runtimeBusyAction === b.runtimeBusyAction &&
    a.hasSessionNavTarget === b.hasSessionNavTarget
  );
}

function diffSeenIds<T>(
  prevSeen: ReadonlySet<string>,
  items: readonly T[],
  getId: (item: T) => string,
): { changed: boolean; nextSeen: ReadonlySet<string>; deletedIds: ReadonlySet<string> | null } {
  if (prevSeen.size === 0 && items.length === 0) {
    return { changed: false, nextSeen: prevSeen, deletedIds: null };
  }
  const nextSeen = new Set<string>();
  for (const item of items) {
    nextSeen.add(getId(item));
  }
  let deletedIds: Set<string> | null = null;
  for (const previousId of prevSeen) {
    if (!nextSeen.has(previousId)) {
      deletedIds ??= new Set();
      deletedIds.add(previousId);
    }
  }
  if (deletedIds !== null) {
    return { changed: true, nextSeen, deletedIds };
  }
  if (nextSeen.size === prevSeen.size) {
    return { changed: false, nextSeen: prevSeen, deletedIds: null };
  }
  return { changed: true, nextSeen, deletedIds: null };
}

function samePageKeys(previous: ReadonlySet<string> | null, current: ReadonlySet<string> | null) {
  if (previous === current) return true;
  if (!previous || !current || previous.size !== current.size) return false;
  for (const key of current) {
    if (!previous.has(key)) return false;
  }
  return true;
}

function buildSurfaceHistoryEntry(inputs: ReconcileNavSyncInputs): AppNavigationHistoryEntry {
  if (inputs.activeSurface === "settings") {
    return {
      surface: "settings",
      settingsTab: inputs.settingsTab,
      extensionSettingsId: inputs.extensionSettingsId,
    };
  }
  if (inputs.activeSurface === "marketplace") {
    return {
      surface: "marketplace",
      extensionId: inputs.selectedMarketplaceExtensionId,
    };
  }
  if (inputs.activeSurface === "extension-page" && inputs.selectedPage) {
    return { surface: "extension-page", ...inputs.selectedPage };
  }
  return {
    surface: "conversation",
    sessionId: inputs.currentConversationSessionId,
  };
}

function pruneAndReseedHistory(
  baseState: AppNavigationHistoryState,
  hasSnapshot: boolean,
  inputs: ReconcileNavSyncInputs,
  shouldKeep: (entry: AppNavigationHistoryEntry) => boolean,
): AppNavigationHistoryState {
  const pruned = pruneNavigationHistory(baseState, shouldKeep);
  if (pruned.entries.length === 0 && hasSnapshot) {
    return pushNavigationHistory(pruned, buildSurfaceHistoryEntry(inputs));
  }
  return pruned;
}

function reconcileNavHistorySyncState(
  prev: NavHistorySyncState,
  inputs: ReconcileNavSyncInputs,
): NavHistorySyncState {
  let nextHistory = prev.history;
  let nextSeenSessionIds = prev.seenSessionIds;
  let nextPendingHistorySession = prev.pendingHistorySession;

  if (!inputs.sessionsLoadError) {
    const sessionDiff = diffSeenIds(
      prev.seenSessionIds,
      inputs.sessions,
      (session) => session.sessionId,
    );
    if (sessionDiff.changed) {
      nextSeenSessionIds = sessionDiff.nextSeen;
      if (sessionDiff.deletedIds !== null) {
        const deletedIds = sessionDiff.deletedIds;
        nextHistory = pruneAndReseedHistory(
          nextHistory,
          inputs.hasSnapshot,
          inputs,
          (entry) =>
            entry.surface !== "conversation" ||
            entry.sessionId === null ||
            !deletedIds.has(entry.sessionId),
        );
      }
    }
  }

  const pageKeys = inputs.availablePageKeys;
  const pagesChanged = !samePageKeys(prev.availablePageKeys, pageKeys);
  if (pageKeys && pagesChanged) {
    const isAvailable = (entry: AppNavigationHistoryEntry) =>
      entry.surface !== "extension-page" || pageKeys.has(extensionPageKey(entry));
    const currentEntry = getCurrentNavigationHistoryEntry(nextHistory);
    if (currentEntry && !isAvailable(currentEntry)) {
      nextHistory = replaceCurrentNavigationHistoryEntry(nextHistory, {
        surface: "conversation",
        sessionId: inputs.currentConversationSessionId,
      });
    }
    nextHistory = pruneAndReseedHistory(nextHistory, inputs.hasSnapshot, inputs, isAvailable);
  }

  const currentSignature: ConversationSyncSignature = {
    hasSnapshot: inputs.hasSnapshot,
    activeSurface: inputs.activeSurface,
    currentConversationSessionId: inputs.currentConversationSessionId,
    runtimeBusyAction: inputs.runtimeBusyAction,
    hasSessionNavTarget: inputs.hasSessionNavTarget,
  };
  const syncSignatureChanged = !areSyncSignaturesEqual(prev.lastSyncSignature, currentSignature);

  // Seed initial history once the first snapshot arrives, promote New Thread in-place
  // when its first message materializes into a persisted session, and record external
  // conversation switches (e.g. split pane focus or session chip links).
  if (
    syncSignatureChanged &&
    inputs.hasSnapshot &&
    inputs.runtimeBusyAction !== "session" &&
    inputs.runtimeBusyAction !== "reset" &&
    !inputs.hasSessionNavTarget
  ) {
    if (nextPendingHistorySession !== null) {
      if (
        inputs.activeSurface === "conversation" &&
        inputs.currentConversationSessionId === nextPendingHistorySession.sessionId
      ) {
        nextPendingHistorySession = null;
      }
    } else {
      const currentEntry = getCurrentNavigationHistoryEntry(nextHistory);
      if (currentEntry === null) {
        nextHistory = pushNavigationHistory(nextHistory, buildSurfaceHistoryEntry(inputs));
      } else if (
        inputs.activeSurface === "conversation" &&
        currentEntry.surface === "conversation" &&
        currentEntry.sessionId !== inputs.currentConversationSessionId
      ) {
        if (
          currentEntry.sessionId === null &&
          inputs.currentConversationSessionId !== null &&
          prev.emptyDraftSessionId !== null &&
          inputs.currentConversationSessionId === prev.emptyDraftSessionId
        ) {
          nextHistory = replaceCurrentNavigationHistoryEntry(nextHistory, {
            surface: "conversation",
            sessionId: inputs.currentConversationSessionId,
          });
        } else {
          nextHistory = pushNavigationHistory(nextHistory, {
            surface: "conversation",
            sessionId: inputs.currentConversationSessionId,
          });
        }
      }
    }
  }

  const nextEmptyDraftSessionId =
    inputs.activeSurface === "conversation" &&
    inputs.isEmptySession &&
    inputs.runtimeBusyAction !== "session" &&
    inputs.runtimeBusyAction !== "reset" &&
    !inputs.hasSessionNavTarget &&
    inputs.effectiveActiveSessionId !== null
      ? inputs.effectiveActiveSessionId
      : null;

  if (
    nextHistory === prev.history &&
    nextEmptyDraftSessionId === prev.emptyDraftSessionId &&
    nextSeenSessionIds === prev.seenSessionIds &&
    !pagesChanged &&
    nextPendingHistorySession === prev.pendingHistorySession &&
    !syncSignatureChanged
  ) {
    return prev;
  }

  return {
    history: nextHistory,
    emptyDraftSessionId: nextEmptyDraftSessionId,
    seenSessionIds: nextSeenSessionIds,
    availablePageKeys: inputs.availablePageKeys,
    pendingHistorySession: nextPendingHistorySession,
    lastSyncSignature: syncSignatureChanged ? currentSignature : prev.lastSyncSignature,
  };
}

/** Back/Forward moves the cursor before the session opens; a failed open puts it back. */
function undoConversationTraversal(
  state: AppNavigationHistoryState,
  sessionId: string | null,
  direction: AppNavigationHistoryDirection | undefined,
): AppNavigationHistoryState {
  const currentEntry = getCurrentNavigationHistoryEntry(state);
  if (
    !direction ||
    currentEntry?.surface !== "conversation" ||
    currentEntry.sessionId !== sessionId
  ) {
    return state;
  }
  const index =
    direction === "back"
      ? Math.min(state.entries.length - 1, state.index + 1)
      : Math.max(0, state.index - 1);
  return { entries: state.entries, index };
}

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
  composerControlsRef?: MutableRefObject<FocusedPaneComposerControls | null>;
  /** Called in the update that brings a new thread on screen. */
  onEnterNewThread?: () => void;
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
  composerControlsRef,
  onEnterNewThread,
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
  const [navSync, setNavSync] = useState<NavHistorySyncState>(createInitialNavHistorySyncState);
  const extensionPages = useMemo(
    () => listExtensionPages(snapshot?.extensionsList ?? []),
    [snapshot?.extensionsList],
  );
  // Later warmups also set extensionsLoading. Only the initial empty discovery
  // snapshot can leave a notification target unconfirmed.
  const pagesReady =
    snapshot !== null &&
    (!snapshot.extensionsLoading ||
      snapshot.extensionsList.length > 0 ||
      navSync.availablePageKeys !== null);
  const availablePageKeys = useMemo(
    () => (pagesReady ? new Set(extensionPages.map(extensionPageKey)) : null),
    [extensionPages, pagesReady],
  );
  const [selectedPage, setSelectedPage] = useState<ExtensionPageLocation | null>(null);
  const selectedPageRef = useRef(selectedPage);
  const availablePageKeysRef = useRef(availablePageKeys);
  useLayoutEffect(() => {
    selectedPageRef.current = selectedPage;
    availablePageKeysRef.current = availablePageKeys;
  }, [selectedPage, availablePageKeys]);
  const activePage =
    activeSurface === "extension-page" && selectedPage
      ? extensionPages.find((page) => extensionPageKey(page) === extensionPageKey(selectedPage))
      : undefined;

  // Disabling a page owner must also retire its settings return target.
  if (selectedPage && availablePageKeys && !availablePageKeys.has(extensionPageKey(selectedPage))) {
    setSelectedPage(null);
    if (activeSurface === "extension-page") setActiveSurface("conversation");
    if (lastNonSettingsSurface === "extension-page") setLastNonSettingsSurface("conversation");
  }
  const [selectedMarketplaceExtensionId, setSelectedMarketplaceExtensionId] = useState<
    string | null
  >(null);
  const selectedMarketplaceExtensionIdRef = useRef(selectedMarketplaceExtensionId);
  useLayoutEffect(() => {
    selectedMarketplaceExtensionIdRef.current = selectedMarketplaceExtensionId;
  }, [selectedMarketplaceExtensionId]);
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
  const [settingsRevealRequest, setSettingsRevealRequest] = useState<SettingsRevealRequest | null>(
    null,
  );
  // A handled request must not run again when settings are reopened.
  if (activeSurface !== "settings" && settingsRevealRequest) {
    setSettingsRevealRequest(null);
  }
  const threadSidebarChromeApiRef = useRef<ThreadSidebarChromeApi | null>(null);

  const historyState = navSync.history;
  const historyStateRef = useRef(historyState);
  const historyTraversalIdRef = useRef(0);
  const pendingHistorySessionRef = useRef<PendingHistorySession | null>(
    navSync.pendingHistorySession,
  );

  const commitHistoryState = useCallback((next: AppNavigationHistoryState) => {
    if (next === historyStateRef.current) {
      return;
    }
    historyStateRef.current = next;
    setNavSync((prev) => (prev.history === next ? prev : { ...prev, history: next }));
  }, []);

  const setPendingHistorySession = useCallback((next: PendingHistorySession | null) => {
    pendingHistorySessionRef.current = next;
    setNavSync((prev) =>
      prev.pendingHistorySession === next ? prev : { ...prev, pendingHistorySession: next },
    );
  }, []);

  const recordHistoryEntry = useCallback(
    (entry: AppNavigationHistoryEntry, replace = false) => {
      historyTraversalIdRef.current += 1;
      setPendingHistorySession(null);
      const record = replace ? replaceCurrentNavigationHistoryEntry : pushNavigationHistory;
      commitHistoryState(record(historyStateRef.current, entry));
    },
    [commitHistoryState, setPendingHistorySession],
  );

  const sessionNavPending = resolveSessionNavPending({ navTarget: sessionNavTarget, snapshot });
  const effectiveSessionNavTarget = sessionNavPending ? sessionNavTarget : null;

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
  // Settings hides the conversation tree instead of unmounting it. Remounting
  // ConversationView reloads the PR tools panel into its skeleton. Returning
  // still focuses the composer; that path keys off surface re-entry, not a remount.
  const preserveConversationSurface =
    activeSurface === "conversation" || (settingsMode && lastNonSettingsSurface === "conversation");

  const snapshotActiveSessionId = snapshot?.activeSession?.sessionId;
  const effectiveActiveSessionId = activeSessionId ?? snapshotActiveSessionId ?? null;
  const initialSendPending =
    runtime.isInitialSendPending?.(effectiveActiveSessionId ?? undefined) === true;

  const isEmptySession = resolveEffectiveEmptySession({
    sessionMessageCount: initialSendPending ? 0 : sessionMessages.length,
    subagentViewActive,
    compactionDemoActive,
    longConversationListDemoActive,
    approvalPreviewDemoActive,
    toolCardPreviewDemoActive,
  });

  const runtimeBusyAction = runtime.busyAction;
  const runtimeResetSession = runtime.resetSession;
  const runtimeSwitchWorkspaceRoot = runtime.switchWorkspaceRoot;
  const runtimeOpenSession = runtime.openSession;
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
    if (surface === "extension-page" && selectedPageRef.current) {
      return { surface: "extension-page", ...selectedPageRef.current };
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

  const reconciledNavSync = reconcileNavHistorySyncState(navSync, {
    hasSnapshot: snapshot !== null,
    sessions: runtime.sessions,
    sessionsLoadError: runtime.sessionsLoadError,
    availablePageKeys,
    activeSurface,
    settingsTab,
    extensionSettingsId,
    selectedMarketplaceExtensionId,
    selectedPage,
    currentConversationSessionId,
    effectiveActiveSessionId,
    isEmptySession,
    runtimeBusyAction,
    hasSessionNavTarget: effectiveSessionNavTarget !== null,
  });
  if (reconciledNavSync !== navSync) {
    setNavSync(reconciledNavSync);
  }

  useLayoutEffect(() => {
    historyStateRef.current = navSync.history;
    pendingHistorySessionRef.current = navSync.pendingHistorySession;
  }, [navSync.history, navSync.pendingHistorySession]);

  /**
   * A new thread freezes the current page, like opening a session does, because only the host
   * knows its approval level, model and draft. Call this once the new session's snapshot has
   * been applied: flushing here keeps the page switch in the same frame as that snapshot.
   */
  const enterNewThread = useCallback(() => {
    flushSync(() => {
      onEnterNewThread?.();
      setLastNonSettingsSurface("conversation");
      setActiveSurface("conversation");
      requestComposerFocus();
    });
  }, [onEnterNewThread, requestComposerFocus]);

  const startNewThread = useCallback(
    async (composerSeed?: string) => {
      if (runtimeBusyAction === "reset") return;
      updateSessionNavTarget(null);
      const traversalId = ++historyTraversalIdRef.current;
      setPendingHistorySession({ traversalId, sessionId: null });
      let resetOk = false;
      try {
        resetOk = await (composerSeed === undefined
          ? runtimeResetSession()
          : runtimeResetSession({ composerSeed }));
      } finally {
        if (pendingHistorySessionRef.current?.traversalId === traversalId) {
          setPendingHistorySession(null);
        }
        if (historyTraversalIdRef.current === traversalId) {
          if (resetOk) {
            recordHistoryEntry({ surface: "conversation", sessionId: null });
            enterNewThread();
            if (composerSeed !== undefined) {
              composerControlsRef?.current?.setSlashSelectedIndex(-1);
              queueMicrotask(() => {
                if (activeSurfaceRef.current === "conversation") {
                  composerControlsRef?.current?.focusComposer();
                }
              });
            }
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
      composerControlsRef,
      enterNewThread,
      recordHistoryEntry,
      runtimeBusyAction,
      runtimeResetSession,
      setPendingHistorySession,
      updateSessionNavTarget,
    ],
  );
  const handleNewThread = useCallback(() => {
    void startNewThread();
  }, [startNewThread]);

  const handleNewThreadInWorkspace = useCallback(
    async (workspaceRoot: string) => {
      const trimmed = workspaceRoot.trim();
      if (!trimmed || runtimeBusyAction === "reset") {
        return;
      }

      updateSessionNavTarget(null);
      const traversalId = ++historyTraversalIdRef.current;
      setPendingHistorySession({ traversalId, sessionId: null });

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
          setPendingHistorySession(null);
        }
        if (historyTraversalIdRef.current === traversalId) {
          if (resetOk) {
            recordHistoryEntry({ surface: "conversation", sessionId: null });
            enterNewThread();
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
      enterNewThread,
      recordHistoryEntry,
      runtimeBusyAction,
      runtimeResetSession,
      runtimeSwitchWorkspaceRoot,
      setPendingHistorySession,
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
          setPendingHistorySession({ traversalId, sessionId });
          void runtimeOpenSession(sessionId).finally(() => {
            if (pendingHistorySessionRef.current?.traversalId === traversalId) {
              setPendingHistorySession(null);
            }
          });
          return;
        }
        if (
          options.traversalId !== undefined &&
          pendingHistorySessionRef.current?.traversalId === options.traversalId
        ) {
          setPendingHistorySession(null);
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
          setPendingHistorySession(null);
        }
        if (!opened) {
          updateSessionNavTarget(null);
          if (
            intent.traversalId !== undefined &&
            historyTraversalIdRef.current === intent.traversalId
          ) {
            commitPrunedHistory(
              undoConversationTraversal(historyStateRef.current, sessionId, intent.direction),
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
      setPendingHistorySession,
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
        composerControlsRef?.current?.prefillSkillChip(skillName);
      });
    },
    [composerControlsRef, recordHistoryEntry],
  );

  const enterSettings = useCallback(() => {
    const current = activeSurfaceRef.current;
    if (current !== "settings") {
      setLastNonSettingsSurface(current);
    }
    setActiveSurface("settings");
  }, []);

  const handleOpenSettings = useCallback(() => {
    threadSidebarChromeApiRef.current?.openSidebar();
    enterSettings();
    recordHistoryEntry({
      surface: "settings",
      settingsTab: settingsTabRef.current,
      extensionSettingsId: extensionSettingsIdRef.current,
    });
  }, [enterSettings, recordHistoryEntry]);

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
    if (lastNonSettingsSurface === "extension-page" && selectedPageRef.current) {
      const page = { ...selectedPageRef.current, route: "" };
      setSelectedPage(page);
      setActiveSurface("extension-page");
      recordHistoryEntry({ surface: "extension-page", ...page });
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

  const cancelSessionNavigationForPage = useCallback(() => {
    const direction =
      sessionNavTargetRef.current?.direction ?? pendingHistorySessionRef.current?.direction;
    if (direction && activeSurfaceRef.current === "extension-page") {
      // Back/Forward moves the history cursor before the session opens. A page
      // action should push or replace relative to the route still on screen.
      const visible = buildCurrentSurfaceHistoryEntry();
      const reverse = direction === "back" ? "forward" : "back";
      let step = stepNavigationHistory(historyStateRef.current, reverse);
      while (step && !areNavigationHistoryEntriesEqual(step.target, visible)) {
        step = stepNavigationHistory(step.state, reverse);
      }
      if (step) commitHistoryState(step.state);
    }
    updateSessionNavTarget(null);
  }, [buildCurrentSurfaceHistoryEntry, commitHistoryState, updateSessionNavTarget]);

  const handleOpenExtensionPage = useCallback(
    ({ extensionId, contributionId, route = "" }: ExtensionPageTarget) => {
      const page = { extensionId, contributionId, route };
      const keys = availablePageKeysRef.current;
      if (keys && !keys.has(extensionPageKey(page))) return;
      cancelSessionNavigationForPage();
      setLastNonSettingsSurface("extension-page");
      setSelectedPage(page);
      setActiveSurface("extension-page");
      recordHistoryEntry({ surface: "extension-page", ...page });
    },
    [cancelSessionNavigationForPage, recordHistoryEntry],
  );

  const openNotification = useEffectEvent((target: DesktopNotificationTarget) => {
    if (target.kind === "session") beginSessionNavigation(target.sessionId);
    else handleOpenExtensionPage(target);
  });
  const hasSnapshot = snapshot !== null;
  useEffect(() => {
    // Leave cold-start clicks buffered in preload until openSession is usable.
    if (hasSnapshot) return getElectronShellBridge()?.subscribeNotificationOpen(openNotification);
  }, [hasSnapshot]);

  const handleNavigateExtensionPage = useCallback(
    (route: string, replace = false) => {
      const selected = selectedPageRef.current;
      if (activeSurfaceRef.current !== "extension-page" || !selected) return;
      cancelSessionNavigationForPage();
      const page = { ...selected, route };
      setSelectedPage(page);
      recordHistoryEntry({ surface: "extension-page", ...page }, replace);
    },
    [cancelSessionNavigationForPage, recordHistoryEntry],
  );

  const handleForgetExtensionPageRoute = useCallback(
    (route: string) => {
      const selected = selectedPageRef.current;
      if (activeSurfaceRef.current !== "extension-page" || !selected || !route) return;
      if (selected.route === route) handleNavigateExtensionPage("", true);
      const key = extensionPageKey(selected);
      commitPrunedHistory(
        historyStateRef.current,
        (entry) =>
          entry.surface !== "extension-page" ||
          entry.route !== route ||
          extensionPageKey(entry) !== key,
      );
    },
    [commitPrunedHistory, handleNavigateExtensionPage],
  );

  const handleSettingsTabChange = useCallback(
    (tab: SettingsSidebarTab) => {
      const normalizedTab = normalizeSettingsTab(tab);
      setExtensionSettingsId(null);
      setSettingsTab(normalizedTab);
      recordHistoryEntry({
        surface: "settings",
        settingsTab: normalizedTab,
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

  /** Opens a settings page, or one setting on it, from any surface. */
  const handleOpenSettingsTarget = useCallback(
    ({ page, anchor }: SettingsSearchTarget) => {
      threadSidebarChromeApiRef.current?.revealPage();
      enterSettings();
      if (page.kind === "extension") {
        handleExtensionSettingsChange(page.id);
      } else {
        handleSettingsTabChange(page.id);
      }
      setSettingsRevealRequest({ anchor });
    },
    [enterSettings, handleExtensionSettingsChange, handleSettingsTabChange],
  );

  const extensionSettingsItems = useMemo(
    () => listExtensionSettingsPages(snapshot?.extensionsList),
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
            updateSessionNavTarget(null);
            if (
              currentConversationSessionIdRef.current !== null ||
              hadInFlightSessionNav ||
              hadPendingHistorySession ||
              runtimeBusyAction === "session"
            ) {
              setPendingHistorySession({ traversalId, sessionId: null, direction });
              void runtimeResetSession().then((resetOk) => {
                if (pendingHistorySessionRef.current?.traversalId === traversalId) {
                  setPendingHistorySession(null);
                }
                if (historyTraversalIdRef.current !== traversalId) {
                  return;
                }
                if (resetOk) {
                  enterNewThread();
                } else {
                  commitHistoryState(
                    undoConversationTraversal(historyStateRef.current, null, direction),
                  );
                }
              });
            } else {
              setPendingHistorySession(null);
              enterNewThread();
            }
            return;
          }
          setPendingHistorySession({ traversalId, sessionId: target.sessionId });
          navigateToSession(target.sessionId, {
            recordHistory: false,
            traversalId,
            direction,
            hadInFlightTransition: hadInFlightSessionNav || hadPendingHistorySession,
          });
          return;
        }
        case "extension-page":
          updateSessionNavTarget(null);
          setPendingHistorySession(null);
          setSelectedPage({
            extensionId: target.extensionId,
            contributionId: target.contributionId,
            route: target.route,
          });
          setLastNonSettingsSurface("extension-page");
          setActiveSurface("extension-page");
          return;
        case "marketplace":
          updateSessionNavTarget(null);
          setPendingHistorySession(null);
          setSelectedMarketplaceExtensionId(target.extensionId);
          setLastNonSettingsSurface("marketplace");
          setActiveSurface("marketplace");
          return;
        case "settings": {
          updateSessionNavTarget(null);
          setPendingHistorySession(null);
          const validExtensionId =
            target.extensionSettingsId !== null &&
            extensionSettingsItemsRef.current.some((item) => item.id === target.extensionSettingsId)
              ? target.extensionSettingsId
              : null;
          setSettingsTab(normalizeSettingsTab(target.settingsTab));
          setExtensionSettingsId(validExtensionId);
          setActiveSurface("settings");
          return;
        }
      }
    },
    [
      commitHistoryState,
      enterNewThread,
      navigateToSession,
      runtimeBusyAction,
      runtimeResetSession,
      setPendingHistorySession,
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
    extensionPages,
    activePage,
    pageRoute: selectedPage?.route ?? "",
    settingsTab,
    extensionSettingsId,
    threadSidebarChromeApiRef,
    settingsMode,
    marketplaceMode,
    preserveConversationSurface,
    isEmptySession,
    composerFocusRequestId,
    handleNewThread,
    handleNewThreadInWorkspace,
    handleNewThreadWithDraft: startNewThread,
    handlePrefillComposerSkillChip,
    settingsRevealRequest,
    handleOpenSettings,
    handleOpenSettingsTarget,
    handleCloseSettings,
    handleEnsureConversationSurface,
    handleOpenMarketplace,
    handleOpenMarketplaceDetail,
    handleCloseMarketplaceDetail,
    handleOpenExtensionPage,
    handleNavigateExtensionPage,
    handleForgetExtensionPageRoute,
    handleSettingsTabChange,
    handleExtensionSettingsChange,
    extensionSettingsItems,
    canGoBack,
    canGoForward,
    goBack,
    goForward,
  };
}
