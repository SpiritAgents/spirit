import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useDarwinConversationSplitChrome } from "@/hooks/useDarwinConversationSplitChrome";
import type { useDesktopRuntime } from "@/hooks/useDesktopRuntime";

import {
  closePane,
  collectPaneSessionIds,
  collectSplitLayoutLeaves,
  countPanes,
  createLeafNode,
  createPaneId,
  createSinglePaneLayout,
  findDuplicateSessionIdLeaves,
  findLeafByPaneId,
  findLeafBySessionId,
  findWorkspaceToolsAnchorPaneId,
  findThreadSidebarAnchorPaneId,
  repositionPane,
  swapAdjacentPanes,
  splitPaneAt,
  splitPaneAtZone,
  updateLeafSessionId,
  updateSplitRatio,
  updateSplitRatios,
  type PaneDropZone,
  type PaneRepositionZone,
  type SplitDirection,
  type SplitLayoutNode,
} from "@/lib/conversation-split-layout";

import { clearConversationSplitLayoutJson } from "@/lib/layout-prefs";

import {
  isForegroundDraftSession,
  isSideChatSession,
  resolvePaneDesktopSnapshot,
} from "@/lib/pane-desktop-snapshot";
import { canBeginSideChat } from "@/lib/fork-eligibility";
import { findLastForkableAssistantMessageId } from "@/lib/fork-session-utils";

import {
  clearSessionSplitBindings,
  persistSessionSplitBinding,
  readSessionSplitBinding,
} from "@/lib/session-split-binding";

import type { FocusedPaneComposerControls } from "@/lib/focused-pane-composer-controls";
import type { FocusedPaneComposerInsertHandlers } from "@/lib/focused-pane-composer-insert";
import type { MessageQuoteAttachment } from "@spiritagent/ui/composer";
import type { ConversationAbortShortcutTargetRef } from "@/lib/conversation-abort-shortcut";
import {
  moveBackgroundShortcutTargetForMessages,
  type MoveBackgroundShortcutTarget,
} from "@/lib/move-background-shortcut";
import {
  registerSplitPaneShortcut,
  unregisterSplitPaneShortcut,
} from "@/lib/split-pane-shortcut-bridge";
import type { DesktopSnapshot } from "@/types";

import { sameWorkspacePath } from "@/lib/workspace-display-label";

type DesktopRuntime = ReturnType<typeof useDesktopRuntime>;

export type SidebarSessionDragPayload =
  | { kind: "stored"; sessionId: string }
  | { kind: "new" }
  | { kind: "new-in-workspace"; workspaceRoot: string };

/** Optional payload carried when creating a Side Chat; messageQuote is inserted into the new pane's Composer once it registers its composer capability. */
export type BeginSideChatOptions = {
  messageQuote?: MessageQuoteAttachment;
};

export type ConversationQuoteScrollHandler = (request: {
  messageId: number;
  behavior: ScrollBehavior;
  nonce: number;
}) => void;

type ConversationSplitContextValue = {
  layout: SplitLayoutNode | null;

  focusedPaneId: string | null;

  anchorPaneId: string | null;

  threadSidebarAnchorPaneId: string | null;

  paneCount: number;

  focusPane: (paneId: string, sessionId: string) => void;

  splitPane: (paneId: string, direction?: SplitDirection) => Promise<void>;

  beginSideChat: (paneId: string, options?: BeginSideChatOptions) => Promise<void>;

  /** Insert a message quote into a Side Chat: prefer reusing the last navigated Side Chat pane that has been left; otherwise create a new one. */
  addMessageQuoteToSideChat: (paneId: string, attachment: MessageQuoteAttachment) => Promise<void>;

  isSideChatPane: (paneId: string) => boolean;

  closePaneById: (paneId: string, sessionId: string) => Promise<void>;

  collapsePaneLayoutById: (paneId: string) => Promise<void>;

  updateRatio: (splitId: string, ratio: number, options?: { persist?: boolean }) => void;

  updateRatios: (
    updates: readonly { splitId: string; ratio: number }[],
    options?: { persist?: boolean },
  ) => void;

  /** Write the current layout into the session split binding (call on drag end to avoid persisting on pointermove). */
  persistLayoutBinding: () => void;

  beginSplitLayoutResize: () => void;

  endSplitLayoutResize: () => void;

  highlightedSplitIds: ReadonlySet<string>;

  setSplitResizeHighlight: (splitIds: Iterable<string> | null) => void;

  repositionPaneById: (
    sourcePaneId: string,

    targetPaneId: string,

    zone: PaneRepositionZone,
  ) => void;

  startPaneDrag: (paneId: string) => void;

  clearPaneDrag: () => void;

  completePaneDrop: (targetPaneId: string, zone: PaneDropZone) => void;

  paneDragActive: boolean;

  paneDragSourcePaneId: string | null;

  paneDropTarget: { paneId: string; zone: PaneDropZone } | null;

  setPaneDropTarget: (target: { paneId: string; zone: PaneDropZone } | null) => void;

  sidebarSessionDragActive: boolean;

  sidebarSessionDragPayload: SidebarSessionDragPayload | null;

  startSidebarSessionDrag: (payload: SidebarSessionDragPayload) => void;

  clearSidebarSessionDrag: () => void;

  completeSidebarSessionDrop: (targetPaneId: string, zone: PaneRepositionZone) => Promise<void>;

  openStoredSessionInSplitPane: (
    anchorPaneId: string,
    sessionId: string,
    placement?: SplitDirection | PaneRepositionZone,
    options?: { asSideChat?: boolean },
  ) => Promise<string | null>;

  registerQuoteScrollHandler: (
    paneId: string,
    sessionId: string,
    handler: ConversationQuoteScrollHandler | null,
  ) => void;

  requestQuoteScroll: (input: {
    sessionId: string;
    messageId: number;
    behavior: ScrollBehavior;
  }) => void;

  layoutNavigationPending: boolean;

  registerPaneComposerInsert: (
    paneId: string,
    handlers: FocusedPaneComposerInsertHandlers | null,
  ) => void;

  registerPaneComposerControls: (
    paneId: string,
    controls: FocusedPaneComposerControls | null,
  ) => void;

  getFocusedPaneComposerInsert: () => FocusedPaneComposerInsertHandlers | null;

  getFocusedPaneComposerControls: () => FocusedPaneComposerControls | null;

  conversationAbortShortcutTargetRef: ConversationAbortShortcutTargetRef | null;
  moveBackgroundShortcutTarget: MoveBackgroundShortcutTarget;
};

const ConversationSplitContext = createContext<ConversationSplitContextValue | null>(null);

function layoutIncludesSessionId(layout: SplitLayoutNode, sessionId: string): boolean {
  const target = sessionId;

  return collectPaneSessionIds(layout).some((sessionId) => sessionId === target);
}

/** The remembered layout of a session. A reused empty draft starts without one. */
function readBindingForSession(
  sessionId: string,
  snapshot: DesktopSnapshot | null,
): SplitLayoutNode | null {
  return isForegroundDraftSession(snapshot, sessionId) ? null : readSessionSplitBinding(sessionId);
}

function persistBinding(
  layout: SplitLayoutNode,
  snapshotRef: { readonly current: DesktopSnapshot | null },
): void {
  persistSessionSplitBinding(layout, (sessionId) =>
    isForegroundDraftSession(snapshotRef.current, sessionId),
  );
}

function resolveLayoutForActiveSession(
  activeSessionId: string,

  current: SplitLayoutNode | null,

  rootPaneId: string,

  snapshot: DesktopSnapshot | null,
): SplitLayoutNode {
  if (current && countPanes(current) > 1) {
    // Must first check whether the session is already in the current layout; otherwise clicking the empty-session anchor pane would wrongly collapse it to a single pane because it shows the foreground draft
    if (layoutIncludesSessionId(current, activeSessionId)) {
      return current;
    }

    if (isForegroundDraftSession(snapshot, activeSessionId)) {
      return createSinglePaneLayout(rootPaneId, activeSessionId);
    }
  }

  const binding = readBindingForSession(activeSessionId, snapshot);

  if (binding && countPanes(binding) > 1) {
    return binding;
  }

  if (!current) {
    return createSinglePaneLayout(rootPaneId, activeSessionId);
  }

  if (countPanes(current) === 1) {
    const anchorPaneId = findWorkspaceToolsAnchorPaneId(current);

    return updateLeafSessionId(current, anchorPaneId, activeSessionId);
  }

  return createSinglePaneLayout(rootPaneId, activeSessionId);
}

function computeLayoutDecision(
  current: SplitLayoutNode | null,

  activeSessionId: string,

  snapshot: DesktopSnapshot | null,
): string {
  const binding = readBindingForSession(activeSessionId, snapshot);

  if (!current) {
    return binding ? "restore-binding" : "init-single";
  }

  if (countPanes(current) > 1 && layoutIncludesSessionId(current, activeSessionId)) {
    return "keep-split-in-group";
  }

  if (countPanes(current) > 1) {
    return binding ? "restore-binding" : "collapse-external-nav";
  }

  if (binding) {
    return "restore-binding";
  }

  if (countPanes(current) === 1) {
    return "sync-single-pane";
  }

  return "collapse-single";
}

export function ConversationSplitProvider({
  runtime,

  snapshot,

  conversationAbortShortcutTargetRef = null,
  onMoveBackgroundShortcutTargetChange,

  onEnsureConversationSurface,

  registerBeginSideChat,

  children,
}: {
  runtime: DesktopRuntime;

  snapshot: DesktopSnapshot | null;

  conversationAbortShortcutTargetRef?: ConversationAbortShortcutTargetRef | null;
  onMoveBackgroundShortcutTargetChange?: (target: MoveBackgroundShortcutTarget) => void;

  onEnsureConversationSurface?: () => void;

  registerBeginSideChat?: (handler: (() => void) | null) => void;

  children: ReactNode;
}) {
  const rootPaneIdRef = useRef(createPaneId());

  const activeSessionId = snapshot?.activeSession?.sessionId ?? "";

  const [layout, setLayout] = useState<SplitLayoutNode | null>(null);

  const [focusedPaneId, setFocusedPaneId] = useState<string | null>(null);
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

  const [paneDragActive, setPaneDragActive] = useState(false);
  const [paneDragSourcePaneId, setPaneDragSourcePaneId] = useState<string | null>(null);
  const [paneDropTarget, setPaneDropTargetState] = useState<{
    paneId: string;
    zone: PaneDropZone;
  } | null>(null);

  const [sidebarSessionDragPayload, setSidebarSessionDragPayload] =
    useState<SidebarSessionDragPayload | null>(null);

  const sidebarSessionDragActive = sidebarSessionDragPayload !== null;

  // Each pane unconditionally registers its own composer capability; readers pick by focusedPaneId.
  // No shared single slot, so sibling panes' effect execution order cannot overwrite each other
  // (existing bug where the left pane got cleared to null)
  const paneComposerInsertRegistryRef = useRef(
    new Map<string, FocusedPaneComposerInsertHandlers>(),
  );

  const paneComposerControlsRegistryRef = useRef(new Map<string, FocusedPaneComposerControls>());

  // The messageQuote carried by beginSideChat is stashed here until the new pane registers its composer capability,
  // then flushed into that pane's Composer on registration (the new pane's mount effect is the earliest known ready point)
  const pendingPaneMessageQuotesRef = useRef(new Map<string, MessageQuoteAttachment>());

  // Side Chat pane tracking: register the paneId on creation;
  // when focus enters a side chat pane, record it as the most recent navigation target
  const sideChatPaneIdsRef = useRef(new Set<string>());

  const lastNavigatedSideChatPaneIdRef = useRef<string | null>(null);

  const quoteScrollHandlersRef = useRef(
    new Map<string, { sessionId: string; handler: ConversationQuoteScrollHandler }>(),
  );
  const pendingQuoteScrollRef = useRef<{
    sessionId: string;
    messageId: number;
    behavior: ScrollBehavior;
    nonce: number;
  } | null>(null);
  const quoteScrollNonceRef = useRef(0);

  const registerPaneComposerInsert = useCallback(
    (paneId: string, handlers: FocusedPaneComposerInsertHandlers | null) => {
      if (handlers) {
        paneComposerInsertRegistryRef.current.set(paneId, handlers);
        const pendingQuote = pendingPaneMessageQuotesRef.current.get(paneId);
        if (pendingQuote) {
          pendingPaneMessageQuotesRef.current.delete(paneId);
          handlers.handleMessageQuoteAddToThread(pendingQuote);
        }
      } else {
        paneComposerInsertRegistryRef.current.delete(paneId);
        pendingPaneMessageQuotesRef.current.delete(paneId);
      }
    },
    [],
  );

  const registerPaneComposerControls = useCallback(
    (paneId: string, controls: FocusedPaneComposerControls | null) => {
      if (controls) {
        paneComposerControlsRegistryRef.current.set(paneId, controls);
      } else {
        paneComposerControlsRegistryRef.current.delete(paneId);
      }
    },
    [],
  );

  const setPaneDropTarget = useCallback((target: { paneId: string; zone: PaneDropZone } | null) => {
    setPaneDropTargetState((current) => {
      if (current?.paneId === target?.paneId && current?.zone === target?.zone) {
        return current;
      }
      return target;
    });
  }, []);

  // Clear the target synchronously when the pointer is not over a valid drop zone (dragLeave may misfire when quickly sweeping across the source panel)
  useEffect(() => {
    if (!paneDragActive && !sidebarSessionDragActive) {
      return;
    }
    const sourcePaneId = paneDragSourcePaneId;
    const handleDocumentDragOver = (event: DragEvent) => {
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      if (!(hit instanceof Element)) {
        setPaneDropTarget(null);
        return;
      }
      const zoneEl = hit.closest("[data-pane-drop-zone]");
      if (zoneEl instanceof HTMLElement) {
        const hostEl = zoneEl.closest("[data-pane-drop-host]");
        const hostPaneId = hostEl?.getAttribute("data-pane-drop-host");
        if (hostPaneId && (sidebarSessionDragActive || hostPaneId !== sourcePaneId)) {
          return;
        }
      }
      setPaneDropTarget(null);
    };
    document.addEventListener("dragover", handleDocumentDragOver);
    return () => document.removeEventListener("dragover", handleDocumentDragOver);
  }, [paneDragActive, paneDragSourcePaneId, setPaneDropTarget, sidebarSessionDragActive]);

  const [layoutNavigationPending, setLayoutNavigationPending] = useState(false);

  const visibleSessionIdsSyncedRef = useRef<string>("");

  const layoutRef = useRef<SplitLayoutNode | null>(null);
  const focusedPaneIdRef = useRef<string | null>(null);
  const runtimeRef = useRef(runtime);
  const snapshotRef = useRef(snapshot);
  useLayoutEffect(() => {
    layoutRef.current = layout;
    focusedPaneIdRef.current = focusedPaneId;
    runtimeRef.current = runtime;
    snapshotRef.current = snapshot;
  }, [focusedPaneId, layout, runtime, snapshot]);

  const getFocusedPaneComposerInsert = useCallback((): FocusedPaneComposerInsertHandlers | null => {
    const focused = focusedPaneIdRef.current;
    return focused ? (paneComposerInsertRegistryRef.current.get(focused) ?? null) : null;
  }, []);

  const getFocusedPaneComposerControls = useCallback((): FocusedPaneComposerControls | null => {
    const focused = focusedPaneIdRef.current;
    return focused ? (paneComposerControlsRegistryRef.current.get(focused) ?? null) : null;
  }, []);

  const layoutResolveGenerationRef = useRef(0);

  const layoutNavigationLockRef = useRef(false);

  const dragSourcePaneIdRef = useRef<string | null>(null);

  const duplicateSessionIdsReconcilingRef = useRef(false);

  const legacyLayoutClearedRef = useRef(false);

  const splitRatioResizeActiveRef = useRef(false);

  useEffect(() => {
    if (legacyLayoutClearedRef.current) {
      return;
    }

    legacyLayoutClearedRef.current = true;

    clearConversationSplitLayoutJson();
  }, []);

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
    if (!activeSessionId) {
      return;
    }

    if (layoutNavigationLockRef.current) {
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
    if (!layout || layoutNavigationLockRef.current || layoutNavigationPending) {
      return;
    }

    if (splitRatioResizeActiveRef.current) {
      return;
    }

    if (countPanes(layout) > 1) {
      persistBinding(layout, snapshotRef);

      return;
    }

    const sessionIds = collectPaneSessionIds(layout);

    clearSessionSplitBindings(sessionIds);
  }, [layout, layoutNavigationPending]);

  useEffect(() => {
    if (!layout || !runtime.apiReady || duplicateSessionIdsReconcilingRef.current) {
      return;
    }

    const duplicates = findDuplicateSessionIdLeaves(layout);

    if (duplicates.length === 0) {
      return;
    }

    duplicateSessionIdsReconcilingRef.current = true;

    void (async () => {
      try {
        let nextLayout = layout;

        for (const leaf of duplicates) {
          const response = await runtime.beginSplitPaneSession(leaf.paneId);

          nextLayout = updateLeafSessionId(nextLayout, leaf.paneId, response.sessionId);
        }

        setLayout(nextLayout);

        await syncVisibleSessionIds(nextLayout);
      } finally {
        duplicateSessionIdsReconcilingRef.current = false;
      }
    })();
  }, [layout, runtime, syncVisibleSessionIds]);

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

    [layout, runtime, snapshot?.activeSession?.sessionId],
  );

  // Record the Side Chat pane the user most recently navigated to (including side chats restored from layout)
  useEffect(() => {
    if (!focusedPaneId || !layout) {
      return;
    }
    const leaf = findLeafByPaneId(layout, focusedPaneId);
    if (!leaf) {
      return;
    }
    if (
      sideChatPaneIdsRef.current.has(focusedPaneId) ||
      isSideChatSession(snapshotRef.current, leaf.sessionId)
    ) {
      sideChatPaneIdsRef.current.add(focusedPaneId);
      lastNavigatedSideChatPaneIdRef.current = focusedPaneId;
    }
  }, [focusedPaneId, layout]);

  const splitPane = useCallback(
    async (paneId: string, direction: SplitDirection = "horizontal") => {
      if (!layout || !runtime.apiReady) {
        return;
      }

      const newPaneId = createPaneId();

      const response = await runtime.beginSplitPaneSession(newPaneId, { deferSnapshot: true });

      const newLeaf = createLeafNode(newPaneId, response.sessionId);

      const nextLayout = splitPaneAt(layout, paneId, direction, newLeaf);

      setLayout(nextLayout);

      setFocusedPaneId(newPaneId);

      persistBinding(nextLayout, snapshotRef);

      const sessionIds = collectPaneSessionIds(nextLayout);

      visibleSessionIdsSyncedRef.current = sessionIds.join("\0");

      await runtime.syncSplitPaneSessions(sessionIds, response.sessionId);
    },

    [layout, runtime],
  );

  const beginSideChat = useCallback(
    async (paneId: string, options?: BeginSideChatOptions) => {
      if (!layout || !runtime.apiReady) {
        return;
      }

      const sourceLeaf = findLeafByPaneId(layout, paneId);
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

      if (options?.messageQuote) {
        pendingPaneMessageQuotesRef.current.set(newPaneId, options.messageQuote);
      }

      sideChatPaneIdsRef.current.add(newPaneId);

      const newLeaf = createLeafNode(newPaneId, response.sessionId);
      const nextLayout = splitPaneAt(layout, paneId, "horizontal", newLeaf);
      const sessionIds = collectPaneSessionIds(nextLayout);
      visibleSessionIdsSyncedRef.current = sessionIds.join("\0");
      await runtime.syncSplitPaneSessions(sessionIds, response.sessionId);
      setLayout(nextLayout);
      setFocusedPaneId(newPaneId);
      persistBinding(nextLayout, snapshotRef);
    },
    [layout, runtime, snapshot],
  );

  const addMessageQuoteToSideChat = useCallback(
    async (paneId: string, attachment: MessageQuoteAttachment) => {
      // Reuse the last navigated Side Chat pane that has been left; when already on that pane, create a new one per the original logic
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
    [beginSideChat, focusPane, layout],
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
  }, [beginSideChat, registerBeginSideChat]);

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
  }, [splitPane]);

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

    [focusPane, focusedPaneId, layout, runtime, syncVisibleSessionIds],
  );

  const collapsePaneLayoutById = useCallback(
    async (paneId: string) => {
      if (!layout) {
        return;
      }

      if (countPanes(layout) <= 1) {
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

    [focusPane, focusedPaneId, layout, syncVisibleSessionIds],
  );

  const endSplitLayoutResize = useCallback(() => {
    splitRatioResizeActiveRef.current = false;
  }, []);

  const beginSplitLayoutResize = useCallback(() => {
    splitRatioResizeActiveRef.current = true;
  }, []);

  const persistLayoutBinding = useCallback(() => {
    const current = layoutRef.current;

    if (current && countPanes(current) > 1) {
      persistBinding(current, snapshotRef);
    }
  }, []);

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
    [],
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
    [],
  );

  const [highlightedSplitIds, setHighlightedSplitIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const setSplitResizeHighlight = useCallback((splitIds: Iterable<string> | null) => {
    if (!splitIds) {
      setHighlightedSplitIds(new Set());

      return;
    }

    setHighlightedSplitIds(new Set(splitIds));
  }, []);

  const repositionPaneById = useCallback(
    (sourcePaneId: string, targetPaneId: string, zone: PaneRepositionZone) => {
      setLayout((current) => {
        if (!current) {
          return current;
        }

        const next = repositionPane(current, sourcePaneId, targetPaneId, zone) ?? current;

        if (countPanes(next) > 1) {
          persistBinding(next, snapshotRef);
        }

        return next;
      });
    },

    [],
  );

  const startPaneDrag = useCallback((paneId: string) => {
    const current = layoutRef.current;

    if (!current || countPanes(current) <= 1) {
      return;
    }

    dragSourcePaneIdRef.current = paneId;

    setPaneDragSourcePaneId(paneId);

    setPaneDragActive(true);
  }, []);

  const clearPaneDrag = useCallback(() => {
    dragSourcePaneIdRef.current = null;

    setPaneDragSourcePaneId(null);

    setPaneDropTarget(null);

    setPaneDragActive(false);
  }, [setPaneDropTarget]);

  const completePaneDrop = useCallback(
    (targetPaneId: string, zone: PaneDropZone) => {
      const sourcePaneId = dragSourcePaneIdRef.current;

      dragSourcePaneIdRef.current = null;

      setPaneDragSourcePaneId(null);

      setPaneDropTarget(null);

      setPaneDragActive(false);

      if (!sourcePaneId) {
        return;
      }

      if (zone === "swap") {
        setLayout((current) => {
          if (!current) {
            return current;
          }

          const next = swapAdjacentPanes(current, sourcePaneId, targetPaneId);

          if (countPanes(next) > 1) {
            persistBinding(next, snapshotRef);
          }

          return next;
        });

        return;
      }

      repositionPaneById(sourcePaneId, targetPaneId, zone);
    },

    [repositionPaneById, setPaneDropTarget],
  );

  const startSidebarSessionDrag = useCallback((payload: SidebarSessionDragPayload) => {
    setSidebarSessionDragPayload(payload);
  }, []);

  const clearSidebarSessionDrag = useCallback(() => {
    setSidebarSessionDragPayload(null);
    setPaneDropTarget(null);
  }, [setPaneDropTarget]);

  const flushPendingQuoteScroll = useCallback((paneId: string, sessionId: string) => {
    const pending = pendingQuoteScrollRef.current;
    if (!pending) {
      return;
    }
    if (pending.sessionId !== sessionId) {
      return;
    }
    const registered = quoteScrollHandlersRef.current.get(paneId);
    if (!registered) {
      return;
    }
    pendingQuoteScrollRef.current = null;
    registered.handler({
      messageId: pending.messageId,
      behavior: pending.behavior,
      nonce: pending.nonce,
    });
  }, []);

  const registerQuoteScrollHandler = useCallback(
    (paneId: string, sessionId: string, handler: ConversationQuoteScrollHandler | null) => {
      if (!handler) {
        quoteScrollHandlersRef.current.delete(paneId);
        return;
      }
      quoteScrollHandlersRef.current.set(paneId, { sessionId, handler });
      flushPendingQuoteScroll(paneId, sessionId);
    },
    [flushPendingQuoteScroll],
  );

  const requestQuoteScroll = useCallback(
    (input: { sessionId: string; messageId: number; behavior: ScrollBehavior }) => {
      const nonce = quoteScrollNonceRef.current + 1;
      quoteScrollNonceRef.current = nonce;
      pendingQuoteScrollRef.current = { ...input, nonce };
      const leaf = layoutRef.current
        ? findLeafBySessionId(layoutRef.current, input.sessionId)
        : undefined;
      if (!leaf) {
        return;
      }
      flushPendingQuoteScroll(leaf.paneId, leaf.sessionId);
    },
    [flushPendingQuoteScroll],
  );

  const openStoredSessionInSplitPane = useCallback(
    async (
      anchorPaneId: string,
      sessionId: string,
      placement: SplitDirection | PaneRepositionZone = "horizontal",
      options?: { asSideChat?: boolean },
    ): Promise<string | null> => {
      const layoutBefore = layoutRef.current;
      if (!layoutBefore || !runtime.apiReady) {
        return null;
      }
      if (!findLeafByPaneId(layoutBefore, anchorPaneId)) {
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
        const newLeaf = createLeafNode(newPaneId, sessionId);
        const nextLayout =
          placement === "horizontal" || placement === "vertical"
            ? splitPaneAt(layoutForSplit, anchorPaneId, placement, newLeaf)
            : splitPaneAtZone(layoutForSplit, anchorPaneId, placement, newLeaf);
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
    [focusPane, onEnsureConversationSurface, runtime],
  );

  const completeSidebarSessionDrop = useCallback(
    async (targetPaneId: string, zone: PaneRepositionZone) => {
      const payload = sidebarSessionDragPayload;
      clearSidebarSessionDrag();
      const layoutBeforeDrop = layoutRef.current;
      if (!payload || !layoutBeforeDrop || !runtime.apiReady) {
        return;
      }

      if (!findLeafByPaneId(layoutBeforeDrop, targetPaneId)) {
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

        const newLeaf = createLeafNode(newPaneId, newSessionId);
        const nextLayout = splitPaneAtZone(layoutForSplit, targetPaneId, zone, newLeaf);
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
      onEnsureConversationSurface,
      openStoredSessionInSplitPane,
      runtime,
      sidebarSessionDragPayload,
      snapshot?.workspaceBinding,
      snapshot?.workspaceRoot,
    ],
  );

  const paneCount = layout ? countPanes(layout) : 0;
  useDarwinConversationSplitChrome(paneCount);

  const isSideChatPane = useCallback((paneId: string) => {
    return sideChatPaneIdsRef.current.has(paneId);
  }, []);

  const value = useMemo<ConversationSplitContextValue>(
    () => ({
      layout,

      focusedPaneId,

      anchorPaneId: layout ? findWorkspaceToolsAnchorPaneId(layout) : null,

      threadSidebarAnchorPaneId: layout ? findThreadSidebarAnchorPaneId(layout) : null,

      paneCount,

      focusPane,

      splitPane,

      beginSideChat,

      addMessageQuoteToSideChat,

      isSideChatPane,

      closePaneById,

      collapsePaneLayoutById,

      updateRatio,

      updateRatios,

      persistLayoutBinding,

      beginSplitLayoutResize,

      endSplitLayoutResize,

      highlightedSplitIds,

      setSplitResizeHighlight,

      repositionPaneById,

      startPaneDrag,

      clearPaneDrag,

      completePaneDrop,

      paneDragActive,

      paneDragSourcePaneId,

      paneDropTarget,

      setPaneDropTarget,

      sidebarSessionDragActive,

      sidebarSessionDragPayload,

      startSidebarSessionDrag,

      clearSidebarSessionDrag,

      completeSidebarSessionDrop,

      openStoredSessionInSplitPane,

      registerQuoteScrollHandler,

      requestQuoteScroll,

      layoutNavigationPending,

      registerPaneComposerInsert,

      registerPaneComposerControls,

      getFocusedPaneComposerInsert,

      getFocusedPaneComposerControls,

      conversationAbortShortcutTargetRef,

      moveBackgroundShortcutTarget,
    }),

    [
      clearPaneDrag,

      clearSidebarSessionDrag,

      closePaneById,

      collapsePaneLayoutById,

      completePaneDrop,

      completeSidebarSessionDrop,

      openStoredSessionInSplitPane,

      registerQuoteScrollHandler,

      requestQuoteScroll,

      focusPane,

      focusedPaneId,

      layout,

      layoutNavigationPending,

      paneDragActive,

      paneDragSourcePaneId,

      paneDropTarget,

      sidebarSessionDragActive,

      sidebarSessionDragPayload,

      repositionPaneById,

      setPaneDropTarget,

      splitPane,

      beginSideChat,

      addMessageQuoteToSideChat,

      isSideChatPane,

      startPaneDrag,

      startSidebarSessionDrag,

      updateRatio,

      updateRatios,

      persistLayoutBinding,

      beginSplitLayoutResize,

      endSplitLayoutResize,

      highlightedSplitIds,

      setSplitResizeHighlight,

      moveBackgroundShortcutTarget,

      paneCount,

      registerPaneComposerInsert,

      registerPaneComposerControls,

      getFocusedPaneComposerInsert,

      getFocusedPaneComposerControls,

      conversationAbortShortcutTargetRef,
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
