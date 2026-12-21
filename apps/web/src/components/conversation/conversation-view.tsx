import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ClipboardEvent as ReactClipboardEvent,
  CSSProperties,
  DragEvent as ReactDragEvent,
  ComponentRef,
  KeyboardEvent as ReactKeyboardEvent,
  RefCallback,
  RefObject,
} from "react";
import { useTranslation } from "react-i18next";

import { ComposerDock } from "@/components/conversation/composer-dock";
import { BranchCheckoutDialog } from "@/components/branch-checkout-dialog";
import { McpAppPaneProvider } from "@/components/mcp-app/mcp-app-pane-host";
import {
  LazyChunkErrorBoundary,
  LazyMountSentinel,
  createRetryableLazy,
} from "@/components/lazy-chunk-error-boundary";
import { MessageQuoteActionsProvider } from "@/components/message-quote-actions-context";
import { ConversationNavPlaceholder } from "@/components/conversation/conversation-nav-placeholder";
import { ConversationMessageSelectionMenu } from "@/components/conversation/conversation-message-selection-menu";
import { DesktopLayoutChromeBar } from "@/components/layout/desktop-layout-chrome-bar";
import { sessionGitTooltipItemFromChromeSession } from "@/components/session-list-git-tooltip";
import { Button } from "@spiritagent/ui/button";
import { Switch } from "@spiritagent/ui/switch";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import {
  emptySegments,
  segmentsToPlainText,
  syncSegmentsFromExternalValue,
  type ComposerRichInputHandle,
  type BrowserElementAttachment,
} from "@spiritagent/ui/composer";
import { CONVERSATION_GUTTER_X, CONVERSATION_MAX_W } from "@/lib/conversation-layout-constants";
import {
  desktopTranslucencyTintClass,
  desktopTranslucencyTintInnerClass,
} from "@/lib/desktop-translucency-surface";
import type { EditorFileTarget } from "@/lib/workspace-editor-navigation";
import { scrollAreaViewport } from "@/lib/scroll-area-viewport";
import type { ActiveWorkspaceFileReferenceQuery } from "@spiritagent/ui/composer";
import type { MessageQuoteAttachment } from "@spiritagent/ui/composer";
import type { ActiveSkillSlashQuery, SkillSlashSuggestion } from "@spiritagent/ui/composer";
import type { ComposerLocalFileAttachmentView } from "@spiritagent/ui/composer";
import { cn } from "@spiritagent/ui/cn";
import { useWorkspaceToolsChromeFullScreen } from "@/contexts/workspace-tools-chrome-context";
import type {
  ConversationMessageSnapshot,
  DesktopSnapshot,
  MessageRewindDraftState,
  ToolBlockSnapshot,
} from "@spiritagent/api/types";
import type { ApprovalPreviewDemoEntry } from "@/lib/approval-preview-demo";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { useConversationSendTopScroll } from "@/hooks/useConversationSendTopScroll";
import { useConversationSessionScrollTail } from "@/hooks/useConversationSessionScrollTail";
import { useConversationStreamScrollTail } from "@/hooks/useConversationStreamScrollTail";
import type { ConversationRenderItem } from "@/lib/conversation-process-groups";
import type { TurnContinuePresentation } from "@/lib/conversation-continue-ui";
import type { PendingAssistantAux } from "@spiritagent/api/types";
import { useConversationSplit } from "@/contexts/conversation-split-context";
import {
  PANE_DROP_ZONE_ORDER,
  effectiveRepositionZone,
  paneDropZoneGridCellClass,
  paneDropZoneGridLayoutClass,
  visiblePaneDropZonesForDrag,
  visiblePaneDropZonesForSidebarSessionDrag,
} from "@/lib/conversation-pane-drop-preview";
import type { PaneDropZone } from "@/lib/conversation-split-layout";
import type { PaneContentStatus } from "@/lib/conversation-navigation-pending";

const lazyConversationList = createRetryableLazy(() =>
  import("@/components/conversation/conversation-list").then((mod) => ({
    default: mod.ConversationList,
  })),
);
const lazyApprovalPreviewDemoGallery = createRetryableLazy(() =>
  import("@/components/conversation/approval-preview-demo-gallery").then((mod) => ({
    default: mod.ApprovalPreviewDemoGallery,
  })),
);
const lazyToolCardPreviewDemoGallery = createRetryableLazy(() =>
  import("@/components/conversation/tool-card-preview-demo-gallery").then((mod) => ({
    default: mod.ToolCardPreviewDemoGallery,
  })),
);
const LazyConversationList = lazyConversationList.Component;
const LazyApprovalPreviewDemoGallery = lazyApprovalPreviewDemoGallery.Component;
const LazyToolCardPreviewDemoGallery = lazyToolCardPreviewDemoGallery.Component;

export type ConversationListSectionProps = {
  messages: readonly ConversationMessageSnapshot[];
  conversationRenderItems: readonly ConversationRenderItem[];
  executeChildTools: ReadonlyMap<string, readonly ToolBlockSnapshot[]>;
  sessionId: string;
  conversationListScopeKey: string;
  conversationListRemountEpoch: number;
  conversationPendingAuxState: PendingAssistantAux | undefined;
  processGroupManualOpen: Record<string, boolean>;
  processGroupManualOpenKey: (groupId: string) => string;
  onProcessGroupManualOpenChange: (groupId: string, open: boolean) => void;
  shouldPlayProcessSealAnimation: (groupId: string) => boolean;
  runtime: DesktopRuntime;
  turnContinue: TurnContinuePresentation | undefined;
  activeSessionReadOnly: boolean;
  continueBusy: boolean;
  rewindDraft: MessageRewindDraftState | null;
  onRewindDraftChange: (
    updater: (current: MessageRewindDraftState | null) => MessageRewindDraftState | null,
  ) => void;
  messageRewindComposerEnabled: boolean;
  rewindRichInputRef: RefObject<ComposerRichInputHandle | null>;
  models: DesktopSnapshot["config"]["models"];
  onOpenSubagentViewer: ((toolCallId: string) => void) | undefined;
  onOpenReadFile: ((target: EditorFileTarget) => void) | undefined;
  onStartMessageRewind: (message: ConversationMessageSnapshot, listIndex: number) => void;
  onForkMessage: (message: ConversationMessageSnapshot, listIndex: number) => void;
  onSubmitMessageRewind: () => void;
  onRewindRemoveLocalFileAttachment: (path: string) => void;
  onRewindPickLocalFile: () => void;
  onRewindPaste: (event: ReactClipboardEvent<HTMLTextAreaElement>) => void;
  onRewindDragOver: (event: ReactDragEvent<HTMLElement>) => void;
  onRewindDrop: (event: ReactDragEvent<HTMLElement>) => void;
};

export type ComposerDockSectionProps = {
  composerDockRef: RefCallback<HTMLDivElement | null>;
  doodleText: string;
  showWorkspaceBindingControls: boolean;
  paneSessionId?: string;
  useIsolatedPaneWorkspace?: boolean;
  composerSegments: readonly import("@spiritagent/ui/composer").RichSegment[];
  onComposerSegmentsChange: (segments: import("@spiritagent/ui/composer").RichSegment[]) => void;
  composerLocalFileAttachments: ComposerLocalFileAttachmentView[];
  onComposerLocalFileAttachmentsChange: (attachments: ComposerLocalFileAttachmentView[]) => void;
  commitBusy: boolean;
  rewindWarnings: NonNullable<DesktopSnapshot["conversation"]["rewindWarnings"]>;
  showPendingApprovalInComposer: boolean;
  pendingApproval: DesktopSnapshot["conversation"]["pendingToolApproval"];
  showPendingQuestionsInComposer: boolean;
  pendingQuestions: DesktopSnapshot["conversation"]["pendingQuestions"];
  questionDrafts?: Record<string, import("@/hooks/useDesktopRuntime").QuestionDraft>;
  onUpdateQuestionDraft?: (
    questionId: string,
    updater: (
      draft: import("@/hooks/useDesktopRuntime").QuestionDraft,
    ) => import("@/hooks/useDesktopRuntime").QuestionDraft,
  ) => void;
  onSubmitQuestions?: () => void;
  onSkipQuestions?: () => void;
  fileReferenceSelectedIndex: number;
  onFileReferenceSelectedIndexChange: (index: number) => void;
  fileReferenceMenuView: import("@/lib/composer-at-reference-demo").AtReferenceMenuView;
  atReferenceMenuItems: import("@/lib/composer-at-reference-demo").AtReferenceMenuItem[];
  onApplyFileReferenceSuggestion: (path: string) => void;
  onApplySessionReferenceSuggestion: (session: {
    path: string;
    title: string;
    sessionId?: string;
  }) => void;
  onOpenAtReferenceSessions: () => void;
  onBackAtReferenceMenu: () => void;
  onDismissFileReferenceSuggestions: () => void;
  activeFileReferenceQuery: ActiveWorkspaceFileReferenceQuery | undefined;
  slashQuery: ActiveSkillSlashQuery | undefined;
  slashSuggestions: SkillSlashSuggestion[];
  slashSelectedIndex: number;
  onSlashSelectedIndexChange: (index: number) => void;
  onApplySlashSuggestionItem: (suggestion: SkillSlashSuggestion) => void;
  onDismissSlashSuggestions: () => void;
  composerCursorCodeUnits: number;
  composerPlaceholder: string;
  composerCanSend: boolean;
  composerHasPayload: boolean;
  composerBusy: boolean;
  conversationInterruptible: boolean;
  composerBrowserElementAttachments: BrowserElementAttachment[];
  onComposerBrowserElementAttachmentsChange: (attachments: BrowserElementAttachment[]) => void;
  onSubmitComposerMessage: () => void;
  composerRichInputRef: RefObject<ComposerRichInputHandle | null>;
  onMessageQuoteAddToThread: (attachment: MessageQuoteAttachment) => void;
  onComposerKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
  onComposerCursorCodeUnitsChange: (selectionStart: number) => void;
  onInsertMentionTrigger: () => void;
  onPickLocalFileFromPalette: () => void;
  onInsertCommandTriggerFromPalette: () => void;
  onRemoveLocalFileAttachment: (path: string) => void;
  onComposerPaste: (event: ReactClipboardEvent<HTMLTextAreaElement>) => void;
  onComposerDragOver: (event: ReactDragEvent<HTMLElement>) => void;
  onComposerDrop: (event: ReactDragEvent<HTMLElement>) => void;
  onOpenGitTab: () => void;
  onScrollOccludeMaskStyleChange?: (style: CSSProperties | undefined) => void;
};

export type BranchCheckoutSectionProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  branchCheckoutBlockedByChanges: boolean;
  commitBusy: boolean;
  onConfirmCheckout: () => void;
  onDiscardAndCheckout: () => void;
};

export type ConversationViewProps = {
  useTranslucency: boolean;
  isEmptySession: boolean;
  paneContentStatus: PaneContentStatus;
  snapshot: DesktopSnapshot | null;
  subagentViewActive: boolean;
  onExitSubagentViewer: (() => void) | undefined;
  onNewThread: (() => void) | undefined;
  newThreadBusy: boolean;
  compactionDemoActive: boolean;
  onCompactionDemoStop: () => void;
  longConversationListDemoActive: boolean;
  onLongConversationListDemoStop: () => void;
  longConversationListDemoStats: {
    turnCount: number;
    messageCount: number;
    toolCount: number;
  } | null;
  approvalPreviewDemoActive: boolean;
  onApprovalPreviewDemoStop: () => void;
  approvalPreviewDemoApprovals: readonly ApprovalPreviewDemoEntry[];
  toolCardPreviewDemoActive: boolean;
  onToolCardPreviewDemoStop: () => void;
  toolCardPreviewDemoTools: readonly ToolBlockSnapshot[];
  rewindDraft: MessageRewindDraftState | null;
  onRewindDraftClear: () => void;
  conversationScrollBedPaddingPx: number;
  conversationScrollOccludeMaskStyle?: CSSProperties;
  list: ConversationListSectionProps;
  composerDock: ComposerDockSectionProps;
  branchCheckout?: BranchCheckoutSectionProps;
  showComposerDock?: boolean;
  showThreadSidebarToggle?: boolean;
  showWorkspaceToggle?: boolean;
  showSplitMenu?: boolean;
  showSideChat?: boolean;
  sessionTitleSuffix?: string | null;
  showClosePane?: boolean;
  onSideChat?: () => void;
  onSplit?: () => void;
  onSplitVertical?: () => void;
  onClosePane?: () => void;
  showDeleteSession?: boolean;
  deleteSessionId?: string | null;
  deleteSessionDisplayName?: string | null;
  deleteSessionBusy?: boolean;
  conversationBusy?: boolean;
  onDeleteSession?: (sessionId: string) => void | Promise<void>;
  onDeleteSessionOverlayClosed?: () => void | Promise<void>;
  showRenameSession?: boolean;
  renameSessionId?: string | null;
  renameSessionDisplayName?: string | null;
  renameSessionBusy?: boolean;
  onRenameSession?: (sessionId: string, displayName: string) => void | Promise<void>;
  sessionPinned?: boolean;
  onTogglePinSession?: (sessionId: string, pinned: boolean) => void | Promise<void>;
  paneId?: string;
  onPaneFocus?: () => void;
  onPaneKeyDown?: (event: ReactKeyboardEvent<HTMLElement>) => void;
  onPaneDragStart?: (paneId: string) => void;
  onPaneDragEnter?: (
    paneId: string,
    zone: import("@/lib/conversation-split-layout").PaneRepositionZone,
  ) => void;
  onPaneDragLeave?: () => void;
  onPaneDrop?: (paneId: string, zone: PaneDropZone) => void;
  onSidebarSessionDrop?: (
    paneId: string,
    zone: import("@/lib/conversation-split-layout").PaneRepositionZone,
  ) => void;
  paneDropOverlayActive?: boolean;
  paneDragSourcePaneId?: string | null;
  sidebarSessionDragActive?: boolean;
  onOpenMcpAppExternalUrl?: (url: string) => Promise<void>;
};

export function ConversationView({
  useTranslucency,
  isEmptySession,
  paneContentStatus,
  snapshot,
  subagentViewActive,
  onExitSubagentViewer,
  onNewThread,
  newThreadBusy,
  compactionDemoActive,
  onCompactionDemoStop,
  longConversationListDemoActive,
  onLongConversationListDemoStop,
  longConversationListDemoStats,
  approvalPreviewDemoActive,
  onApprovalPreviewDemoStop,
  approvalPreviewDemoApprovals,
  toolCardPreviewDemoActive,
  onToolCardPreviewDemoStop,
  toolCardPreviewDemoTools,
  rewindDraft,
  onRewindDraftClear,
  conversationScrollBedPaddingPx,
  conversationScrollOccludeMaskStyle,
  list,
  composerDock,
  branchCheckout,
  showComposerDock = true,
  showThreadSidebarToggle = true,
  showWorkspaceToggle = true,
  showSplitMenu = false,
  showSideChat = false,
  sessionTitleSuffix,
  showClosePane = false,
  onSideChat,
  onSplit,
  onSplitVertical,
  onClosePane,
  showDeleteSession = false,
  deleteSessionId,
  deleteSessionDisplayName,
  deleteSessionBusy = false,
  conversationBusy = false,
  onDeleteSession,
  onDeleteSessionOverlayClosed,
  showRenameSession = false,
  renameSessionId,
  renameSessionDisplayName,
  renameSessionBusy = false,
  onRenameSession,
  sessionPinned = false,
  onTogglePinSession,
  paneId,
  onPaneFocus,
  onPaneKeyDown,
  onPaneDragStart,
  onPaneDragEnter,
  onPaneDragLeave,
  onPaneDrop,
  onSidebarSessionDrop,
  paneDropOverlayActive = false,
  paneDragSourcePaneId = null,
  sidebarSessionDragActive = false,
  onOpenMcpAppExternalUrl,
}: ConversationViewProps) {
  const { t } = useTranslation();
  const split = useConversationSplit();
  const workspaceToolsFullScreen = useWorkspaceToolsChromeFullScreen();
  const conversationScrollAreaRef = useRef<ComponentRef<typeof ScrollArea>>(null);
  const conversationScrollBodyRef = useRef<HTMLDivElement | null>(null);
  const conversationSendSpacerRef = useRef<HTMLDivElement | null>(null);
  const {
    composerRichInputRef,
    composerDockRef,
    onComposerSegmentsChange,
    onMessageQuoteAddToThread: composerOnMessageQuoteAddToThread,
  } = composerDock;
  const composerSegmentsRef = useRef(composerDock.composerSegments);
  useLayoutEffect(() => {
    composerSegmentsRef.current = composerDock.composerSegments;
  }, [composerDock.composerSegments]);
  const getCurrentComposerText = useCallback(() => {
    const richInput = composerRichInputRef.current;
    const currentSegments = richInput ? richInput.getSegments() : [...composerSegmentsRef.current];
    return segmentsToPlainText(currentSegments);
  }, [composerRichInputRef]);
  const handleReplaceComposerText = useCallback(
    (text: string) => {
      const nextSegments = syncSegmentsFromExternalValue(emptySegments(), text);
      const richInput = composerRichInputRef.current;
      if (richInput) {
        richInput.setSegments(nextSegments);
      } else {
        onComposerSegmentsChange(nextSegments);
      }
    },
    [composerRichInputRef, onComposerSegmentsChange],
  );
  const handleAppendComposerText = useCallback(
    (text: string) => {
      const richInput = composerRichInputRef.current;
      const currentSegments = richInput
        ? richInput.getSegments()
        : [...composerSegmentsRef.current];
      const currentPlain = segmentsToPlainText(currentSegments).trimEnd();
      const nextPlain = currentPlain ? `${currentPlain}\n\n${text}` : text;
      const nextSegments = syncSegmentsFromExternalValue(currentSegments, nextPlain);
      if (richInput) {
        richInput.setSegments(nextSegments);
      } else {
        onComposerSegmentsChange(nextSegments);
      }
    },
    [composerRichInputRef, onComposerSegmentsChange],
  );
  const handleFocusComposer = useCallback(() => {
    composerRichInputRef.current?.focusAtEnd();
  }, [composerRichInputRef]);
  const handleFallbackOpenMcpAppExternalUrl = useCallback(
    async (url: string) => {
      if (onOpenMcpAppExternalUrl) {
        await onOpenMcpAppExternalUrl(url);
        return;
      }
      const handled = await list.runtime.openExtensionLink({ url });
      if (!handled && typeof window !== "undefined") {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    },
    [list.runtime, onOpenMcpAppExternalUrl],
  );
  const getConversationScrollElement = useCallback(
    () => scrollAreaViewport(conversationScrollAreaRef.current),
    [],
  );
  const { addMessageQuoteToSideChat, registerQuoteScrollHandler } = split;
  const handleMessageQuoteAddToSideChat = useCallback(
    (attachment: MessageQuoteAttachment) => {
      if (!paneId) {
        return;
      }
      void addMessageQuoteToSideChat(paneId, attachment);
    },
    [addMessageQuoteToSideChat, paneId],
  );
  const quoteSessionId = composerDock.paneSessionId ?? snapshot?.activeSession?.sessionId;
  const quoteOrigin =
    (paneId && split.isSideChatPane(paneId)) || snapshot?.activeSession?.sideChat === true
      ? ("side-chat" as const)
      : ("session" as const);
  const navPlaceholderActive = paneContentStatus === "pending-placeholder";
  const conversationMessagesVisible =
    (!isEmptySession || subagentViewActive) && !navPlaceholderActive && !approvalPreviewDemoActive;
  // translucency: ScrollArea stays full height; the shape mask clips to the input/Changes/TODO
  // outline (the top rounded-corner gap is preserved).
  // In Rewind mode the mask is disabled: mask-image would make the viewport form a new stacking
  // context, so the rewind composer inside the viewport (z-40) could not escape to compete with
  // the fixed rewind overlay (z-30).
  const conversationScrollViewportStyle =
    useTranslucency && conversationMessagesVisible && !rewindDraft
      ? conversationScrollOccludeMaskStyle
      : undefined;
  const sessionTitleVisible = !isEmptySession && !navPlaceholderActive;
  const sessionTooltip =
    sessionTitleVisible && snapshot?.activeSession
      ? sessionGitTooltipItemFromChromeSession({
          sessionId: snapshot.activeSession.sessionId,
          gitBranch: snapshot.git?.branch,
          workspaceRoot: snapshot.workspaceRoot,
        })
      : null;

  const [conversationListCommitted, setConversationListCommitted] = useState(false);
  const [conversationListRetryEpoch, setConversationListRetryEpoch] = useState(0);
  const [conversationListError, setConversationListError] = useState(false);
  const handleRetryConversationListChunk = useCallback(() => {
    lazyConversationList.reset();
    setConversationListError(false);
    setConversationListRetryEpoch((epoch) => epoch + 1);
  }, []);
  const [demoGalleryRetryEpoch, setDemoGalleryRetryEpoch] = useState(0);
  const handleRetryDemoGalleryChunk = useCallback(() => {
    lazyApprovalPreviewDemoGallery.reset();
    lazyToolCardPreviewDemoGallery.reset();
    setDemoGalleryRetryEpoch((epoch) => epoch + 1);
  }, []);

  const conversationContentKey = `${list.sessionId || "__no-session__"}:${list.conversationListScopeKey}:e${list.conversationListRemountEpoch}`;
  const conversationListVisible = conversationMessagesVisible && !toolCardPreviewDemoActive;
  const conversationListMounted = conversationListVisible && conversationListCommitted;
  const sendTopScrollEnabled =
    conversationListMounted &&
    !subagentViewActive &&
    !compactionDemoActive &&
    !longConversationListDemoActive &&
    !approvalPreviewDemoActive &&
    !toolCardPreviewDemoActive;

  const { listSettling } = useConversationSessionScrollTail({
    scrollAreaRef: conversationScrollAreaRef,
    contentKey: conversationContentKey,
    enabled: conversationListMounted,
    streaming: snapshot?.conversation.isBusy === true,
  });

  const enterSendTopTurnRef = useRef<(() => void) | null>(null);
  const releaseTailFollowRef = useRef<(() => void) | null>(null);
  const syncScrollToBottomVisibilityRef = useRef<(() => void) | null>(null);

  const {
    sendTopTriggerNonce,
    registerAnchorResolver: registerSendTopAnchorResolver,
    syncSendTopLayout,
    cancelSendTop,
    isSendTopBlockingTail,
  } = useConversationSendTopScroll({
    scrollAreaRef: conversationScrollAreaRef,
    spacerRef: conversationSendSpacerRef,
    messages: list.messages,
    conversationRenderItems: list.conversationRenderItems,
    contentKey: conversationContentKey,
    bedPaddingPx: conversationScrollBedPaddingPx,
    isBusy: snapshot?.conversation.isBusy === true,
    enabled: sendTopScrollEnabled,
    onActivateSendTopTurn: useCallback(() => {
      enterSendTopTurnRef.current?.();
    }, []),
    onInterruptAnimation: useCallback(() => {
      releaseTailFollowRef.current?.();
    }, []),
    onStateChange: useCallback(() => {
      syncScrollToBottomVisibilityRef.current?.();
    }, []),
  });

  const {
    pinScrollToTail,
    showScrollToBottom,
    releaseTailFollow,
    enterSendTopTurn,
    syncScrollToBottomVisibility,
  } = useConversationStreamScrollTail({
    scrollAreaRef: conversationScrollAreaRef,
    messages: list.messages,
    pendingAuxState: list.conversationPendingAuxState,
    isBusy: snapshot?.conversation.isBusy === true,
    scrollBedPaddingPx: conversationScrollBedPaddingPx,
    enabled: conversationListMounted,
    contentKey: conversationContentKey,
    sendTopTriggerNonce,
    isSendTopBlockingTail,
    onForceStickToBottom: cancelSendTop,
  });

  useLayoutEffect(() => {
    enterSendTopTurnRef.current = enterSendTopTurn;
    releaseTailFollowRef.current = releaseTailFollow;
    syncScrollToBottomVisibilityRef.current = syncScrollToBottomVisibility;
  }, [enterSendTopTurn, releaseTailFollow, syncScrollToBottomVisibility]);
  const [quoteScrollRequest, setQuoteScrollRequest] = useState<{
    sessionId: string;
    messageId: number;
    behavior: ScrollBehavior;
    nonce: number;
  } | null>(null);
  const [approvalDemoShowReasonNotes, setApprovalDemoShowReasonNotes] = useState(true);
  const quoteSessionIdForScroll =
    composerDock.paneSessionId ?? snapshot?.activeSession?.sessionId ?? "";
  const [prevQuoteScrollSessionId, setPrevQuoteScrollSessionId] = useState(quoteSessionIdForScroll);
  if (prevQuoteScrollSessionId !== quoteSessionIdForScroll) {
    setPrevQuoteScrollSessionId(quoteSessionIdForScroll);
    if (quoteScrollRequest !== null) {
      setQuoteScrollRequest(null);
    }
  }
  useEffect(() => {
    if (!paneId) {
      return;
    }
    registerQuoteScrollHandler(paneId, quoteSessionIdForScroll, (request) => {
      setQuoteScrollRequest({ ...request, sessionId: quoteSessionIdForScroll });
    });
    return () => {
      registerQuoteScrollHandler(paneId, quoteSessionIdForScroll, null);
    };
  }, [paneId, quoteSessionIdForScroll, registerQuoteScrollHandler]);
  const activeQuoteScrollRequest =
    quoteScrollRequest &&
    quoteScrollRequest.sessionId === quoteSessionIdForScroll &&
    (!list.sessionId || quoteScrollRequest.sessionId === list.sessionId)
      ? quoteScrollRequest
      : null;
  const handleQuoteScrollHandled = useCallback(() => {
    setQuoteScrollRequest(null);
  }, []);

  const dropOverlayActive = Boolean(
    paneId && paneDropOverlayActive && (onPaneDrop || onSidebarSessionDrop),
  );
  const isDragSourcePane = Boolean(paneId && paneDragSourcePaneId === paneId);
  const showDropTargets = dropOverlayActive && !isDragSourcePane;
  const dropHostRef = useRef<HTMLDivElement | null>(null);
  const [visibleDropZones, setVisibleDropZones] =
    useState<readonly PaneDropZone[]>(PANE_DROP_ZONE_ORDER);
  // Real zones need the pane DOM, computable only post-commit; keep the overlay hidden until
  // resolved so the fallback 4-zone grid never paints.
  const [dropOverlaySync, setDropOverlaySync] = useState({ active: showDropTargets, ready: false });
  if (showDropTargets !== dropOverlaySync.active) {
    setDropOverlaySync({ active: showDropTargets, ready: false });
    if (showDropTargets) {
      setVisibleDropZones(PANE_DROP_ZONE_ORDER);
    }
  }

  const resolveVisibleDropZones = useCallback(() => {
    if (sidebarSessionDragActive) {
      return visiblePaneDropZonesForSidebarSessionDrag();
    }
    if (!paneId || !paneDragSourcePaneId) {
      return PANE_DROP_ZONE_ORDER;
    }
    const sourceHost = document.querySelector(`[data-pane-drop-host="${paneDragSourcePaneId}"]`);
    return visiblePaneDropZonesForDrag({
      paneCount: split.paneCount,
      sourcePaneHost: sourceHost instanceof HTMLElement ? sourceHost : null,
      targetPaneHost: dropHostRef.current,
    });
  }, [paneDragSourcePaneId, paneId, sidebarSessionDragActive, split.paneCount]);
  useLayoutEffect(() => {
    if (!showDropTargets) {
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) {
        return;
      }
      setVisibleDropZones(resolveVisibleDropZones());
      setDropOverlaySync((current) => (current.active ? { ...current, ready: true } : current));
    });
    return () => {
      cancelled = true;
    };
  }, [resolveVisibleDropZones, showDropTargets]);
  const handleComposerDockRef = useCallback(
    (node: HTMLDivElement | null) => {
      composerDockRef(node);
    },
    [composerDockRef],
  );
  const handleMessageQuoteAddToThread = useCallback(
    (attachment: MessageQuoteAttachment) => {
      composerOnMessageQuoteAddToThread(attachment);
    },
    [composerOnMessageQuoteAddToThread],
  );
  const messageQuoteActionsValue = useMemo(
    () => ({
      ...(quoteSessionId ? { quoteSessionId } : {}),
      ...(quoteOrigin ? { quoteOrigin } : {}),
      onMessageQuoteAddToThread: handleMessageQuoteAddToThread,
      ...(showSideChat && paneId
        ? { onMessageQuoteAddToSideChat: handleMessageQuoteAddToSideChat }
        : {}),
    }),
    [
      handleMessageQuoteAddToSideChat,
      handleMessageQuoteAddToThread,
      paneId,
      quoteOrigin,
      quoteSessionId,
      showSideChat,
    ],
  );

  const updateDropTarget = useCallback(
    (zone: PaneDropZone) => {
      if (!paneId) {
        return;
      }
      const visible = resolveVisibleDropZones();
      if (!visible.includes(zone)) {
        return;
      }
      split.setPaneDropTarget({ paneId, zone });
    },
    [paneId, resolveVisibleDropZones, split],
  );

  const clearDropTargetIfLeavingHost = useCallback(
    (event: ReactDragEvent<HTMLElement>) => {
      if (!paneId || !showDropTargets) {
        return;
      }
      const related = event.relatedTarget;
      if (related instanceof Node && dropHostRef.current?.contains(related)) {
        return;
      }
      if (related instanceof Element) {
        const relatedHostEl = related.closest("[data-pane-drop-host]");
        const otherPaneId =
          relatedHostEl instanceof HTMLElement
            ? relatedHostEl.getAttribute("data-pane-drop-host")
            : null;
        const enteringValidTargetHost =
          otherPaneId && otherPaneId !== paneId && otherPaneId !== paneDragSourcePaneId;
        if (enteringValidTargetHost) {
          return;
        }
      }
      if (split.paneDropTarget?.paneId === paneId) {
        split.setPaneDropTarget(null);
      }
    },
    [paneDragSourcePaneId, paneId, showDropTargets, split],
  );

  return (
    <div
      data-spirit-surface="conversation-layout"
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden min-w-0",
        desktopTranslucencyTintClass(useTranslucency),
      )}
    >
      <div
        ref={dropHostRef}
        data-spirit-surface="conversation-shell"
        {...(paneId ? { "data-pane-drop-host": paneId } : {})}
        className={cn(
          "relative flex min-h-0 min-w-0 flex-1 flex-col min-w-0 outline-none",
          desktopTranslucencyTintInnerClass(useTranslucency),
        )}
        onPointerDown={() => {
          onPaneFocus?.();
        }}
        onKeyDown={onPaneKeyDown}
        // Clicking blank pane areas focuses the shell (nearest focusable ancestor), so the
        // pane-level Enter → Allow shortcut works without forcing focus into a control.
        tabIndex={-1}
        onDragLeave={clearDropTargetIfLeavingHost}
      >
        <DesktopLayoutChromeBar
          useTranslucency={useTranslucency}
          showThreadSidebarToggle={showThreadSidebarToggle}
          showWorkspaceToggle={showWorkspaceToggle}
          showSplitMenu={showSplitMenu}
          showSideChat={showSideChat}
          showClosePane={showClosePane}
          onSideChat={onSideChat}
          onSplit={onSplit}
          onSplitVertical={onSplitVertical}
          onClosePane={onClosePane}
          paneId={paneId}
          onPaneDragStart={onPaneDragStart}
          onPaneDragEnter={onPaneDragEnter}
          onPaneDragLeave={onPaneDragLeave}
          onPaneDrop={onPaneDrop}
          sessionTitle={
            sessionTitleVisible
              ? subagentViewActive
                ? snapshot?.subagentViewer?.title
                : snapshot?.activeSession?.displayName
              : null
          }
          sessionTitleSuffix={sessionTitleSuffix}
          sessionTooltip={sessionTooltip}
          subagentPromptText={subagentViewActive ? snapshot?.subagentViewer?.promptText : null}
          onExitSubagentViewer={onExitSubagentViewer}
          onNewThread={isEmptySession ? undefined : onNewThread}
          newThreadBusy={newThreadBusy}
          showDeleteSession={showDeleteSession}
          deleteSessionId={deleteSessionId}
          deleteSessionDisplayName={deleteSessionDisplayName}
          deleteSessionBusy={deleteSessionBusy}
          conversationBusy={conversationBusy}
          onDeleteSession={onDeleteSession}
          onDeleteSessionOverlayClosed={onDeleteSessionOverlayClosed}
          showRenameSession={showRenameSession}
          renameSessionId={renameSessionId}
          renameSessionDisplayName={renameSessionDisplayName}
          renameSessionBusy={renameSessionBusy}
          onRenameSession={onRenameSession}
          sessionPinned={sessionPinned}
          onTogglePinSession={onTogglePinSession}
        />
        {showDropTargets && dropOverlaySync.ready ? (
          <div
            className={cn(
              "absolute inset-0 z-30 grid cursor-crosshair",
              paneDropZoneGridLayoutClass(visibleDropZones),
            )}
          >
            {visibleDropZones.map((zone) => (
              <div
                key={zone}
                data-pane-drop-zone={zone}
                className={cn(
                  "pointer-events-auto",
                  paneDropZoneGridCellClass(zone, visibleDropZones),
                )}
                onDragEnter={(event) => {
                  event.preventDefault();
                  updateDropTarget(zone);
                }}
                onDragOver={(event) => {
                  event.preventDefault();
                  updateDropTarget(zone);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (!visibleDropZones.includes(zone)) {
                    return;
                  }
                  const repositionZone = effectiveRepositionZone(zone, visibleDropZones);
                  if (sidebarSessionDragActive && onSidebarSessionDrop) {
                    void onSidebarSessionDrop(paneId!, repositionZone);
                    return;
                  }
                  if (zone === "swap") {
                    onPaneDrop?.(paneId!, zone);
                    return;
                  }
                  onPaneDrop?.(paneId!, repositionZone);
                }}
              />
            ))}
          </div>
        ) : null}
        <div
          data-spirit-surface="conversation-drop-host"
          aria-hidden={workspaceToolsFullScreen}
          inert={workspaceToolsFullScreen}
          className="relative flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <div
            data-spirit-surface="conversation-stage"
            className="relative flex min-h-0 min-w-0 flex-1 flex-col text-sm"
          >
            <McpAppPaneProvider
              sessionKey={list.sessionId || "__no-session__"}
              sessionId={quoteSessionId}
              sandboxUrl={snapshot?.mcpAppSandboxUrl}
              runtime={list.runtime}
              getCurrentComposerText={getCurrentComposerText}
              onReplaceComposerText={handleReplaceComposerText}
              onAppendComposerText={handleAppendComposerText}
              onFocusComposer={handleFocusComposer}
              onOpenExternalUrl={handleFallbackOpenMcpAppExternalUrl}
            >
              {compactionDemoActive ||
              longConversationListDemoActive ||
              approvalPreviewDemoActive ||
              toolCardPreviewDemoActive ? (
                <div
                  data-spirit-surface={
                    toolCardPreviewDemoActive
                      ? "tool-card-preview-demo-banner"
                      : approvalPreviewDemoActive
                        ? "approval-preview-demo-banner"
                        : longConversationListDemoActive
                          ? "long-list-demo-banner"
                          : "compaction-ui-demo-banner"
                  }
                  className={cn("shrink-0", desktopTranslucencyTintInnerClass(useTranslucency))}
                >
                  <div
                    className={cn(
                      "mx-auto flex w-full flex-wrap items-center justify-between gap-2 py-2",
                      CONVERSATION_GUTTER_X,
                      CONVERSATION_MAX_W,
                    )}
                  >
                    <p className="text-xs text-muted-foreground">
                      {toolCardPreviewDemoActive ? (
                        <>
                          <span className="font-normal text-foreground">
                            {t("app.toolCardPreviewDemo")}
                          </span>
                          <span className="hidden sm:inline">
                            {" "}
                            · {t("app.toolCardPreviewDemoDescription")}
                          </span>
                        </>
                      ) : approvalPreviewDemoActive ? (
                        <>
                          <span className="font-normal text-foreground">
                            {t("app.approvalPreviewDemo")}
                          </span>
                          <span className="hidden sm:inline">
                            {" "}
                            · {t("app.approvalPreviewDemoDescription")}
                          </span>
                        </>
                      ) : longConversationListDemoActive ? (
                        <>
                          <span className="font-normal text-foreground">
                            {t("app.longConversationListDemo")}
                          </span>
                          <span className="hidden sm:inline">
                            {" "}
                            · {t("app.longConversationListDemoDescription")}
                            {longConversationListDemoStats
                              ? ` · ${t("app.longConversationListDemoStats", longConversationListDemoStats)}`
                              : ""}
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="font-normal text-foreground">
                            {t("app.compactionDemo")}
                          </span>
                          <span className="hidden sm:inline">
                            {" "}
                            · {t("app.compactionDemoDescription")}
                          </span>
                        </>
                      )}
                    </p>
                    <div className="flex items-center gap-3">
                      {approvalPreviewDemoActive ? (
                        <div className="flex items-center gap-2">
                          <Switch
                            id="approval-preview-demo-show-reasons"
                            checked={approvalDemoShowReasonNotes}
                            onCheckedChange={(value) =>
                              setApprovalDemoShowReasonNotes(value === true)
                            }
                          />
                          <label
                            htmlFor="approval-preview-demo-show-reasons"
                            className="cursor-pointer text-xs text-muted-foreground"
                          >
                            {t("app.approvalPreviewDemoShowReasons")}
                          </label>
                        </div>
                      ) : null}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={
                          toolCardPreviewDemoActive
                            ? onToolCardPreviewDemoStop
                            : approvalPreviewDemoActive
                              ? onApprovalPreviewDemoStop
                              : longConversationListDemoActive
                                ? onLongConversationListDemoStop
                                : onCompactionDemoStop
                        }
                      >
                        {t("app.exitDemo")}
                      </Button>
                    </div>
                  </div>
                </div>
              ) : null}
              {rewindDraft ? (
                <button
                  type="button"
                  aria-label={t("app.cancelRewind")}
                  className="fixed inset-0 z-30 cursor-default bg-background/35 backdrop-blur-sm"
                  onClick={onRewindDraftClear}
                />
              ) : null}
              <MessageQuoteActionsProvider value={messageQuoteActionsValue}>
                <ScrollArea
                  ref={conversationScrollAreaRef}
                  data-spirit-surface="conversation-scroll"
                  overscroll="contain"
                  className={cn(
                    "min-h-0 flex-1",
                    desktopTranslucencyTintInnerClass(useTranslucency),
                  )}
                  type="hover"
                  scrollHideDelay={450}
                  viewportStyle={conversationScrollViewportStyle}
                >
                  {/* min-h-full: short content still fills the viewport; pb ≥ measured dock height + breathing room, grows in sync when the approval card pops up */}
                  <div
                    ref={conversationScrollBodyRef}
                    data-spirit-surface="conversation-scroll-body"
                    className={cn(
                      "relative min-h-full w-full",
                      desktopTranslucencyTintInnerClass(useTranslucency),
                    )}
                    style={{
                      ...(conversationMessagesVisible
                        ? { paddingBottom: conversationScrollBedPaddingPx }
                        : undefined),
                      // Hide the list until both the lazy chunk has mounted and bottom-anchoring
                      // settles, avoiding two visible shifts ("estimated-height anchoring ->
                      // measured correction"). Never hide the chunk error boundary if loading fails
                      // or while rendering the Tool Card Preview Demo instead of ConversationList.
                      ...(!conversationListError &&
                      (listSettling || (conversationListVisible && !conversationListCommitted))
                        ? { visibility: "hidden" as const }
                        : undefined),
                    }}
                  >
                    {toolCardPreviewDemoActive ? (
                      <LazyChunkErrorBoundary
                        key={`tool-demo:${demoGalleryRetryEpoch}`}
                        resetChunk={lazyToolCardPreviewDemoGallery.reset}
                        onRetry={handleRetryDemoGalleryChunk}
                      >
                        <Suspense fallback={null}>
                          <LazyToolCardPreviewDemoGallery tools={toolCardPreviewDemoTools} />
                        </Suspense>
                      </LazyChunkErrorBoundary>
                    ) : approvalPreviewDemoActive ? (
                      <LazyChunkErrorBoundary
                        key={`approval-demo:${demoGalleryRetryEpoch}`}
                        resetChunk={lazyApprovalPreviewDemoGallery.reset}
                        onRetry={handleRetryDemoGalleryChunk}
                      >
                        <Suspense fallback={null}>
                          <LazyApprovalPreviewDemoGallery
                            approvals={approvalPreviewDemoApprovals}
                            useTranslucency={useTranslucency}
                            showReasonNotes={approvalDemoShowReasonNotes}
                          />
                        </Suspense>
                      </LazyChunkErrorBoundary>
                    ) : conversationListVisible ? (
                      <>
                        <LazyChunkErrorBoundary
                          key={`conversation-list:${conversationListRetryEpoch}`}
                          resetChunk={lazyConversationList.reset}
                          onRetry={handleRetryConversationListChunk}
                          onErrorChange={setConversationListError}
                        >
                          <Suspense fallback={null}>
                            <LazyMountSentinel onMountChange={setConversationListCommitted} />
                            <LazyConversationList
                              messages={list.messages}
                              conversationRenderItems={list.conversationRenderItems}
                              executeChildTools={list.executeChildTools}
                              pinScrollToTail={pinScrollToTail}
                              releaseTailFollow={releaseTailFollow}
                              registerSendTopAnchorResolver={registerSendTopAnchorResolver}
                              syncSendTopLayout={syncSendTopLayout}
                              cancelSendTop={cancelSendTop}
                              quoteScrollRequest={activeQuoteScrollRequest}
                              onQuoteScrollHandled={handleQuoteScrollHandled}
                              subagentViewActive={subagentViewActive}
                              sessionId={list.sessionId}
                              conversationListScopeKey={list.conversationListScopeKey}
                              conversationListRemountEpoch={list.conversationListRemountEpoch}
                              conversationPendingAuxState={list.conversationPendingAuxState}
                              processGroupManualOpen={list.processGroupManualOpen}
                              processGroupManualOpenKey={list.processGroupManualOpenKey}
                              onProcessGroupManualOpenChange={list.onProcessGroupManualOpenChange}
                              shouldPlayProcessSealAnimation={list.shouldPlayProcessSealAnimation}
                              workspaceRoot={snapshot?.workspaceRoot ?? ""}
                              runtime={list.runtime}
                              turnContinue={list.turnContinue}
                              activeSessionReadOnly={list.activeSessionReadOnly}
                              conversationIsBusy={snapshot?.conversation.isBusy === true}
                              continueBusy={list.continueBusy}
                              rewindDraft={list.rewindDraft}
                              onRewindDraftChange={list.onRewindDraftChange}
                              messageRewindComposerEnabled={list.messageRewindComposerEnabled}
                              rewindRichInputRef={list.rewindRichInputRef}
                              models={list.runtime.pickerModels}
                              providers={list.runtime.pickerProviders}
                              providerCatalog={list.runtime.pickerProviderCatalog}
                              activeModel={
                                snapshot?.config.activeModel ?? list.runtime.settings.activeModel
                              }
                              onOpenSubagentViewer={list.onOpenSubagentViewer}
                              onOpenReadFile={list.onOpenReadFile}
                              onStartMessageRewind={list.onStartMessageRewind}
                              onForkMessage={list.onForkMessage}
                              onSubmitMessageRewind={list.onSubmitMessageRewind}
                              onRewindRemoveLocalFileAttachment={
                                list.onRewindRemoveLocalFileAttachment
                              }
                              onRewindPickLocalFile={list.onRewindPickLocalFile}
                              onRewindPaste={list.onRewindPaste}
                              onRewindDragOver={list.onRewindDragOver}
                              onRewindDrop={list.onRewindDrop}
                              moveBackgroundShortcutTarget={split.moveBackgroundShortcutTarget}
                            />
                          </Suspense>
                        </LazyChunkErrorBoundary>
                        <div
                          ref={conversationSendSpacerRef}
                          data-spirit-surface="conversation-send-spacer"
                          aria-hidden="true"
                          className="pointer-events-none w-full shrink-0"
                        />
                      </>
                    ) : null}
                    {navPlaceholderActive ? <ConversationNavPlaceholder /> : null}
                  </div>
                </ScrollArea>

                <ConversationMessageSelectionMenu
                  rootRef={conversationScrollBodyRef}
                  quoteSessionId={quoteSessionId}
                  quoteOrigin={quoteOrigin}
                  onMessageQuoteAddToThread={composerDock.onMessageQuoteAddToThread}
                  onMessageQuoteAddToSideChat={
                    showSideChat && paneId ? handleMessageQuoteAddToSideChat : undefined
                  }
                />
              </MessageQuoteActionsProvider>
              {showComposerDock && !navPlaceholderActive && !approvalPreviewDemoActive ? (
                <ComposerDock
                  ref={handleComposerDockRef}
                  onPaneFocus={onPaneFocus}
                  isEmptySession={isEmptySession}
                  doodleText={composerDock.doodleText}
                  showWorkspaceBindingControls={composerDock.showWorkspaceBindingControls}
                  paneSessionId={composerDock.paneSessionId}
                  useIsolatedPaneWorkspace={composerDock.useIsolatedPaneWorkspace}
                  composerSegments={composerDock.composerSegments}
                  onComposerSegmentsChange={composerDock.onComposerSegmentsChange}
                  composerLocalFileAttachments={composerDock.composerLocalFileAttachments}
                  onComposerLocalFileAttachmentsChange={
                    composerDock.onComposerLocalFileAttachmentsChange
                  }
                  snapshot={snapshot}
                  runtime={list.runtime}
                  commitBusy={composerDock.commitBusy}
                  activeSessionReadOnly={list.activeSessionReadOnly}
                  rewindWarnings={composerDock.rewindWarnings}
                  showPendingApprovalInComposer={composerDock.showPendingApprovalInComposer}
                  pendingApproval={composerDock.pendingApproval}
                  showPendingQuestionsInComposer={composerDock.showPendingQuestionsInComposer}
                  pendingQuestions={composerDock.pendingQuestions}
                  questionDrafts={composerDock.questionDrafts}
                  onUpdateQuestionDraft={composerDock.onUpdateQuestionDraft}
                  onSubmitQuestions={composerDock.onSubmitQuestions}
                  onSkipQuestions={composerDock.onSkipQuestions}
                  fileReferenceSelectedIndex={composerDock.fileReferenceSelectedIndex}
                  onFileReferenceSelectedIndexChange={
                    composerDock.onFileReferenceSelectedIndexChange
                  }
                  fileReferenceMenuView={composerDock.fileReferenceMenuView}
                  atReferenceMenuItems={composerDock.atReferenceMenuItems}
                  onApplyFileReferenceSuggestion={composerDock.onApplyFileReferenceSuggestion}
                  onApplySessionReferenceSuggestion={composerDock.onApplySessionReferenceSuggestion}
                  onOpenAtReferenceSessions={composerDock.onOpenAtReferenceSessions}
                  onBackAtReferenceMenu={composerDock.onBackAtReferenceMenu}
                  onDismissFileReferenceSuggestions={composerDock.onDismissFileReferenceSuggestions}
                  activeFileReferenceQuery={composerDock.activeFileReferenceQuery}
                  slashQuery={composerDock.slashQuery}
                  slashSuggestions={composerDock.slashSuggestions}
                  slashSelectedIndex={composerDock.slashSelectedIndex}
                  onSlashSelectedIndexChange={composerDock.onSlashSelectedIndexChange}
                  onApplySlashSuggestionItem={composerDock.onApplySlashSuggestionItem}
                  onDismissSlashSuggestions={composerDock.onDismissSlashSuggestions}
                  composerCursorCodeUnits={composerDock.composerCursorCodeUnits}
                  composerPlaceholder={composerDock.composerPlaceholder}
                  composerCanSend={composerDock.composerCanSend}
                  composerHasPayload={composerDock.composerHasPayload}
                  composerBusy={composerDock.composerBusy}
                  conversationInterruptible={composerDock.conversationInterruptible}
                  continueBusy={list.continueBusy}
                  composerBrowserElementAttachments={composerDock.composerBrowserElementAttachments}
                  onComposerBrowserElementAttachmentsChange={
                    composerDock.onComposerBrowserElementAttachmentsChange
                  }
                  onSubmitComposerMessage={composerDock.onSubmitComposerMessage}
                  composerRichInputRef={composerDock.composerRichInputRef}
                  onComposerKeyDown={composerDock.onComposerKeyDown}
                  onComposerCursorCodeUnitsChange={composerDock.onComposerCursorCodeUnitsChange}
                  onInsertMentionTrigger={composerDock.onInsertMentionTrigger}
                  onPickLocalFileFromPalette={composerDock.onPickLocalFileFromPalette}
                  onInsertCommandTriggerFromPalette={composerDock.onInsertCommandTriggerFromPalette}
                  onRemoveLocalFileAttachment={composerDock.onRemoveLocalFileAttachment}
                  onComposerPaste={composerDock.onComposerPaste}
                  onComposerDragOver={composerDock.onComposerDragOver}
                  onComposerDrop={composerDock.onComposerDrop}
                  useTranslucency={useTranslucency}
                  onOpenGitTab={composerDock.onOpenGitTab}
                  showScrollToBottom={
                    !isEmptySession && !navPlaceholderActive && showScrollToBottom
                  }
                  onScrollToBottom={() => pinScrollToTail(true, "smooth")}
                  getScrollViewport={getConversationScrollElement}
                  onScrollOccludeMaskStyleChange={composerDock.onScrollOccludeMaskStyleChange}
                />
              ) : null}
              {showComposerDock && branchCheckout ? (
                <BranchCheckoutDialog
                  open={branchCheckout.open}
                  onOpenChange={branchCheckout.onOpenChange}
                  branchCheckoutBlockedByChanges={branchCheckout.branchCheckoutBlockedByChanges}
                  git={snapshot?.git}
                  commitBusy={branchCheckout.commitBusy}
                  onConfirmCheckout={branchCheckout.onConfirmCheckout}
                  onDiscardAndCheckout={branchCheckout.onDiscardAndCheckout}
                />
              ) : null}
            </McpAppPaneProvider>
          </div>
        </div>
      </div>
    </div>
  );
}
