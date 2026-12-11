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
import { moveBackgroundShortcutTargetForMessages } from "@/lib/move-background-shortcut";
import { resolvePaneDesktopSnapshot } from "@/lib/pane-desktop-snapshot";
import { clearSessionSplitBindings } from "@/lib/session-split-binding";

import {
  computeLayoutDecision,
  persistBinding,
  resolveLayoutForActiveSession,
} from "./conversation-split/layout-helpers";
import type {
  ConversationSplitContextValue,
  ConversationSplitProviderProps,
} from "./conversation-split/types";
import { useSplitPaneActions } from "./conversation-split/use-split-pane-actions";
import { useSplitPaneDrag } from "./conversation-split/use-split-pane-drag";
import { useSplitPaneRegistries } from "./conversation-split/use-split-pane-registries";

export type {
  BeginSideChatOptions,
  ConversationQuoteScrollHandler,
  SidebarSessionDragPayload,
} from "./conversation-split/types";

const ConversationSplitContext = createContext<ConversationSplitContextValue | null>(null);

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

  const [layout, setLayout] = useState<SplitLayoutNode | null>(null);
  const [focusedPaneId, setFocusedPaneId] = useState<string | null>(null);
  const [layoutNavigationPending, setLayoutNavigationPending] = useState(false);

  const visibleSessionIdsSyncedRef = useRef<string>("");
  const layoutRef = useRef<SplitLayoutNode | null>(null);
  const focusedPaneIdRef = useRef<string | null>(null);
  const runtimeRef = useRef(runtime);
  const snapshotRef = useRef(snapshot);
  const layoutResolveGenerationRef = useRef(0);
  const layoutNavigationLockRef = useRef(false);
  const splitRatioResizeActiveRef = useRef(false);

  useLayoutEffect(() => {
    layoutRef.current = layout;
    focusedPaneIdRef.current = focusedPaneId;
    runtimeRef.current = runtime;
    snapshotRef.current = snapshot;
  }, [focusedPaneId, layout, runtime, snapshot]);

  const moveBackgroundShortcutTarget = useMemo(() => {
    const sessionId = focusedPaneId
      ? layout
        ? findLeafByPaneId(layout, focusedPaneId)?.sessionId
        : undefined
      : snapshot?.activeSession?.sessionId;
    const paneSnapshot = sessionId ? resolvePaneDesktopSnapshot(snapshot, sessionId) : null;
    return moveBackgroundShortcutTargetForMessages(
      paneSnapshot?.conversation.messages ?? [],
      sessionId,
    );
  }, [focusedPaneId, layout, snapshot]);

  useEffect(() => {
    onMoveBackgroundShortcutTargetChange?.(moveBackgroundShortcutTarget);
  }, [moveBackgroundShortcutTarget, onMoveBackgroundShortcutTargetChange]);

  const registries = useSplitPaneRegistries({
    layout,
    layoutRef,
    focusedPaneId,
    focusedPaneIdRef,
    snapshotRef,
  });

  const drag = useSplitPaneDrag({
    layoutRef,
    snapshotRef,
    setLayout,
  });

  const syncVisibleSessionIds = useCallback(
    async (nextLayout: SplitLayoutNode | null) => {
      if (!nextLayout || !runtime.apiReady) {
        return;
      }
      const sessionIds = collectPaneSessionIds(nextLayout);
      visibleSessionIdsSyncedRef.current = sessionIds.join("\0");
      await runtime.setVisiblePaneSessions(sessionIds);
    },
    [runtime],
  );

  useLayoutEffect(() => {
    if (!activeSessionId || layoutNavigationLockRef.current) {
      return;
    }

    const generation = ++layoutResolveGenerationRef.current;
    const current = layoutRef.current;
    const next = resolveLayoutForActiveSession(
      activeSessionId,
      current,
      rootPaneIdRef.current,
      snapshot,
    );
    const decision = computeLayoutDecision(current, activeSessionId, snapshot);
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
      setLayoutNavigationPending(true);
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
            setLayoutNavigationPending(false);
          }
        }
      })();
      return;
    }

    if (decision === "restore-binding") {
      layoutNavigationLockRef.current = true;
      setLayoutNavigationPending(true);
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
            setLayoutNavigationPending(false);
          }
        }
      })();
      return;
    }

    if (current !== next) {
      setLayout(next);
    }
  }, [activeSessionId, snapshot, syncVisibleSessionIds]);

  useEffect(() => {
    runtime.setLayoutNavigationPending(layoutNavigationPending);
  }, [layoutNavigationPending, runtime]);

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
    if (!layout || !runtime.apiReady || layoutNavigationLockRef.current) {
      return;
    }
    const sessionIds = collectPaneSessionIds(layout);
    const signature = sessionIds.join("\0");
    if (signature === visibleSessionIdsSyncedRef.current) {
      return;
    }
    visibleSessionIdsSyncedRef.current = signature;
    void runtime.setVisiblePaneSessions(sessionIds);
  }, [layout, runtime]);

  useEffect(() => {
    if (
      !layout ||
      layoutNavigationLockRef.current ||
      layoutNavigationPending ||
      splitRatioResizeActiveRef.current
    ) {
      return;
    }
    if (countPanes(layout) > 1) {
      persistBinding(layout, snapshotRef);
      return;
    }
    clearSessionSplitBindings(collectPaneSessionIds(layout));
  }, [layout, layoutNavigationPending]);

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
    splitRatioResizeActiveRef,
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

  const value = useMemo<ConversationSplitContextValue>(
    () => ({
      layout,
      focusedPaneId,
      anchorPaneId: layout ? findWorkspaceToolsAnchorPaneId(layout) : null,
      threadSidebarAnchorPaneId: layout ? findThreadSidebarAnchorPaneId(layout) : null,
      paneCount,
      focusPane: actions.focusPane,
      splitPane: actions.splitPane,
      beginSideChat: actions.beginSideChat,
      addMessageQuoteToSideChat: actions.addMessageQuoteToSideChat,
      isSideChatPane: registries.isSideChatPane,
      closePaneById: actions.closePaneById,
      collapsePaneLayoutById: actions.collapsePaneLayoutById,
      updateRatio: actions.updateRatio,
      updateRatios: actions.updateRatios,
      persistLayoutBinding: actions.persistLayoutBinding,
      beginSplitLayoutResize: actions.beginSplitLayoutResize,
      endSplitLayoutResize: actions.endSplitLayoutResize,
      highlightedSplitIds: actions.highlightedSplitIds,
      setSplitResizeHighlight: actions.setSplitResizeHighlight,
      startPaneDrag: drag.startPaneDrag,
      clearPaneDrag: drag.clearPaneDrag,
      completePaneDrop: drag.completePaneDrop,
      paneDragActive: drag.paneDragActive,
      paneDragSourcePaneId: drag.paneDragSourcePaneId,
      paneDropTarget: drag.paneDropTarget,
      setPaneDropTarget: drag.setPaneDropTarget,
      sidebarSessionDragActive: drag.sidebarSessionDragActive,
      startSidebarSessionDrag: drag.startSidebarSessionDrag,
      clearSidebarSessionDrag: drag.clearSidebarSessionDrag,
      completeSidebarSessionDrop: actions.completeSidebarSessionDrop,
      openStoredSessionInSplitPane: actions.openStoredSessionInSplitPane,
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
      actions.addMessageQuoteToSideChat,
      actions.beginSideChat,
      actions.beginSplitLayoutResize,
      actions.closePaneById,
      actions.collapsePaneLayoutById,
      actions.completeSidebarSessionDrop,
      actions.endSplitLayoutResize,
      actions.focusPane,
      actions.highlightedSplitIds,
      actions.openStoredSessionInSplitPane,
      actions.persistLayoutBinding,
      actions.setSplitResizeHighlight,
      actions.splitPane,
      actions.updateRatio,
      actions.updateRatios,
      conversationAbortShortcutTargetRef,
      drag.clearPaneDrag,
      drag.clearSidebarSessionDrag,
      drag.completePaneDrop,
      drag.paneDragActive,
      drag.paneDragSourcePaneId,
      drag.paneDropTarget,
      drag.setPaneDropTarget,
      drag.sidebarSessionDragActive,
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
    ],
  );

  return (
    <ConversationSplitContext.Provider value={value}>{children}</ConversationSplitContext.Provider>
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
