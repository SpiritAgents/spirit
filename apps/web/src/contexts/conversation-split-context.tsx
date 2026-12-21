import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { useDarwinConversationSplitChrome } from "@/hooks/useDarwinConversationSplitChrome";
import { sessionCandidateFromListItem } from "@/lib/composer-session-candidates";
import {
  collectPaneSessionIds,
  collectSplitLayoutLeaves,
  countPanes,
  createPaneId,
  findLeafByPaneId,
  findThreadSidebarAnchorPaneId,
  findWorkspaceToolsAnchorPaneId,
  type SplitLayoutNode,
} from "@/lib/conversation-split-layout";
import {
  firstMoveableBackgroundToolCallId,
  type MoveBackgroundShortcutTarget,
} from "@/lib/move-background-shortcut";
import { isForegroundDraftSession, resolvePaneDesktopSnapshot } from "@/lib/pane-desktop-snapshot";

import {
  computeLayoutDecision,
  resolveLayoutForActiveSession,
} from "./conversation-split/layout-helpers";
import type {
  ConversationSplitContextValue,
  ConversationSplitProviderProps,
  SidebarSessionDragPayload,
} from "./conversation-split/types";
import { useSplitPaneActions } from "./conversation-split/use-split-pane-actions";
import { useSplitPaneDrag } from "./conversation-split/use-split-pane-drag";
import { useSplitPaneRegistries } from "./conversation-split/use-split-pane-registries";

export type {
  BeginSideChatOptions,
  ConversationQuoteScrollHandler,
  SidebarSessionDragPayload,
} from "./conversation-split/types";

const EMPTY_MOVE_BACKGROUND_SHORTCUT_TARGET: MoveBackgroundShortcutTarget = {
  eligible: false,
};

export type ConversationSplitSidebarDragActions = {
  startSidebarSessionDrag: ConversationSplitContextValue["startSidebarSessionDrag"];
  clearSidebarSessionDrag: (expectedPayload?: SidebarSessionDragPayload) => void;
};

const ConversationSplitContext = createContext<ConversationSplitContextValue | null>(null);
const ConversationSplitSidebarDragContext =
  createContext<ConversationSplitSidebarDragActions | null>(null);

export function ConversationSplitProvider({
  runtime,
  snapshot,
  conversationAbortShortcutTargetRef = null,
  onMoveBackgroundShortcutTargetChange,
  onEnsureConversationSurface,
  registerBeginSideChat,
  children,
}: ConversationSplitProviderProps) {
  const rootPaneIdRef = useRef(createPaneId());
  const activeSessionId = snapshot?.activeSession?.sessionId ?? "";

  const { apiReady: runtimeApiReady, setVisiblePaneSessions, setLayoutNavigationPending } = runtime;
  const layoutNavigationPending = Boolean(runtime.layoutNavigationPending);

  const [layout, setLayout] = useState<SplitLayoutNode | null>(null);
  const [focusedPaneId, setFocusedPaneId] = useState<string | null>(null);

  const visibleSessionIdsSyncedRef = useRef<string>("");
  const layoutRef = useRef<SplitLayoutNode | null>(null);
  const focusedPaneIdRef = useRef<string | null>(null);
  const runtimeRef = useRef(runtime);
  const snapshotRef = useRef(snapshot);
  const layoutResolveGenerationRef = useRef(0);
  const layoutNavigationLockRef = useRef(false);
  const lastSyncedLayoutKeyRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    layoutRef.current = layout;
    focusedPaneIdRef.current = focusedPaneId;
    runtimeRef.current = runtime;
    snapshotRef.current = snapshot;
  }, [focusedPaneId, layout, runtime, snapshot]);

  const focusedSessionId = focusedPaneId
    ? layout
      ? findLeafByPaneId(layout, focusedPaneId)?.sessionId
      : undefined
    : snapshot?.activeSession?.sessionId;
  const focusedPaneMessages = focusedSessionId
    ? resolvePaneDesktopSnapshot(snapshot, focusedSessionId)?.conversation.messages
    : undefined;
  const moveBackgroundToolCallId = focusedPaneMessages
    ? firstMoveableBackgroundToolCallId(focusedPaneMessages)
    : undefined;
  const moveBackgroundEligible = moveBackgroundToolCallId !== undefined;
  const moveBackgroundSessionId = focusedSessionId?.trim() || undefined;

  const moveBackgroundShortcutTarget = useMemo<MoveBackgroundShortcutTarget>(() => {
    if (!moveBackgroundEligible && !moveBackgroundSessionId) {
      return EMPTY_MOVE_BACKGROUND_SHORTCUT_TARGET;
    }
    return {
      eligible: moveBackgroundEligible,
      ...(moveBackgroundSessionId ? { sessionId: moveBackgroundSessionId } : {}),
      ...(moveBackgroundToolCallId ? { toolCallId: moveBackgroundToolCallId } : {}),
    };
  }, [moveBackgroundEligible, moveBackgroundSessionId, moveBackgroundToolCallId]);

  useLayoutEffect(() => {
    if (!onMoveBackgroundShortcutTargetChange) {
      return;
    }
    onMoveBackgroundShortcutTargetChange(moveBackgroundShortcutTarget);
    return () => {
      onMoveBackgroundShortcutTargetChange(EMPTY_MOVE_BACKGROUND_SHORTCUT_TARGET);
    };
  }, [moveBackgroundShortcutTarget, onMoveBackgroundShortcutTargetChange]);

  const registries = useSplitPaneRegistries({
    layout,
    layoutRef,
    focusedPaneId,
    focusedPaneIdRef,
    snapshot,
  });

  const drag = useSplitPaneDrag({
    layoutRef,
    snapshotRef,
    setLayout,
  });

  const syncVisibleSessionIds = useCallback(
    async (nextLayout: SplitLayoutNode | null) => {
      if (!nextLayout || !runtimeApiReady) {
        return;
      }
      const sessionIds = collectPaneSessionIds(nextLayout);
      visibleSessionIdsSyncedRef.current = sessionIds.join("\0");
      await setVisiblePaneSessions(sessionIds);
    },
    [runtimeApiReady, setVisiblePaneSessions],
  );

  const activeSessionIsForegroundDraft = activeSessionId
    ? isForegroundDraftSession(snapshot, activeSessionId)
    : false;

  useLayoutEffect(() => {
    if (!activeSessionId) {
      lastSyncedLayoutKeyRef.current = null;
      return;
    }
    if (layoutNavigationPending || layoutNavigationLockRef.current) {
      return;
    }
    const syncKey = `${activeSessionId}\0${activeSessionIsForegroundDraft ? "1" : "0"}`;
    if (lastSyncedLayoutKeyRef.current === syncKey) {
      return;
    }
    lastSyncedLayoutKeyRef.current = syncKey;

    // Layout helpers only inspect snapshot to check isForegroundDraftSession(snapshot, activeSessionId).
    const layoutSnapshot = activeSessionIsForegroundDraft ? snapshotRef.current : null;
    const generation = ++layoutResolveGenerationRef.current;
    const current = layoutRef.current;
    const next = resolveLayoutForActiveSession(
      activeSessionId,
      current,
      rootPaneIdRef.current,
      layoutSnapshot,
    );
    const decision = computeLayoutDecision(current, activeSessionId, layoutSnapshot);
    const nextSessionIds = collectPaneSessionIds(next);
    const nextPaneCount = countPanes(next);
    const currentPaneCount = current ? countPanes(current) : 0;

    if (decision === "keep-split-in-group") {
      if (current !== next) {
        setLayout(next);
      }
      return;
    }

    if (
      (decision === "collapse-external-nav" && nextPaneCount === 1) ||
      (currentPaneCount > 1 && nextPaneCount === 1)
    ) {
      layoutNavigationLockRef.current = true;
      runtimeRef.current.setLayoutNavigationPending(true);
      visibleSessionIdsSyncedRef.current = nextSessionIds.join("\0");
      setLayout(next);

      void (async () => {
        try {
          await syncVisibleSessionIds(next);
        } catch {
          // Host sync error is surfaced via runtimeError when relevant.
        } finally {
          if (generation === layoutResolveGenerationRef.current) {
            layoutNavigationLockRef.current = false;
            runtimeRef.current.setLayoutNavigationPending(false);
          }
        }
      })();
      return;
    }

    if (decision === "restore-binding") {
      layoutNavigationLockRef.current = true;
      runtimeRef.current.setLayoutNavigationPending(true);
      const sessionIdsToSync = collectPaneSessionIds(next);
      visibleSessionIdsSyncedRef.current = sessionIdsToSync.join("\0");

      void (async () => {
        try {
          if (runtimeRef.current.apiReady) {
            await runtimeRef.current.setVisiblePaneSessions(sessionIdsToSync);
          }
          if (generation !== layoutResolveGenerationRef.current) {
            return;
          }
          setLayout(next);
        } catch {
          // Fall back to leaving current layout intact if host sync fails.
        } finally {
          if (generation === layoutResolveGenerationRef.current) {
            layoutNavigationLockRef.current = false;
            runtimeRef.current.setLayoutNavigationPending(false);
          }
        }
      })();
      return;
    }

    if (current !== next) {
      setLayout(next);
    }
  }, [
    activeSessionId,
    activeSessionIsForegroundDraft,
    layoutNavigationPending,
    syncVisibleSessionIds,
  ]);

  // Renormalize focus only on layout/session transitions; focusPane owns mid-transition clicks.
  const [focusLayoutSync, setFocusLayoutSync] = useState<{
    layout: SplitLayoutNode | null;
    activeSessionId: string;
  } | null>(null);
  if (focusLayoutSync?.layout !== layout || focusLayoutSync.activeSessionId !== activeSessionId) {
    setFocusLayoutSync({ layout, activeSessionId });
    if (layout) {
      const leaf = collectSplitLayoutLeaves(layout).find(
        (entry) => entry.sessionId === activeSessionId,
      );
      const focusedLeaf = focusedPaneId ? findLeafByPaneId(layout, focusedPaneId) : undefined;
      const nextFocusedPaneId =
        leaf?.paneId ?? focusedLeaf?.paneId ?? findWorkspaceToolsAnchorPaneId(layout);
      if (nextFocusedPaneId !== focusedPaneId) {
        setFocusedPaneId(nextFocusedPaneId);
      }
    }
  }

  useEffect(() => {
    if (!layout || !runtimeApiReady || layoutNavigationLockRef.current) {
      return;
    }
    const sessionIds = collectPaneSessionIds(layout);
    const signature = sessionIds.join("\0");
    if (signature === visibleSessionIdsSyncedRef.current) {
      return;
    }
    visibleSessionIdsSyncedRef.current = signature;
    void Promise.resolve(setVisiblePaneSessions(sessionIds)).catch(() => {
      if (visibleSessionIdsSyncedRef.current === signature) {
        visibleSessionIdsSyncedRef.current = "";
      }
    });
  }, [layout, runtimeApiReady, setVisiblePaneSessions]);

  const actions = useSplitPaneActions({
    runtime,
    snapshot,
    layout,
    layoutRef,
    focusedPaneId,
    focusedPaneIdRef,
    snapshotRef,
    visibleSessionIdsSyncedRef,
    layoutNavigationLockRef,
    paneComposerInsertRegistryRef: registries.paneComposerInsertRegistryRef,
    pendingPaneMessageQuotesRef: registries.pendingPaneMessageQuotesRef,
    sideChatPaneIdsRef: registries.sideChatPaneIdsRef,
    lastNavigatedSideChatPaneIdRef: registries.lastNavigatedSideChatPaneIdRef,
    sidebarSessionDragPayload: drag.sidebarSessionDragPayload,
    clearSidebarSessionDrag: drag.clearSidebarSessionDrag,
    setLayout,
    setFocusedPaneId,
    setLayoutNavigationPending,
    syncVisibleSessionIds,
    onEnsureConversationSurface,
    registerBeginSideChat,
  });

  const paneCount = layout ? countPanes(layout) : 0;
  useDarwinConversationSplitChrome(paneCount);

  const draggedSessionReference = useMemo(() => {
    const payload = drag.sidebarSessionDragPayload;
    if (payload?.kind !== "stored") {
      return null;
    }
    const source = runtime.sessions.find((session) => session.sessionId === payload.sessionId);
    return source ? sessionCandidateFromListItem(source) : null;
  }, [drag.sidebarSessionDragPayload, runtime.sessions]);

  const actionsRef = useRef(actions);
  useLayoutEffect(() => {
    actionsRef.current = actions;
  }, [actions]);

  const stableActions = useMemo(
    () => ({
      focusPane: (...args: Parameters<ConversationSplitContextValue["focusPane"]>) =>
        actionsRef.current.focusPane(...args),
      splitPane: (...args: Parameters<ConversationSplitContextValue["splitPane"]>) =>
        actionsRef.current.splitPane(...args),
      beginSideChat: (...args: Parameters<ConversationSplitContextValue["beginSideChat"]>) =>
        actionsRef.current.beginSideChat(...args),
      addMessageQuoteToSideChat: (
        ...args: Parameters<ConversationSplitContextValue["addMessageQuoteToSideChat"]>
      ) => actionsRef.current.addMessageQuoteToSideChat(...args),
      closePaneById: (...args: Parameters<ConversationSplitContextValue["closePaneById"]>) =>
        actionsRef.current.closePaneById(...args),
      collapsePaneLayoutById: (
        ...args: Parameters<ConversationSplitContextValue["collapsePaneLayoutById"]>
      ) => actionsRef.current.collapsePaneLayoutById(...args),
      updateRatio: (...args: Parameters<ConversationSplitContextValue["updateRatio"]>) =>
        actionsRef.current.updateRatio(...args),
      updateRatios: (...args: Parameters<ConversationSplitContextValue["updateRatios"]>) =>
        actionsRef.current.updateRatios(...args),
      persistLayoutBinding: () => actionsRef.current.persistLayoutBinding(),
      setSplitResizeHighlight: (
        ...args: Parameters<ConversationSplitContextValue["setSplitResizeHighlight"]>
      ) => actionsRef.current.setSplitResizeHighlight(...args),
      completeSidebarSessionDrop: (
        ...args: Parameters<ConversationSplitContextValue["completeSidebarSessionDrop"]>
      ) => actionsRef.current.completeSidebarSessionDrop(...args),
      openStoredSessionInSplitPane: (
        ...args: Parameters<ConversationSplitContextValue["openStoredSessionInSplitPane"]>
      ) => actionsRef.current.openStoredSessionInSplitPane(...args),
    }),
    [],
  );

  const value = useMemo<ConversationSplitContextValue>(
    () => ({
      layout,
      focusedPaneId,
      anchorPaneId: layout ? findWorkspaceToolsAnchorPaneId(layout) : null,
      threadSidebarAnchorPaneId: layout ? findThreadSidebarAnchorPaneId(layout) : null,
      paneCount,
      focusPane: stableActions.focusPane,
      splitPane: stableActions.splitPane,
      beginSideChat: stableActions.beginSideChat,
      addMessageQuoteToSideChat: stableActions.addMessageQuoteToSideChat,
      isSideChatPane: registries.isSideChatPane,
      closePaneById: stableActions.closePaneById,
      collapsePaneLayoutById: stableActions.collapsePaneLayoutById,
      updateRatio: stableActions.updateRatio,
      updateRatios: stableActions.updateRatios,
      persistLayoutBinding: stableActions.persistLayoutBinding,
      highlightedSplitIds: actions.highlightedSplitIds,
      setSplitResizeHighlight: stableActions.setSplitResizeHighlight,
      startPaneDrag: drag.startPaneDrag,
      clearPaneDrag: drag.clearPaneDrag,
      completePaneDrop: drag.completePaneDrop,
      paneDragActive: drag.paneDragActive,
      paneDragSourcePaneId: drag.paneDragSourcePaneId,
      paneDropTarget: drag.paneDropTarget,
      setPaneDropTarget: drag.setPaneDropTarget,
      sidebarSessionDragActive: drag.sidebarSessionDragActive,
      draggedSessionReference,
      startSidebarSessionDrag: drag.startSidebarSessionDrag,
      clearSidebarSessionDrag: drag.clearSidebarSessionDrag,
      completeSidebarSessionDrop: stableActions.completeSidebarSessionDrop,
      openStoredSessionInSplitPane: stableActions.openStoredSessionInSplitPane,
      registerQuoteScrollHandler: registries.registerQuoteScrollHandler,
      requestQuoteScroll: registries.requestQuoteScroll,
      layoutNavigationPending,
      registerPaneComposerInsert: registries.registerPaneComposerInsert,
      registerPaneComposerControls: registries.registerPaneComposerControls,
      getFocusedPaneComposerInsert: registries.getFocusedPaneComposerInsert,
      getFocusedPaneComposerControls: registries.getFocusedPaneComposerControls,
      conversationAbortShortcutTargetRef,
      moveBackgroundShortcutTarget,
    }),
    [
      actions.highlightedSplitIds,
      conversationAbortShortcutTargetRef,
      drag.clearPaneDrag,
      drag.clearSidebarSessionDrag,
      drag.completePaneDrop,
      drag.paneDragActive,
      drag.paneDragSourcePaneId,
      drag.paneDropTarget,
      drag.setPaneDropTarget,
      drag.sidebarSessionDragActive,
      draggedSessionReference,
      drag.startPaneDrag,
      drag.startSidebarSessionDrag,
      focusedPaneId,
      layout,
      layoutNavigationPending,
      moveBackgroundShortcutTarget,
      paneCount,
      registries.getFocusedPaneComposerControls,
      registries.getFocusedPaneComposerInsert,
      registries.isSideChatPane,
      registries.registerPaneComposerControls,
      registries.registerPaneComposerInsert,
      registries.registerQuoteScrollHandler,
      registries.requestQuoteScroll,
      stableActions,
    ],
  );

  const sidebarDragActions = useMemo<ConversationSplitSidebarDragActions>(
    () => ({
      startSidebarSessionDrag: drag.startSidebarSessionDrag,
      clearSidebarSessionDrag: drag.clearSidebarSessionDrag,
    }),
    [drag.clearSidebarSessionDrag, drag.startSidebarSessionDrag],
  );

  return (
    <ConversationSplitSidebarDragContext.Provider value={sidebarDragActions}>
      <ConversationSplitContext.Provider value={value}>
        {children}
      </ConversationSplitContext.Provider>
    </ConversationSplitSidebarDragContext.Provider>
  );
}

export function useConversationSplit(): ConversationSplitContextValue {
  const context = useContext(ConversationSplitContext);
  if (!context) {
    throw new Error("useConversationSplit must be used within ConversationSplitProvider");
  }
  return context;
}

export function useOptionalConversationSplit(): ConversationSplitContextValue | null {
  return useContext(ConversationSplitContext);
}

export function useOptionalConversationSplitSidebarDrag(): ConversationSplitSidebarDragActions | null {
  return useContext(ConversationSplitSidebarDragContext);
}
