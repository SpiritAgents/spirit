import type { ReactNode } from "react";
import type { MessageQuoteAttachment } from "@spiritagent/ui/composer";
import type { AtReferenceSessionCandidate } from "@/lib/composer-session-candidates";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { ConversationAbortShortcutTargetRef } from "@/lib/conversation-abort-shortcut";
import type {
  PaneDropZone,
  PaneRepositionZone,
  SplitDirection,
  SplitLayoutNode,
} from "@/lib/conversation-split-layout";
import type { FocusedPaneComposerControls } from "@/lib/focused-pane-composer-controls";
import type { FocusedPaneComposerInsertHandlers } from "@/lib/focused-pane-composer-insert";
import type { MoveBackgroundShortcutTarget } from "@/lib/move-background-shortcut";
import type { DesktopSnapshot } from "@spiritagent/api/types";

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

export type ConversationSplitContextValue = {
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
  highlightedSplitIds: ReadonlySet<string>;
  setSplitResizeHighlight: (splitIds: Iterable<string> | null) => void;
  startPaneDrag: (paneId: string) => void;
  clearPaneDrag: () => void;
  completePaneDrop: (targetPaneId: string, zone: PaneDropZone) => void;
  paneDragActive: boolean;
  paneDragSourcePaneId: string | null;
  paneDropTarget: { paneId: string; zone: PaneDropZone } | null;
  setPaneDropTarget: (target: { paneId: string; zone: PaneDropZone } | null) => void;
  sidebarSessionDragActive: boolean;
  draggedSessionReference: AtReferenceSessionCandidate | null;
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

export type ConversationSplitProviderProps = {
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  conversationAbortShortcutTargetRef?: ConversationAbortShortcutTargetRef | null;
  onMoveBackgroundShortcutTargetChange?: (target: MoveBackgroundShortcutTarget) => void;
  onEnsureConversationSurface?: () => void;
  registerBeginSideChat?: (handler: (() => void) | null) => void;
  children: ReactNode;
};
