import { useCallback, useEffect, useRef, type MutableRefObject } from "react";
import type { MessageQuoteAttachment } from "@spiritagent/ui/composer";
import {
  findLeafByPaneId,
  findLeafBySessionId,
  type SplitLayoutNode,
} from "@/lib/conversation-split-layout";
import type { FocusedPaneComposerControls } from "@/lib/focused-pane-composer-controls";
import type { FocusedPaneComposerInsertHandlers } from "@/lib/focused-pane-composer-insert";
import { isSideChatSession } from "@/lib/pane-desktop-snapshot";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import type { ConversationQuoteScrollHandler } from "./types";

export interface UseSplitPaneRegistriesOptions {
  layout: SplitLayoutNode | null;
  layoutRef: MutableRefObject<SplitLayoutNode | null>;
  focusedPaneId: string | null;
  focusedPaneIdRef: MutableRefObject<string | null>;
  snapshot: DesktopSnapshot | null;
}

export function useSplitPaneRegistries({
  layout,
  layoutRef,
  focusedPaneId,
  focusedPaneIdRef,
  snapshot,
}: UseSplitPaneRegistriesOptions) {
  // Each pane unconditionally registers its own composer capability; readers pick by focusedPaneId.
  // No shared single slot, so sibling panes' effect execution order cannot overwrite each other.
  const paneComposerInsertRegistryRef = useRef(
    new Map<string, FocusedPaneComposerInsertHandlers>(),
  );
  const paneComposerControlsRegistryRef = useRef(new Map<string, FocusedPaneComposerControls>());

  // The messageQuote carried by beginSideChat is stashed here until the new pane registers its composer capability,
  // then flushed into that pane's Composer on registration (the new pane's mount effect is the earliest known ready point).
  const pendingPaneMessageQuotesRef = useRef(new Map<string, MessageQuoteAttachment>());

  // Side Chat pane tracking: register the paneId on creation;
  // when focus enters a side chat pane, record it as the most recent navigation target.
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

  const getFocusedPaneComposerInsert = useCallback((): FocusedPaneComposerInsertHandlers | null => {
    const focused = focusedPaneIdRef.current;
    return focused ? (paneComposerInsertRegistryRef.current.get(focused) ?? null) : null;
  }, [focusedPaneIdRef]);

  const getFocusedPaneComposerControls = useCallback((): FocusedPaneComposerControls | null => {
    const focused = focusedPaneIdRef.current;
    return focused ? (paneComposerControlsRegistryRef.current.get(focused) ?? null) : null;
  }, [focusedPaneIdRef]);

  const flushPendingQuoteScroll = useCallback((paneId: string, sessionId: string) => {
    const pending = pendingQuoteScrollRef.current;
    if (!pending || pending.sessionId !== sessionId) {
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
    [flushPendingQuoteScroll, layoutRef],
  );

  const focusedLeaf = focusedPaneId && layout ? findLeafByPaneId(layout, focusedPaneId) : undefined;
  const hasFocusedLeaf = focusedLeaf !== undefined;
  const isFocusedSideChatSession = focusedLeaf
    ? isSideChatSession(snapshot, focusedLeaf.sessionId)
    : false;

  // Record the Side Chat pane the user most recently navigated to (including side chats restored from layout).
  useEffect(() => {
    if (!focusedPaneId || !hasFocusedLeaf) {
      return;
    }
    if (sideChatPaneIdsRef.current.has(focusedPaneId) || isFocusedSideChatSession) {
      sideChatPaneIdsRef.current.add(focusedPaneId);
      lastNavigatedSideChatPaneIdRef.current = focusedPaneId;
    }
  }, [focusedPaneId, hasFocusedLeaf, isFocusedSideChatSession]);

  const isSideChatPane = useCallback((paneId: string) => {
    return sideChatPaneIdsRef.current.has(paneId);
  }, []);

  return {
    paneComposerInsertRegistryRef,
    pendingPaneMessageQuotesRef,
    sideChatPaneIdsRef,
    lastNavigatedSideChatPaneIdRef,
    registerPaneComposerInsert,
    registerPaneComposerControls,
    getFocusedPaneComposerInsert,
    getFocusedPaneComposerControls,
    registerQuoteScrollHandler,
    requestQuoteScroll,
    isSideChatPane,
  };
}
