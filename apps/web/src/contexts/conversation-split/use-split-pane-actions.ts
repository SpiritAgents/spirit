import {
  useCallback,
  useEffect,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { MessageQuoteAttachment } from "@spiritagent/ui/composer";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import {
  closePane,
  collectPaneSessionIds,
  countPanes,
  createLeafNode,
  createPaneId,
  findLeafByPaneId,
  findLeafBySessionId,
  findWorkspaceToolsAnchorPaneId,
  updateSplitRatio,
  updateSplitRatios,
  type PaneRepositionZone,
  type SplitDirection,
  type SplitLayoutNode,
} from "@/lib/conversation-split-layout";
import type { FocusedPaneComposerInsertHandlers } from "@/lib/focused-pane-composer-insert";
import { canBeginSideChat } from "@/lib/fork-eligibility";
import { findLastForkableAssistantMessageId } from "@/lib/fork-session-utils";
import { resolvePaneDesktopSnapshot } from "@/lib/pane-desktop-snapshot";
import { clearSessionSplitBindings } from "@/lib/session-split-binding";
import {
  registerSplitPaneShortcut,
  unregisterSplitPaneShortcut,
} from "@/lib/split-pane-shortcut-bridge";
import { sameWorkspacePath } from "@spiritagent/ui/chrome/workspace-display-label";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import {
  layoutIncludesSessionId,
  persistBinding,
  splitPaneAtZoneWithUniqueSession,
  splitPaneWithUniqueSession,
} from "./layout-helpers";
import type { BeginSideChatOptions, SidebarSessionDragPayload } from "./types";

export interface UseSplitPaneActionsOptions {
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  layout: SplitLayoutNode | null;
  layoutRef: MutableRefObject<SplitLayoutNode | null>;
  focusedPaneId: string | null;
  focusedPaneIdRef: MutableRefObject<string | null>;
  snapshotRef: MutableRefObject<DesktopSnapshot | null>;
  visibleSessionIdsSyncedRef: MutableRefObject<string>;
  layoutNavigationLockRef: MutableRefObject<boolean>;
  splitRatioResizeActiveRef: MutableRefObject<boolean>;
  paneComposerInsertRegistryRef: MutableRefObject<Map<string, FocusedPaneComposerInsertHandlers>>;
  pendingPaneMessageQuotesRef: MutableRefObject<Map<string, MessageQuoteAttachment>>;
  sideChatPaneIdsRef: MutableRefObject<Set<string>>;
  lastNavigatedSideChatPaneIdRef: MutableRefObject<string | null>;
  sidebarSessionDragPayload: SidebarSessionDragPayload | null;
  clearSidebarSessionDrag: () => void;
  setLayout: Dispatch<SetStateAction<SplitLayoutNode | null>>;
  setFocusedPaneId: Dispatch<SetStateAction<string | null>>;
  setLayoutNavigationPending: Dispatch<SetStateAction<boolean>>;
  syncVisibleSessionIds: (nextLayout: SplitLayoutNode | null) => Promise<void>;
  onEnsureConversationSurface?: () => void;
  registerBeginSideChat?: (handler: (() => void) | null) => void;
}

export function useSplitPaneActions({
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
  paneComposerInsertRegistryRef,
  pendingPaneMessageQuotesRef,
  sideChatPaneIdsRef,
  lastNavigatedSideChatPaneIdRef,
  sidebarSessionDragPayload,
  clearSidebarSessionDrag,
  setLayout,
  setFocusedPaneId,
  setLayoutNavigationPending,
  syncVisibleSessionIds,
  onEnsureConversationSurface,
  registerBeginSideChat,
}: UseSplitPaneActionsOptions) {
  const [highlightedSplitIds, setHighlightedSplitIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const focusPane = useCallback(
    (paneId: string, sessionId: string) => {
      setFocusedPaneId(paneId);
      if (snapshot?.activeSession?.sessionId === sessionId) {
        return;
      }
      const paneCount = layout ? countPanes(layout) : 0;
      if (paneCount > 1 && layout && layoutIncludesSessionId(layout, sessionId)) {
        void runtime.focusPaneSession(sessionId);
        return;
      }
      void runtime.openSession(sessionId);
    },
    [layout, runtime, setFocusedPaneId, snapshot?.activeSession?.sessionId],
  );

  const splitPane = useCallback(
    async (paneId: string, direction: SplitDirection = "horizontal") => {
      const currentLayout = layoutRef.current;
      if (!currentLayout || !runtime.apiReady) {
        return;
      }

      const newPaneId = createPaneId();
      const response = await runtime.beginSplitPaneSession(newPaneId, { deferSnapshot: true });
      const latestLayout = layoutRef.current;
      if (!latestLayout || !findLeafByPaneId(latestLayout, paneId)) {
        return;
      }

      const existingLeaf = findLeafBySessionId(latestLayout, response.sessionId);
      if (existingLeaf) {
        focusPane(existingLeaf.paneId, existingLeaf.sessionId);
        return;
      }

      const newLeaf = createLeafNode(newPaneId, response.sessionId);
      const nextLayout = splitPaneWithUniqueSession(latestLayout, paneId, direction, newLeaf);
      if (!nextLayout) {
        return;
      }

      setLayout(nextLayout);
      setFocusedPaneId(newPaneId);
      persistBinding(nextLayout, snapshotRef);

      const sessionIds = collectPaneSessionIds(nextLayout);
      visibleSessionIdsSyncedRef.current = sessionIds.join("\0");
      await runtime.syncSplitPaneSessions(sessionIds, response.sessionId);
    },
    [
      focusPane,
      layoutRef,
      runtime,
      setFocusedPaneId,
      setLayout,
      snapshotRef,
      visibleSessionIdsSyncedRef,
    ],
  );

  const beginSideChat = useCallback(
    async (paneId: string, options?: BeginSideChatOptions) => {
      const currentLayout = layoutRef.current;
      if (!currentLayout || !runtime.apiReady) {
        return;
      }

      const sourceLeaf = findLeafByPaneId(currentLayout, paneId);
      if (!sourceLeaf) {
        return;
      }

      const paneSnapshot = resolvePaneDesktopSnapshot(snapshot, sourceLeaf.sessionId);
      const messages = paneSnapshot?.conversation.messages ?? [];
      const messageId = findLastForkableAssistantMessageId(messages);
      const conversationBusy = paneSnapshot?.conversation.isBusy === true;
      const activeSessionReadOnly = paneSnapshot?.activeSession?.readOnly === true;
      const sideChatBusy = runtime.busyAction === "side-chat";
      const forkBusy = runtime.busyAction === "fork";
      if (
        !messageId ||
        !canBeginSideChat({
          conversationBusy,
          activeSessionReadOnly,
          forkBusy,
          sideChatBusy,
          hasForkableAssistantMessage: true,
        })
      ) {
        return;
      }

      const newPaneId = createPaneId();
      const response = await runtime.beginSideChatPaneSession(newPaneId);
      const forked = await runtime.forkSessionIntoSideChat({
        sourceSessionId: sourceLeaf.sessionId,
        targetPaneId: newPaneId,
        messageId,
      });
      if (!forked) {
        await runtime.deleteSession(response.sessionId);
        return;
      }

      const latestLayout = layoutRef.current;
      if (!latestLayout || !findLeafByPaneId(latestLayout, paneId)) {
        return;
      }

      const existingLeaf = findLeafBySessionId(latestLayout, response.sessionId);
      if (existingLeaf) {
        focusPane(existingLeaf.paneId, existingLeaf.sessionId);
        return;
      }

      if (options?.messageQuote) {
        pendingPaneMessageQuotesRef.current.set(newPaneId, options.messageQuote);
      }

      sideChatPaneIdsRef.current.add(newPaneId);

      const newLeaf = createLeafNode(newPaneId, response.sessionId);
      const nextLayout = splitPaneWithUniqueSession(latestLayout, paneId, "horizontal", newLeaf);
      if (!nextLayout) {
        return;
      }

      const sessionIds = collectPaneSessionIds(nextLayout);
      visibleSessionIdsSyncedRef.current = sessionIds.join("\0");
      await runtime.syncSplitPaneSessions(sessionIds, response.sessionId);
      setLayout(nextLayout);
      setFocusedPaneId(newPaneId);
      persistBinding(nextLayout, snapshotRef);
    },
    [
      focusPane,
      layoutRef,
      pendingPaneMessageQuotesRef,
      runtime,
      setFocusedPaneId,
      setLayout,
      sideChatPaneIdsRef,
      snapshot,
      snapshotRef,
      visibleSessionIdsSyncedRef,
    ],
  );

  const addMessageQuoteToSideChat = useCallback(
    async (paneId: string, attachment: MessageQuoteAttachment) => {
      // Reuse the last navigated Side Chat pane that has been left; when already on that pane, create a new one.
      const candidateId = lastNavigatedSideChatPaneIdRef.current;
      const candidateLeaf = candidateId && layout ? findLeafByPaneId(layout, candidateId) : null;
      const candidateHandlers = candidateId
        ? paneComposerInsertRegistryRef.current.get(candidateId)
        : undefined;
      if (candidateId && candidateId !== paneId && candidateLeaf && candidateHandlers) {
        candidateHandlers.handleMessageQuoteAddToThread(attachment);
        focusPane(candidateId, candidateLeaf.sessionId);
        return;
      }
      await beginSideChat(paneId, { messageQuote: attachment });
    },
    [
      beginSideChat,
      focusPane,
      lastNavigatedSideChatPaneIdRef,
      layout,
      paneComposerInsertRegistryRef,
    ],
  );

  useEffect(() => {
    if (!registerBeginSideChat) {
      return;
    }
    registerBeginSideChat(() => {
      const currentLayout = layoutRef.current;
      if (!currentLayout) {
        return;
      }
      const focused = focusedPaneIdRef.current;
      const paneId =
        focused && findLeafByPaneId(currentLayout, focused)
          ? focused
          : findWorkspaceToolsAnchorPaneId(currentLayout);
      void beginSideChat(paneId);
    });
    return () => {
      registerBeginSideChat(null);
    };
  }, [beginSideChat, focusedPaneIdRef, layoutRef, registerBeginSideChat]);

  useEffect(() => {
    registerSplitPaneShortcut({
      splitFocusedPane(direction) {
        const currentLayout = layoutRef.current;
        if (!currentLayout) {
          return;
        }
        const focused = focusedPaneIdRef.current;
        const paneId =
          focused && findLeafByPaneId(currentLayout, focused)
            ? focused
            : findWorkspaceToolsAnchorPaneId(currentLayout);
        void splitPane(paneId, direction);
      },
    });
    return () => unregisterSplitPaneShortcut();
  }, [focusedPaneIdRef, layoutRef, splitPane]);

  const closePaneById = useCallback(
    async (paneId: string, sessionId: string) => {
      if (!layout) {
        return;
      }
      const sessionIdsBeforeClose = collectPaneSessionIds(layout);
      const nextLayout = closePane(layout, paneId);
      if (!nextLayout) {
        return;
      }

      clearSessionSplitBindings(sessionIdsBeforeClose);
      setLayout(nextLayout);

      if (runtime.apiReady) {
        await runtime.closeSplitPaneSession(sessionId);
      }

      await syncVisibleSessionIds(nextLayout);

      if (countPanes(nextLayout) > 1) {
        persistBinding(nextLayout, snapshotRef);
      }

      if (focusedPaneId === paneId) {
        const anchorPaneId = findWorkspaceToolsAnchorPaneId(nextLayout);
        const anchorLeaf = findLeafByPaneId(nextLayout, anchorPaneId);
        if (anchorLeaf) {
          focusPane(anchorLeaf.paneId, anchorLeaf.sessionId);
        }
      }
    },
    [focusPane, focusedPaneId, layout, runtime, setLayout, snapshotRef, syncVisibleSessionIds],
  );

  const collapsePaneLayoutById = useCallback(
    async (paneId: string) => {
      if (!layout || countPanes(layout) <= 1) {
        return;
      }
      const sessionIdsBeforeClose = collectPaneSessionIds(layout);
      const nextLayout = closePane(layout, paneId);
      if (!nextLayout) {
        return;
      }

      clearSessionSplitBindings(sessionIdsBeforeClose);
      setLayout(nextLayout);
      await syncVisibleSessionIds(nextLayout);

      if (countPanes(nextLayout) > 1) {
        persistBinding(nextLayout, snapshotRef);
      }

      if (focusedPaneId === paneId) {
        const anchorPaneId = findWorkspaceToolsAnchorPaneId(nextLayout);
        const anchorLeaf = findLeafByPaneId(nextLayout, anchorPaneId);
        if (anchorLeaf) {
          focusPane(anchorLeaf.paneId, anchorLeaf.sessionId);
        }
      }
    },
    [focusPane, focusedPaneId, layout, setLayout, snapshotRef, syncVisibleSessionIds],
  );

  const endSplitLayoutResize = useCallback(() => {
    splitRatioResizeActiveRef.current = false;
  }, [splitRatioResizeActiveRef]);

  const beginSplitLayoutResize = useCallback(() => {
    splitRatioResizeActiveRef.current = true;
  }, [splitRatioResizeActiveRef]);

  const persistLayoutBinding = useCallback(() => {
    const current = layoutRef.current;
    if (current && countPanes(current) > 1) {
      persistBinding(current, snapshotRef);
    }
  }, [layoutRef, snapshotRef]);

  const updateRatio = useCallback(
    (splitId: string, ratio: number, options?: { persist?: boolean }) => {
      const shouldPersist = options?.persist !== false;
      setLayout((current) => {
        if (!current) {
          return current;
        }
        const next = updateSplitRatio(current, splitId, ratio);
        if (shouldPersist && countPanes(next) > 1) {
          persistBinding(next, snapshotRef);
        }
        return next;
      });
    },
    [setLayout, snapshotRef],
  );

  const updateRatios = useCallback(
    (updates: readonly { splitId: string; ratio: number }[], options?: { persist?: boolean }) => {
      if (updates.length === 0) {
        return;
      }
      const shouldPersist = options?.persist !== false;
      setLayout((current) => {
        if (!current) {
          return current;
        }
        const next = updateSplitRatios(current, updates);
        if (shouldPersist && countPanes(next) > 1) {
          persistBinding(next, snapshotRef);
        }
        return next;
      });
    },
    [setLayout, snapshotRef],
  );

  const setSplitResizeHighlight = useCallback((splitIds: Iterable<string> | null) => {
    if (!splitIds) {
      setHighlightedSplitIds(new Set());
      return;
    }
    setHighlightedSplitIds(new Set(splitIds));
  }, []);

  const openStoredSessionInSplitPane = useCallback(
    async (
      anchorPaneId: string,
      sessionId: string,
      placement: SplitDirection | PaneRepositionZone = "horizontal",
      options?: { asSideChat?: boolean },
    ): Promise<string | null> => {
      const layoutBefore = layoutRef.current;
      if (!layoutBefore || !runtime.apiReady || !findLeafByPaneId(layoutBefore, anchorPaneId)) {
        return null;
      }

      const existingLeaf = findLeafBySessionId(layoutBefore, sessionId);
      if (existingLeaf) {
        focusPane(existingLeaf.paneId, existingLeaf.sessionId);
        return existingLeaf.paneId;
      }

      onEnsureConversationSurface?.();
      layoutNavigationLockRef.current = true;
      setLayoutNavigationPending(true);
      try {
        const newPaneId = createPaneId();
        const layoutForSplit = layoutRef.current;
        if (!layoutForSplit || !findLeafByPaneId(layoutForSplit, anchorPaneId)) {
          return null;
        }
        const latestExistingLeaf = findLeafBySessionId(layoutForSplit, sessionId);
        if (latestExistingLeaf) {
          focusPane(latestExistingLeaf.paneId, latestExistingLeaf.sessionId);
          return latestExistingLeaf.paneId;
        }
        const newLeaf = createLeafNode(newPaneId, sessionId);
        const nextLayout =
          placement === "horizontal" || placement === "vertical"
            ? splitPaneWithUniqueSession(layoutForSplit, anchorPaneId, placement, newLeaf)
            : splitPaneAtZoneWithUniqueSession(layoutForSplit, anchorPaneId, placement, newLeaf);
        if (!nextLayout) {
          return null;
        }
        const sessionIds = collectPaneSessionIds(nextLayout);
        visibleSessionIdsSyncedRef.current = sessionIds.join("\0");
        await runtime.syncSplitPaneSessions(sessionIds, sessionId);
        if (options?.asSideChat) {
          sideChatPaneIdsRef.current.add(newPaneId);
        }
        setLayout(nextLayout);
        setFocusedPaneId(newPaneId);
        persistBinding(nextLayout, snapshotRef);
        return newPaneId;
      } finally {
        layoutNavigationLockRef.current = false;
        setLayoutNavigationPending(false);
      }
    },
    [
      focusPane,
      layoutNavigationLockRef,
      layoutRef,
      onEnsureConversationSurface,
      runtime,
      setFocusedPaneId,
      setLayout,
      setLayoutNavigationPending,
      sideChatPaneIdsRef,
      snapshotRef,
      visibleSessionIdsSyncedRef,
    ],
  );

  const completeSidebarSessionDrop = useCallback(
    async (targetPaneId: string, zone: PaneRepositionZone) => {
      const payload = sidebarSessionDragPayload;
      clearSidebarSessionDrag();
      const layoutBeforeDrop = layoutRef.current;
      if (
        !payload ||
        !layoutBeforeDrop ||
        !runtime.apiReady ||
        !findLeafByPaneId(layoutBeforeDrop, targetPaneId)
      ) {
        return;
      }

      onEnsureConversationSurface?.();

      if (payload.kind === "stored") {
        await openStoredSessionInSplitPane(targetPaneId, payload.sessionId, zone);
        return;
      }

      layoutNavigationLockRef.current = true;
      setLayoutNavigationPending(true);

      try {
        const newPaneId = createPaneId();
        if (payload.kind === "new-in-workspace") {
          const trimmed = payload.workspaceRoot.trim();
          if (trimmed) {
            const currentRoot = snapshot?.workspaceRoot?.trim() ?? "";
            const needsSwitch =
              snapshot?.workspaceBinding !== "project" ||
              !currentRoot ||
              !sameWorkspacePath(currentRoot, trimmed);
            if (needsSwitch) {
              const switched = await runtime.switchWorkspaceRoot(trimmed);
              if (!switched) {
                return;
              }
            }
          }
        }
        const response = await runtime.beginSplitPaneSession(newPaneId, { deferSnapshot: true });
        const newSessionId = response.sessionId;

        const layoutForSplit = layoutRef.current;
        if (!layoutForSplit || !findLeafByPaneId(layoutForSplit, targetPaneId)) {
          return;
        }
        const existingLeaf = findLeafBySessionId(layoutForSplit, newSessionId);
        if (existingLeaf) {
          focusPane(existingLeaf.paneId, existingLeaf.sessionId);
          return;
        }

        const newLeaf = createLeafNode(newPaneId, newSessionId);
        const nextLayout = splitPaneAtZoneWithUniqueSession(
          layoutForSplit,
          targetPaneId,
          zone,
          newLeaf,
        );
        if (!nextLayout) {
          return;
        }
        const sessionIds = collectPaneSessionIds(nextLayout);
        visibleSessionIdsSyncedRef.current = sessionIds.join("\0");

        await runtime.syncSplitPaneSessions(sessionIds, newSessionId);
        setLayout(nextLayout);
        setFocusedPaneId(newPaneId);
        persistBinding(nextLayout, snapshotRef);
      } finally {
        layoutNavigationLockRef.current = false;
        setLayoutNavigationPending(false);
      }
    },
    [
      clearSidebarSessionDrag,
      focusPane,
      layoutNavigationLockRef,
      layoutRef,
      onEnsureConversationSurface,
      openStoredSessionInSplitPane,
      runtime,
      setFocusedPaneId,
      setLayout,
      setLayoutNavigationPending,
      sidebarSessionDragPayload,
      snapshot?.workspaceBinding,
      snapshot?.workspaceRoot,
      snapshotRef,
      visibleSessionIdsSyncedRef,
    ],
  );

  return {
    focusPane,
    splitPane,
    beginSideChat,
    addMessageQuoteToSideChat,
    closePaneById,
    collapsePaneLayoutById,
    updateRatio,
    updateRatios,
    persistLayoutBinding,
    beginSplitLayoutResize,
    endSplitLayoutResize,
    highlightedSplitIds,
    setSplitResizeHighlight,
    openStoredSessionInSplitPane,
    completeSidebarSessionDrop,
  };
}
