import { useTranslation } from "react-i18next";

import { ProcessCardCollapsible } from "@/components/process-card-collapsible";
import { ToolCallDiffHostProvider } from "@/components/tool-call-diff-host-context";
import { ExecuteChildToolsProvider } from "@/components/tool-call/execute-child-tools-context";
import { ToolCallCollapsible } from "@/components/tool-call/tool-call-collapsible";
import type {
  ComposerLocalFileAttachmentView,
  ComposerRichInputHandle,
  DesktopAgentMode,
  RichSegment,
} from "@spiritagent/ui/composer";
import { MessageCard } from "@/components/conversation/message-card";
import { MessageTurnActions } from "@/components/conversation/message-turn-actions";
import { segmentsToAttachments, segmentsToPlainText } from "@spiritagent/ui/composer";
import { modelRefsEqual, type ModelEffortSelection } from "@spiritagent/ui/model-picker";
import { conversationMessageStableId } from "@/lib/conversation-list-scope";
import {
  shouldShowContinueToolbarOnProcessGroup,
  type TurnContinuePresentation,
} from "@/lib/conversation-continue-ui";
import {
  findRenderIndexForMessageId,
  isMessageHiddenByProcessGroup,
  type ConversationRenderItem,
} from "@/lib/conversation-process-groups";
import { PROCESS_TOOL_CATEGORY_ORDER } from "@/lib/process-tool-category";
import {
  isAssistantReasoningLive,
  shouldCollapseThinkingDuringToolPreview,
  shouldShowAssistantThinkingCollapsible,
} from "@/lib/conversation-thinking-ui";
import {
  assistantTurnStartIndexForRenderItem,
  isMessageInActiveStreamingTurn,
  messageShowsAssistantTurnActions,
  resolveTurnActionsToolbarHostIndex,
  shouldClearAssistantTurnHover,
} from "@/lib/message-turn-actions-ui";
import { copyTextToClipboard } from "@/lib/copy-text-to-clipboard";
import { canCopyAssistantTurn, formatAssistantTurnCopyText } from "@/lib/message-turn-copy";
import { cn } from "@spiritagent/ui/cn";
import type { EditorFileTarget } from "@/lib/workspace-editor-navigation";
import type {
  ConversationMessageSnapshot,
  DesktopSnapshot,
  MessageRewindDraftState,
  ModelRef,
  PendingAssistantAux,
  ToolBlockSnapshot,
} from "@spiritagent/api/types";
import type { MoveBackgroundShortcutTarget } from "@/lib/move-background-shortcut";
import type { PointerEvent, ReactNode, RefObject } from "react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AsyncBlockScrollAnchorProvider,
  createAsyncBlockHeightCache,
  decideVirtualRowScrollAdjustment,
  type AsyncBlockScrollAnchorValue,
  type PendingAsyncRowResize,
} from "@spiritagent/ui/rendering";

import {
  CONVERSATION_GUTTER_X,
  CONVERSATION_MESSAGE_LIST_MAX_W,
} from "@/lib/conversation-layout-constants";
import {
  conversationRenderItemGapBeforePxAt,
  estimateConversationRenderItemHeight,
} from "@/lib/conversation-virtual-row-size";
import { computeSendTopTargetScrollTop } from "@/lib/conversation-send-scroll";
import type { SendTopAnchorResolver } from "@/hooks/useConversationSendTopScroll";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";

// Memoized row props must be reference-stable; use module-level constants for empty fallbacks instead of inline literals
const EMPTY_MODELS: DesktopSnapshot["config"]["models"] = [];
const EMPTY_REWIND_SEGMENTS: readonly RichSegment[] = [];
const EMPTY_REWIND_LOCAL_FILE_ATTACHMENTS: readonly ComposerLocalFileAttachmentView[] = [];
const EMPTY_ACTIVE_MODEL: ModelRef = { providerId: "", name: "" };
const sharedAsyncBlockHeightCache = createAsyncBlockHeightCache(400);
const ASYNC_BLOCK_RESIZE_COMPENSATION_WINDOW_MS = 350;
const NOOP_COPY = () => false;
const NOOP_FORK = () => {};

type ProcessGroupRenderItem = Extract<ConversationRenderItem, { kind: "process-group" }>;

type ProcessGroupRowProps = {
  renderItem: ProcessGroupRenderItem;
  messages: readonly ConversationMessageSnapshot[];
  pendingAuxState: PendingAssistantAux | undefined;
  assistantTurnStart: number | null;
  turnActionsHoverRevealed: boolean;
  showProcessGroupContinue: boolean;
  turnContinue: TurnContinuePresentation | undefined;
  continueBusy: boolean;
  manualOpen: boolean | undefined;
  playSealAnimation: boolean;
  moveBackgroundShortcutEligible: boolean;
  workspaceRoot: string;
  readLocalImagePreviewDataUrl: DesktopRuntime["readLocalImagePreviewDataUrl"];
  readLocalVideoPreviewUrl: DesktopRuntime["readLocalVideoPreviewUrl"];
  readManagedImagePreviewDataUrl: DesktopRuntime["readManagedImagePreviewDataUrl"];
  readManagedVideoPreviewUrl: DesktopRuntime["readManagedVideoPreviewUrl"];
  saveLocalImageAs: DesktopRuntime["saveLocalImageAs"];
  onOpenSubagentViewer: ((toolCallId: string) => void) | undefined;
  onOpenReadFile: ((target: EditorFileTarget) => void) | undefined;
  onOpenPlan: (() => void) | undefined;
  onAbortShell: (toolCallId: string) => void;
  onMoveToBackground: (toolCallId: string) => void;
  onProcessGroupManualOpenChange: (groupId: string, open: boolean) => void;
  onContinueMessage: (message: ConversationMessageSnapshot) => void;
  onAssistantTurnPointerEnter: (turnStartIndex: number) => void;
  onAssistantTurnPointerLeave: (
    event: PointerEvent<HTMLDivElement>,
    turnStartIndex: number,
  ) => void;
};

const ProcessGroupRow = memo(function ProcessGroupRow({
  renderItem,
  messages,
  pendingAuxState,
  assistantTurnStart,
  turnActionsHoverRevealed,
  showProcessGroupContinue,
  turnContinue,
  continueBusy,
  manualOpen,
  playSealAnimation,
  moveBackgroundShortcutEligible,
  workspaceRoot,
  readLocalImagePreviewDataUrl,
  readLocalVideoPreviewUrl,
  readManagedImagePreviewDataUrl,
  readManagedVideoPreviewUrl,
  saveLocalImageAs,
  onOpenSubagentViewer,
  onOpenReadFile,
  onOpenPlan,
  onAbortShell,
  onMoveToBackground,
  onProcessGroupManualOpenChange,
  onContinueMessage,
  onAssistantTurnPointerEnter,
  onAssistantTurnPointerLeave,
}: ProcessGroupRowProps) {
  const handleManualOpenChange = useCallback(
    (open: boolean) => {
      onProcessGroupManualOpenChange(renderItem.groupId, open);
    },
    [onProcessGroupManualOpenChange, renderItem.groupId],
  );

  const handlePointerEnter = useCallback(() => {
    if (assistantTurnStart !== null) {
      onAssistantTurnPointerEnter(assistantTurnStart);
    }
  }, [assistantTurnStart, onAssistantTurnPointerEnter]);

  const handlePointerLeave = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (assistantTurnStart !== null) {
        onAssistantTurnPointerLeave(event, assistantTurnStart);
      }
    },
    [assistantTurnStart, onAssistantTurnPointerLeave],
  );

  const renderToolBlock = useCallback(
    (message: ConversationMessageSnapshot) => (
      <ToolCallCollapsible
        tool={message.tool!}
        workspaceRoot={workspaceRoot}
        readLocalImagePreviewDataUrl={readLocalImagePreviewDataUrl}
        readLocalVideoPreviewUrl={readLocalVideoPreviewUrl}
        readManagedVideoPreviewUrl={readManagedVideoPreviewUrl}
        saveLocalImageAs={saveLocalImageAs}
        onOpenSubagentViewer={onOpenSubagentViewer}
        onOpenReadFile={onOpenReadFile}
        onOpenPlan={onOpenPlan}
        onAbortShell={onAbortShell}
      />
    ),
    [
      onAbortShell,
      onOpenPlan,
      onOpenReadFile,
      onOpenSubagentViewer,
      readLocalImagePreviewDataUrl,
      readLocalVideoPreviewUrl,
      readManagedVideoPreviewUrl,
      saveLocalImageAs,
      workspaceRoot,
    ],
  );

  return (
    <div
      id={renderItem.groupId}
      data-spirit-surface="message-row"
      data-spirit-message-role="assistant"
      data-spirit-message-pending={renderItem.running ? "true" : "false"}
      data-spirit-fork-turn-start={assistantTurnStart ?? undefined}
      onPointerEnter={assistantTurnStart === null ? undefined : handlePointerEnter}
      onPointerLeave={assistantTurnStart === null ? undefined : handlePointerLeave}
      className="scroll-mt-4 flex w-full justify-start"
    >
      <div data-spirit-surface="message-assistant" className="min-w-0 w-full space-y-2">
        <ProcessCardCollapsible
          groupId={renderItem.groupId}
          messageIndices={renderItem.messageIndices}
          elidedMessageIndices={renderItem.elidedMessageIndices}
          messages={messages}
          toolCounts={renderItem.toolCounts}
          pendingAuxState={pendingAuxState}
          running={renderItem.running}
          failed={renderItem.failed}
          awaitsUser={renderItem.awaitsUser}
          activeExecuteToolCallId={renderItem.activeExecuteToolCallId}
          onMoveToBackground={onMoveToBackground}
          moveBackgroundShortcutEligible={moveBackgroundShortcutEligible}
          playSealAnimation={playSealAnimation}
          manualOpen={manualOpen}
          onManualOpenChange={handleManualOpenChange}
          renderToolBlock={renderToolBlock}
          readManagedImagePreviewDataUrl={readManagedImagePreviewDataUrl}
          readManagedVideoPreviewUrl={readManagedVideoPreviewUrl}
          readLocalImagePreviewDataUrl={readLocalImagePreviewDataUrl}
          readLocalVideoPreviewUrl={readLocalVideoPreviewUrl}
          localImageBaseDir={workspaceRoot}
          localImageAllowedRootDir={workspaceRoot}
        />
        {showProcessGroupContinue && turnContinue ? (
          <MessageTurnActions
            showCopy={false}
            onCopy={NOOP_COPY}
            showFork={false}
            forkBusy={false}
            forkEnabled={false}
            onFork={NOOP_FORK}
            showContinueButton
            continueTarget={turnContinue.continuableMessage}
            continueBusy={continueBusy}
            onContinue={onContinueMessage}
            turnActionsAlwaysVisible={false}
            turnActionsHoverRevealed={turnActionsHoverRevealed}
            completedAt={turnContinue.continuableMessage.turnCompletedAt}
          />
        ) : null}
      </div>
    </div>
  );
}, areProcessGroupRowPropsEqual);

function areNumberArraysEqual(
  prev: readonly number[] | undefined,
  next: readonly number[] | undefined,
): boolean {
  if (prev === next) {
    return true;
  }
  if (!prev || !next || prev.length !== next.length) {
    return false;
  }
  for (let i = 0; i < prev.length; i += 1) {
    if (prev[i] !== next[i]) {
      return false;
    }
  }
  return true;
}

function areProcessGroupRenderItemsEqual(
  prev: ProcessGroupRenderItem,
  next: ProcessGroupRenderItem,
): boolean {
  if (prev === next) {
    return true;
  }
  if (
    prev.groupId !== next.groupId ||
    prev.sealed !== next.sealed ||
    prev.running !== next.running ||
    prev.failed !== next.failed ||
    prev.awaitsUser !== next.awaitsUser ||
    prev.activeExecuteToolCallId !== next.activeExecuteToolCallId ||
    !areNumberArraysEqual(prev.messageIndices, next.messageIndices) ||
    !areNumberArraysEqual(prev.elidedMessageIndices, next.elidedMessageIndices)
  ) {
    return false;
  }
  if (prev.toolCounts !== next.toolCounts) {
    for (const category of PROCESS_TOOL_CATEGORY_ORDER) {
      if (prev.toolCounts[category] !== next.toolCounts[category]) {
        return false;
      }
    }
  }
  return true;
}

function areProcessGroupRowPropsEqual(
  prev: ProcessGroupRowProps,
  next: ProcessGroupRowProps,
): boolean {
  if (
    !areProcessGroupRenderItemsEqual(prev.renderItem, next.renderItem) ||
    prev.pendingAuxState !== next.pendingAuxState ||
    prev.assistantTurnStart !== next.assistantTurnStart ||
    prev.turnActionsHoverRevealed !== next.turnActionsHoverRevealed ||
    prev.showProcessGroupContinue !== next.showProcessGroupContinue ||
    prev.turnContinue !== next.turnContinue ||
    prev.continueBusy !== next.continueBusy ||
    prev.manualOpen !== next.manualOpen ||
    prev.playSealAnimation !== next.playSealAnimation ||
    prev.moveBackgroundShortcutEligible !== next.moveBackgroundShortcutEligible ||
    prev.workspaceRoot !== next.workspaceRoot ||
    prev.readLocalImagePreviewDataUrl !== next.readLocalImagePreviewDataUrl ||
    prev.readLocalVideoPreviewUrl !== next.readLocalVideoPreviewUrl ||
    prev.readManagedImagePreviewDataUrl !== next.readManagedImagePreviewDataUrl ||
    prev.readManagedVideoPreviewUrl !== next.readManagedVideoPreviewUrl ||
    prev.saveLocalImageAs !== next.saveLocalImageAs ||
    prev.onOpenSubagentViewer !== next.onOpenSubagentViewer ||
    prev.onOpenReadFile !== next.onOpenReadFile ||
    prev.onOpenPlan !== next.onOpenPlan ||
    prev.onAbortShell !== next.onAbortShell ||
    prev.onMoveToBackground !== next.onMoveToBackground ||
    prev.onProcessGroupManualOpenChange !== next.onProcessGroupManualOpenChange ||
    prev.onContinueMessage !== next.onContinueMessage ||
    prev.onAssistantTurnPointerEnter !== next.onAssistantTurnPointerEnter ||
    prev.onAssistantTurnPointerLeave !== next.onAssistantTurnPointerLeave
  ) {
    return false;
  }
  if (prev.messages === next.messages) {
    return true;
  }
  for (const idx of next.renderItem.messageIndices) {
    if (prev.messages[idx] !== next.messages[idx]) {
      return false;
    }
  }
  if (next.renderItem.elidedMessageIndices) {
    for (const idx of next.renderItem.elidedMessageIndices) {
      if (prev.messages[idx] !== next.messages[idx]) {
        return false;
      }
    }
  }
  return true;
}

export type ConversationListProps = {
  messages: readonly ConversationMessageSnapshot[];
  conversationRenderItems: readonly ConversationRenderItem[];
  executeChildTools: ReadonlyMap<string, readonly ToolBlockSnapshot[]>;
  /** Synchronously pins to the bottom while tail-following (stream tail owns the stick semantics); called on every commit where totalSize changes */
  pinScrollToTail: () => void;
  releaseTailFollow?: () => void;
  registerSendTopAnchorResolver?: (resolver: SendTopAnchorResolver | null) => void;
  syncSendTopLayout?: () => void;
  cancelSendTop?: () => void;
  quoteScrollRequest?: { messageId: number; behavior: ScrollBehavior; nonce: number } | null;
  onQuoteScrollHandled?: () => void;
  subagentViewActive: boolean;
  sessionId: string;
  conversationListScopeKey: string;
  conversationListRemountEpoch: number;
  conversationPendingAuxState: PendingAssistantAux | undefined;
  processGroupManualOpen: Record<string, boolean>;
  processGroupManualOpenKey: (groupId: string) => string;
  onProcessGroupManualOpenChange: (groupId: string, open: boolean) => void;
  shouldPlayProcessSealAnimation: (groupId: string) => boolean;
  workspaceRoot: string;
  runtime: DesktopRuntime;
  turnContinue: TurnContinuePresentation | undefined;
  activeSessionReadOnly: boolean;
  conversationIsBusy: boolean;
  continueBusy: boolean;
  rewindDraft: MessageRewindDraftState | null;
  onRewindDraftChange: (
    updater: (current: MessageRewindDraftState | null) => MessageRewindDraftState | null,
  ) => void;
  messageRewindComposerEnabled: boolean;
  rewindRichInputRef: RefObject<ComposerRichInputHandle | null>;
  models: readonly import("@spiritagent/ui/model-picker").ModelPickerModelProfile[];
  providers?: readonly import("@spiritagent/ui/model-picker").ProviderEntryMeta[];
  providerCatalog?: readonly import("@spiritagent/ui/model-picker").ProviderPickerCatalogRow[];
  activeModel: ModelRef;
  agentMode: DesktopAgentMode;
  onOpenSubagentViewer: ((toolCallId: string) => void) | undefined;
  onOpenReadFile: ((target: EditorFileTarget) => void) | undefined;
  onOpenPlan: (() => void) | undefined;
  onStartMessageRewind: (message: ConversationMessageSnapshot, listIndex: number) => void;
  onSubmitMessageRewind: () => void;
  onRewindRemoveLocalFileAttachment: (path: string) => void;
  onRewindPickLocalFile: () => void;
  onRewindPaste: (event: import("react").ClipboardEvent<HTMLTextAreaElement>) => void;
  onRewindDragOver: (event: import("react").DragEvent<HTMLElement>) => void;
  onRewindDrop: (event: import("react").DragEvent<HTMLElement>) => void;
  onComposerAgentModeChange: (mode: DesktopAgentMode) => void;
  onForkMessage: (message: ConversationMessageSnapshot, listIndex: number) => void;
  moveBackgroundShortcutTarget?: MoveBackgroundShortcutTarget;
};

export function ConversationList({
  messages,
  conversationRenderItems,
  executeChildTools,
  pinScrollToTail,
  releaseTailFollow,
  registerSendTopAnchorResolver,
  syncSendTopLayout,
  cancelSendTop,
  quoteScrollRequest,
  onQuoteScrollHandled,
  subagentViewActive,
  sessionId,
  conversationListScopeKey,
  conversationListRemountEpoch,
  conversationPendingAuxState,
  processGroupManualOpen,
  processGroupManualOpenKey,
  onProcessGroupManualOpenChange,
  shouldPlayProcessSealAnimation,
  workspaceRoot,
  runtime,
  turnContinue,
  activeSessionReadOnly,
  conversationIsBusy,
  continueBusy,
  rewindDraft,
  onRewindDraftChange,
  messageRewindComposerEnabled,
  rewindRichInputRef,
  models,
  providers,
  providerCatalog,
  activeModel,
  agentMode,
  onOpenSubagentViewer,
  onOpenReadFile,
  onOpenPlan,
  onStartMessageRewind,
  onSubmitMessageRewind,
  onRewindRemoveLocalFileAttachment,
  onRewindPickLocalFile,
  onRewindPaste,
  onRewindDragOver,
  onRewindDrop,
  onComposerAgentModeChange,
  onForkMessage,
  moveBackgroundShortcutTarget,
}: ConversationListProps) {
  const { t } = useTranslation();
  const [hoveredAssistantTurnStart, setHoveredAssistantTurnStart] = useState<number | null>(null);
  const turnActionsToolbarHostIndex = useMemo(
    () => resolveTurnActionsToolbarHostIndex(messages, conversationRenderItems),
    [conversationRenderItems, messages],
  );

  const handleAssistantTurnPointerEnter = useCallback((turnStart: number) => {
    setHoveredAssistantTurnStart(turnStart);
  }, []);

  const handleAssistantTurnPointerLeave = useCallback((event: PointerEvent, turnStart: number) => {
    if (!shouldClearAssistantTurnHover(event, turnStart)) {
      return;
    }
    setHoveredAssistantTurnStart((current) => (current === turnStart ? null : current));
  }, []);

  useEffect(() => {
    if (!conversationIsBusy) {
      return;
    }
    setHoveredAssistantTurnStart(null);
  }, [conversationIsBusy]);

  // During streaming deltas MessageCard short-circuits via memo, so the passed callbacks must be
  // stable references; the runtime object is a new reference on every render, so destructure its
  // useCallback-wrapped methods before using them as dependencies.
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const activeModelRef = useRef(activeModel);
  activeModelRef.current = activeModel;

  const {
    continueAssistantCompletion,
    abortShell,
    moveToBackground,
    reorderQueuedUserTurn,
    sendQueuedUserTurnNow,
    removeQueuedUserTurn,
    setActiveModel,
    setModelEffort,
    setModelMode,
  } = runtime;

  const handleContinueMessage = useCallback(
    (targetMessage: ConversationMessageSnapshot) => {
      void continueAssistantCompletion(targetMessage.id);
    },
    [continueAssistantCompletion],
  );
  const handleAbortShell = useCallback(
    (toolCallId: string) => {
      void abortShell(toolCallId);
    },
    [abortShell],
  );
  const handleMoveToBackground = useCallback(
    (toolCallId: string) => {
      void moveToBackground(toolCallId);
    },
    [moveToBackground],
  );
  const handleQueueMoveUp = useCallback(
    (queueId: string) => {
      void reorderQueuedUserTurn(queueId);
    },
    [reorderQueuedUserTurn],
  );
  const handleQueueSendNow = useCallback(
    (queueId: string) => {
      void sendQueuedUserTurnNow(queueId);
    },
    [sendQueuedUserTurnNow],
  );
  const handleQueueDelete = useCallback(
    (queueId: string) => {
      void removeQueuedUserTurn(queueId);
    },
    [removeQueuedUserTurn],
  );
  const handleRewindSegmentsChange = useCallback(
    (segments: RichSegment[]) => {
      onRewindDraftChange((current) => (current ? { ...current, segments } : current));
    },
    [onRewindDraftChange],
  );
  const handleCopyTurn = useCallback((listIndex: number): boolean | Promise<boolean> => {
    const text = formatAssistantTurnCopyText(messagesRef.current, listIndex);
    if (!text.trim()) {
      return false;
    }
    return copyTextToClipboard(text);
  }, []);
  const handleModelEffortSelect = useCallback(
    (ref: ModelRef, effort: ModelEffortSelection) => {
      void setModelEffort(ref, effort).then((ok) => {
        if (ok && !modelRefsEqual(activeModelRef.current, ref)) {
          setActiveModel(ref);
        }
      });
    },
    [setActiveModel, setModelEffort],
  );
  const handleModelModeSelect = useCallback(
    (ref: ModelRef, mode: string | undefined) => {
      void setModelMode(ref, mode).then((ok) => {
        if (ok && !modelRefsEqual(activeModelRef.current, ref)) {
          setActiveModel(ref);
        }
      });
    },
    [setActiveModel, setModelMode],
  );

  // Compute queued prefix counts once, avoiding O(index) slice/filter per row in renderRow
  const queuedBeforeCounts = useMemo(() => {
    const counts = Array.from<number>({ length: messages.length });
    let queued = 0;
    for (let index = 0; index < messages.length; index += 1) {
      counts[index] = queued;
      if (messages[index]!.queued === true) {
        queued += 1;
      }
    }
    return counts;
  }, [messages]);

  const toolCallDiffHostValue = useMemo(
    () => ({
      workspaceRoot,
      readWorkspaceTextFile: runtime.readWorkspaceTextFile,
      readHostTextFile: runtime.readHostTextFile,
    }),
    [workspaceRoot, runtime.readWorkspaceTextFile, runtime.readHostTextFile],
  );

  const sizingRef = useRef<HTMLDivElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);

  // The list's DOM is attached before its layout effects, but the ancestor ScrollArea ref
  // is not. Resolve the viewport from our own node so surface remounts bind the virtualizer
  // before paint instead of showing an empty message area while waiting for another frame.
  useLayoutEffect(() => {
    setScrollElement(
      sizingRef.current?.closest<HTMLElement>("[data-radix-scroll-area-viewport]") ?? null,
    );
  }, []);

  const getItemKey = useCallback(
    (index: number) => {
      const item = conversationRenderItems[index];
      if (!item) {
        return index;
      }
      if (item.kind === "process-group") {
        return item.groupId;
      }
      const message = messages[item.messageIndex];
      if (!message) {
        return index;
      }
      return `${conversationMessageStableId(message, sessionId, conversationListScopeKey)}@${item.messageIndex}`;
    },
    [conversationRenderItems, messages, sessionId, conversationListScopeKey],
  );

  const estimateSize = useCallback(
    (index: number) =>
      estimateConversationRenderItemHeight(index, conversationRenderItems, messages),
    [conversationRenderItems, messages],
  );

  // Do not override shouldAdjustScrollPositionOnItemSizeChange, and do not use anchorTo:'end':
  // virtual-core 3.17.x's default policy already has "first-measure compensation / skip backward
  // re-measurement" built in; overriding it (isScrolling always false) in the last experiment was
  // exactly the root cause of the jump-on-scroll-up; anchorTo:'end''s wasAtEnd path bypasses
  // shouldAdjust and rewrites scrollTop directly (logs in the stash experiment), so it is dropped too.
  //
  // directDomUpdates: container height and row offsets are written to the DOM synchronously in
  // onChange (inside the RO callback). When an inline collapsing card animation changes row height
  // frame by frame, React's async re-render leaves totalSize/translateY one frame behind; during
  // that window pinning to the bottom is a no-op (scrollHeight unchanged), so the group row's
  // bottom edge dips then bounces back (measured 10px jump + ±1px per frame) — i.e. "while a
  // card pinned at the bottom expands, nested cards and the cards below shake vertically".
  // Direct writes make row-height changes, container growth, and the pin in onChange land in the
  // same frame.
  //
  // The pin in onChange must be gated on totalSize changes: onChange also fires for pure
  // scrolling, and stick happens to re-engage when the user scrolls down into the 48px threshold;
  // without the gate, the next scroll notification would immediately slam the viewport to the
  // bottom (measured forced pulls from 14~17px above the bottom) — i.e. "scrolling down but not
  // yet at the bottom suddenly jumps to the bottom".
  const lastPinnedTotalSizeRef = useRef(-1);
  const suppressTailPinRef = useRef(false);
  const syncSendTopLayoutRef = useRef(syncSendTopLayout);
  syncSendTopLayoutRef.current = syncSendTopLayout;
  const pendingAsyncResizeByKeyRef = useRef<Map<string | number | bigint, PendingAsyncRowResize>>(
    new Map(),
  );
  // oxlint-disable-next-line react/incompatible-library -- TanStack Virtual returns functions that React Compiler cannot safely memoize.
  const virtualizer = useVirtualizer({
    count: conversationRenderItems.length,
    getScrollElement: () => scrollElement,
    getItemKey,
    estimateSize,
    overscan: 8,
    scrollMargin,
    directDomUpdates: true,
    onChange: (instance) => {
      const totalSize = instance.getTotalSize();
      if (totalSize === lastPinnedTotalSizeRef.current) {
        return;
      }
      lastPinnedTotalSizeRef.current = totalSize;
      syncSendTopLayoutRef.current?.();
      if (suppressTailPinRef.current) {
        return;
      }
      pinScrollToTail();
    },
  });

  // Preserve TanStack Virtual's default scroll-adjustment policy for normal rows, while enabling
  // same-frame scroll-anchor compensation for rows undergoing an async embedded-block height change
  // (Mermaid diagram resolution, MCP App size-changed) above the viewport top edge—even when
  // scrollDirection is "backward".
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
    const now = performance.now();
    const pending = pendingAsyncResizeByKeyRef.current.get(item.key);
    if (pending && now > pending.expiresAt) {
      pendingAsyncResizeByKeyRef.current.delete(item.key);
    }
    const scrollOffsetWithAdj = (instance.scrollOffset ?? 0) + instance.scrollAdjustments;
    const isFirstMeasure = !instance.itemSizeCache.has(item.key);
    return decideVirtualRowScrollAdjustment({
      pendingAsyncResize: pending,
      now,
      isFirstMeasure,
      itemStart: item.start,
      itemEnd: item.end,
      scrollOffsetWithAdj,
      scrollDirection: instance.scrollDirection,
    });
  };

  const getItemKeyRef = useRef(getItemKey);
  getItemKeyRef.current = getItemKey;
  const scrollElementRef = useRef(scrollElement);
  scrollElementRef.current = scrollElement;
  const conversationRenderItemsRef = useRef(conversationRenderItems);
  conversationRenderItemsRef.current = conversationRenderItems;
  const scrollMarginRef = useRef(scrollMargin);
  scrollMarginRef.current = scrollMargin;
  const virtualizerRef = useRef(virtualizer);
  virtualizerRef.current = virtualizer;
  const quoteScrollRequestRef = useRef(quoteScrollRequest);
  quoteScrollRequestRef.current = quoteScrollRequest;
  const quoteScrollCallbacksRef = useRef({
    cancelSendTop,
    releaseTailFollow,
    onProcessGroupManualOpenChange,
    onQuoteScrollHandled,
  });
  quoteScrollCallbacksRef.current = {
    cancelSendTop,
    releaseTailFollow,
    onProcessGroupManualOpenChange,
    onQuoteScrollHandled,
  };

  useLayoutEffect(() => {
    if (!registerSendTopAnchorResolver) {
      return;
    }
    const resolveAnchor: SendTopAnchorResolver = (anchor) => {
      const viewport = scrollElementRef.current;
      if (!viewport) {
        return null;
      }
      const currentMessages = messagesRef.current;
      const currentItems = conversationRenderItemsRef.current;
      const renderIndex = currentItems.findIndex(
        (item) => item.kind === "message" && item.messageIndex === anchor.messageIndex,
      );
      if (renderIndex < 0) {
        return null;
      }
      const rowGapBeforePx = conversationRenderItemGapBeforePxAt(
        renderIndex,
        currentItems,
        currentMessages,
      );
      const currentScrollMargin = scrollMarginRef.current;
      const listEl = sizingRef.current;
      const rowEl = listEl?.querySelector<HTMLElement>(`[data-index="${renderIndex}"]`);
      const messageEl =
        rowEl?.querySelector<HTMLElement>('[data-spirit-surface="message-row"]') ?? null;
      if (messageEl) {
        const viewportRect = viewport.getBoundingClientRect();
        const messageRect = messageEl.getBoundingClientRect();
        const bubbleTopPx = messageRect.top - viewportRect.top + viewport.scrollTop;
        return {
          targetScrollTop: computeSendTopTargetScrollTop({
            bubbleTopPx,
            scrollMarginPx: currentScrollMargin,
            rowGapBeforePx,
          }),
          renderIndex,
          exactDom: true,
        };
      }
      const measurement = virtualizerRef.current.measurementsCache[renderIndex];
      if (!measurement) {
        return null;
      }
      const bubbleTopPx = measurement.start + rowGapBeforePx;
      return {
        targetScrollTop: computeSendTopTargetScrollTop({
          bubbleTopPx,
          scrollMarginPx: currentScrollMargin,
          rowGapBeforePx,
        }),
        renderIndex,
        exactDom: false,
      };
    };
    registerSendTopAnchorResolver(resolveAnchor);
    return () => registerSendTopAnchorResolver(null);
  }, [registerSendTopAnchorResolver]);

  const asyncBlockScrollAnchorValue = useMemo<AsyncBlockScrollAnchorValue>(
    () => ({
      getCachedHeight: (blockKey) => sharedAsyncBlockHeightCache.get(blockKey),
      setCachedHeight: (blockKey, heightPx) => sharedAsyncBlockHeightCache.set(blockKey, heightPx),
      notifyAsyncBlockWillResize: (element) => {
        const viewport = scrollElementRef.current;
        if (!element || !viewport) {
          return;
        }
        const rowEl = element.closest<HTMLElement>("[data-index]");
        const indexAttr = rowEl?.getAttribute("data-index");
        if (!indexAttr) {
          return;
        }
        const rowIndex = Number.parseInt(indexAttr, 10);
        if (!Number.isFinite(rowIndex)) {
          return;
        }
        const rowKey = getItemKeyRef.current(rowIndex);
        const blockTop = element.getBoundingClientRect().top;
        const viewportTop = viewport.getBoundingClientRect().top;
        // When the async block starts above the viewport top edge (either fully above the fold or
        // straddling the top edge while the user reads below it), compensate scrollTop by delta so
        // content below stays visually pinned. When its top is visible inside the viewport, let it
        // expand downward from its anchored top edge without dragging the viewport.
        pendingAsyncResizeByKeyRef.current.set(rowKey, {
          compensate: blockTop < viewportTop,
          expiresAt: performance.now() + ASYNC_BLOCK_RESIZE_COMPENSATION_WINDOW_MS,
        });
      },
    }),
    [],
  );

  // scrollMargin = offset of the list start relative to the scroll viewport top (including shell
  // pt-6/7), otherwise translateY and scrollToIndex would be offset as a whole.
  useLayoutEffect(() => {
    const viewport = scrollElement;
    const listEl = sizingRef.current;
    if (!viewport || !listEl) {
      return;
    }
    const measure = () => {
      const listRect = listEl.getBoundingClientRect();
      const viewportRect = viewport.getBoundingClientRect();
      const next = listRect.top - viewportRect.top + viewport.scrollTop;
      setScrollMargin((current) => (Math.abs(current - next) > 0.5 ? next : current));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(listEl);
    return () => observer.disconnect();
  }, [scrollElement, sessionId, conversationListScopeKey, conversationListRemountEpoch]);

  const quoteScrollNonce = quoteScrollRequest?.nonce ?? null;
  useEffect(() => {
    if (quoteScrollNonce === null) {
      return;
    }
    const request = quoteScrollRequestRef.current;
    if (!request) {
      return;
    }
    const {
      cancelSendTop: cancelSendTopCurrent,
      releaseTailFollow: releaseTailFollowCurrent,
      onProcessGroupManualOpenChange: onProcessGroupManualOpenChangeCurrent,
      onQuoteScrollHandled: onQuoteScrollHandledCurrent,
    } = quoteScrollCallbacksRef.current;
    const found = findRenderIndexForMessageId(
      messagesRef.current,
      conversationRenderItemsRef.current,
      request.messageId,
    );
    if (!found) {
      onQuoteScrollHandledCurrent?.();
      return;
    }
    if (found.processGroupId) {
      onProcessGroupManualOpenChangeCurrent(found.processGroupId, true);
    }
    suppressTailPinRef.current = true;
    cancelSendTopCurrent?.();
    releaseTailFollowCurrent?.();
    virtualizerRef.current.scrollToIndex(found.renderIndex, {
      align: "start",
      behavior: request.behavior,
    });
    const delayMs = request.behavior === "smooth" ? 450 : 50;
    const timer = window.setTimeout(() => {
      suppressTailPinRef.current = false;
      onQuoteScrollHandledCurrent?.();
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
      suppressTailPinRef.current = false;
    };
  }, [quoteScrollNonce]);

  const renderRow = (renderIndex: number): ReactNode => {
    const renderItem = conversationRenderItems[renderIndex];
    if (!renderItem) {
      return null;
    }
    const assistantTurnStart = assistantTurnStartIndexForRenderItem(renderItem, messages);
    const turnActionsHoverRevealed =
      assistantTurnStart !== null && hoveredAssistantTurnStart === assistantTurnStart;

    if (renderItem.kind === "process-group") {
      const anchorMessage = messages[renderItem.messageIndices[0]];
      if (!anchorMessage) {
        return null;
      }
      const showProcessGroupContinue = shouldShowContinueToolbarOnProcessGroup(
        renderItem.messageIndices,
        turnContinue,
        conversationIsBusy === true,
        activeSessionReadOnly,
      );
      const activeExecuteToolCallId = renderItem.activeExecuteToolCallId;
      const moveBackgroundShortcutEligibleForGroup =
        Boolean(activeExecuteToolCallId) &&
        moveBackgroundShortcutTarget?.eligible === true &&
        moveBackgroundShortcutTarget.toolCallId === activeExecuteToolCallId &&
        (moveBackgroundShortcutTarget.sessionId ?? "") === sessionId;
      return (
        <ProcessGroupRow
          renderItem={renderItem}
          messages={messages}
          pendingAuxState={renderItem.running ? conversationPendingAuxState : undefined}
          assistantTurnStart={assistantTurnStart}
          turnActionsHoverRevealed={turnActionsHoverRevealed}
          showProcessGroupContinue={showProcessGroupContinue}
          turnContinue={showProcessGroupContinue ? turnContinue : undefined}
          continueBusy={continueBusy}
          manualOpen={processGroupManualOpen[processGroupManualOpenKey(renderItem.groupId)]}
          playSealAnimation={shouldPlayProcessSealAnimation(renderItem.groupId)}
          moveBackgroundShortcutEligible={moveBackgroundShortcutEligibleForGroup}
          workspaceRoot={workspaceRoot}
          readLocalImagePreviewDataUrl={runtime.readLocalImagePreviewDataUrl}
          readLocalVideoPreviewUrl={runtime.readLocalVideoPreviewUrl}
          readManagedImagePreviewDataUrl={runtime.readManagedImagePreviewDataUrl}
          readManagedVideoPreviewUrl={runtime.readManagedVideoPreviewUrl}
          saveLocalImageAs={runtime.saveLocalImageAs}
          onOpenSubagentViewer={onOpenSubagentViewer}
          onOpenReadFile={onOpenReadFile}
          onOpenPlan={onOpenPlan}
          onAbortShell={handleAbortShell}
          onMoveToBackground={handleMoveToBackground}
          onProcessGroupManualOpenChange={onProcessGroupManualOpenChange}
          onContinueMessage={handleContinueMessage}
          onAssistantTurnPointerEnter={handleAssistantTurnPointerEnter}
          onAssistantTurnPointerLeave={handleAssistantTurnPointerLeave}
        />
      );
    }

    const index = renderItem.messageIndex;
    const message = messages[index];
    if (!message) {
      return null;
    }
    const queuedCanMoveUp = message.queued === true && (queuedBeforeCounts[index] ?? 0) > 0;
    const hiddenByProcessGroup = isMessageHiddenByProcessGroup(conversationRenderItems, index);
    const rewindSelected = rewindDraft?.listIndex === index;
    const showContinueButton =
      turnContinue?.showContinueAtIndex === index &&
      !activeSessionReadOnly &&
      conversationIsBusy !== true;
    // Derived booleans are computed with the full aux (shouldShow… inspects adjacent rows' live
    // state); only MessageCard's pendingAuxState prop is gated by message.pending — live aux only
    // concerns the pending row itself, so non-pending rows get undefined to keep memo from being
    // broken by aux reference changes during streaming.
    const pendingAuxForRow = message.pending ? conversationPendingAuxState : undefined;
    return (
      <MessageCard
        sessionId={sessionId}
        conversationListScopeKey={conversationListScopeKey}
        pendingAuxState={pendingAuxForRow}
        listIndex={index}
        message={message}
        hiddenByProcessGroup={hiddenByProcessGroup}
        externalRowGap
        compactAfterPrevious={false}
        tightenAfterPreviousMeta={false}
        showThinkingCollapsible={shouldShowAssistantThinkingCollapsible(
          message,
          conversationPendingAuxState,
          messages,
          index,
        )}
        thinkingReasoningLive={isAssistantReasoningLive(
          message,
          conversationPendingAuxState,
          messages,
          index,
        )}
        collapseThinkingDuringToolPreview={shouldCollapseThinkingDuringToolPreview(messages, index)}
        turnActionsEligible={messageShowsAssistantTurnActions(message, messages, index)}
        inActiveStreamingTurn={isMessageInActiveStreamingTurn(
          messages,
          index,
          conversationIsBusy === true,
        )}
        canCopyTurn={canCopyAssistantTurn(messages, index)}
        onCopyTurn={handleCopyTurn}
        showContinueButton={showContinueButton}
        continueTarget={showContinueButton ? turnContinue?.continuableMessage : undefined}
        continueBusy={continueBusy}
        rewindSelected={rewindSelected}
        rewindSegments={rewindSelected ? rewindDraft.segments : EMPTY_REWIND_SEGMENTS}
        rewindLocalFileAttachments={
          rewindSelected ? rewindDraft.localFileAttachments : EMPTY_REWIND_LOCAL_FILE_ATTACHMENTS
        }
        rewindRichInputRef={rewindRichInputRef}
        rewindCanSubmit={
          messageRewindComposerEnabled &&
          rewindSelected &&
          (Boolean(segmentsToPlainText(rewindDraft.segments).trim()) ||
            segmentsToAttachments(rewindDraft.segments).length > 0 ||
            rewindDraft.localFileAttachments.length > 0)
        }
        canPickLocalFile={runtime.hostKind === "electron"}
        rewindBusy={runtime.busyAction === "rewind"}
        models={rewindSelected ? models : EMPTY_MODELS}
        providers={rewindSelected ? providers : undefined}
        providerCatalog={rewindSelected ? providerCatalog : undefined}
        activeModel={rewindSelected ? activeModel : EMPTY_ACTIVE_MODEL}
        agentMode={agentMode}
        onContinue={handleContinueMessage}
        onRewindStart={onStartMessageRewind}
        onRewindSegmentsChange={handleRewindSegmentsChange}
        onRewindSubmit={onSubmitMessageRewind}
        onRewindRemoveLocalFileAttachment={onRewindRemoveLocalFileAttachment}
        onRewindPickLocalFile={onRewindPickLocalFile}
        onRewindPaste={onRewindPaste}
        onRewindDragOver={onRewindDragOver}
        onRewindDrop={onRewindDrop}
        onModelSelect={setActiveModel}
        onModelEffortSelect={handleModelEffortSelect}
        onModelModeSelect={handleModelModeSelect}
        onModelThinkingEnabledSelect={runtime.setModelThinkingEnabled}
        onModelServiceTierSelect={runtime.setModelServiceTier}
        onAgentModeChange={onComposerAgentModeChange}
        readManagedImagePreviewDataUrl={runtime.readManagedImagePreviewDataUrl}
        readManagedVideoPreviewUrl={runtime.readManagedVideoPreviewUrl}
        readLocalImagePreviewDataUrl={runtime.readLocalImagePreviewDataUrl}
        readLocalVideoPreviewUrl={runtime.readLocalVideoPreviewUrl}
        saveLocalImageAs={runtime.saveLocalImageAs}
        workspaceRoot={workspaceRoot}
        onOpenSubagentViewer={onOpenSubagentViewer}
        onOpenReadFile={onOpenReadFile}
        onOpenPlan={onOpenPlan}
        onAbortShell={handleAbortShell}
        onMoveToBackground={handleMoveToBackground}
        moveBackgroundShortcutEligible={(() => {
          const target = moveBackgroundShortcutTarget;
          return (
            target?.eligible === true &&
            target.toolCallId === message.tool?.toolCallId &&
            (target.sessionId ?? "") === sessionId
          );
        })()}
        queuedCanMoveUp={queuedCanMoveUp}
        queueActionBusy={runtime.busyAction === "send"}
        onQueueMoveUp={handleQueueMoveUp}
        onQueueSendNow={handleQueueSendNow}
        onQueueDelete={handleQueueDelete}
        conversationIsBusy={conversationIsBusy}
        activeSessionReadOnly={activeSessionReadOnly}
        forkBusy={runtime.busyAction === "fork"}
        turnActionsAlwaysVisible={!conversationIsBusy && turnActionsToolbarHostIndex === index}
        turnActionsHoverRevealed={turnActionsHoverRevealed}
        assistantTurnStartIndex={assistantTurnStart}
        onAssistantTurnPointerEnter={handleAssistantTurnPointerEnter}
        onAssistantTurnPointerLeave={handleAssistantTurnPointerLeave}
        onForkMessage={onForkMessage}
      />
    );
  };

  const virtualItems = virtualizer.getVirtualItems();
  const virtualTotalSize = virtualizer.getTotalSize();

  // Tail-following must synchronously re-pin on every commit where totalSize changes: card height
  // animations cause multiple layout feedback rounds per frame (row-height change → re-measure →
  // re-rendered totalSize), and the browser RO has a loop limit beyond which notifications are
  // deferred to the next frame; relying only on the stream tail's content RO to pin would let some
  // frames paint with unpinned drift (measured 4~17px oscillation — i.e. "while a bottom-pinned
  // card expands, cards shake vertically"). The layout effect runs in the same JS task as this
  // reflow and is unaffected by the RO loop limit; it is a no-op when not tail-following.
  useLayoutEffect(() => {
    syncSendTopLayoutRef.current?.();
    pinScrollToTail();
  }, [virtualTotalSize, pinScrollToTail]);

  return (
    <div
      data-spirit-surface="conversation-list-shell"
      // overflow-x must be clip, not hidden: hidden computes overflow-y as auto, and during
      // streaming virtual rows measure before totalSize commits, briefly overflowing the sizing
      // container, so the shell would flash a native scrollbar and squeeze the layout narrower;
      // clip does not create a scroll container, and x-axis clipping behavior is unchanged.
      className={cn(
        "mx-auto w-full overflow-x-clip pt-6 sm:pt-7",
        CONVERSATION_GUTTER_X,
        CONVERSATION_MESSAGE_LIST_MAX_W,
      )}
    >
      <ToolCallDiffHostProvider value={toolCallDiffHostValue}>
        <ExecuteChildToolsProvider value={executeChildTools}>
          <AsyncBlockScrollAnchorProvider value={asyncBlockScrollAnchorValue}>
            {subagentViewActive && messages.length === 0 ? (
              <p className="text-sm leading-relaxed text-muted-foreground">
                {t("app.subagentViewerEmpty")}
              </p>
            ) : null}
            <div
              key={`${sessionId || "__no-session__"}:${conversationListScopeKey}:e${conversationListRemountEpoch}`}
              // directDomUpdates: container height and row transforms are written directly by the
              // virtualizer; JSX must not set height / translateY again (see the useVirtualizer comment above).
              ref={(el) => {
                sizingRef.current = el;
                virtualizer.containerRef(el);
              }}
              data-spirit-surface="conversation-list"
              className="relative w-full"
            >
              {virtualItems.map((virtualItem) => (
                <div
                  key={virtualItem.key}
                  ref={(el) => {
                    virtualizer.measureElement(el);
                    // For rows mounted mid-scroll, virtual-core skips synchronous measurement
                    // (when isScrolling and no scrollState it only registers RO); measurement and
                    // scrollTop compensation are deferred until after paint.
                    // When not scrolling, measureElement already resizeItem'ed synchronously; do not
                    // call it again.
                    if (el && virtualizer.isScrolling) {
                      virtualizer.resizeItem(virtualItem.index, el.offsetHeight);
                    }
                  }}
                  data-index={virtualItem.index}
                  className="absolute left-0 top-0 w-full"
                  style={{
                    paddingTop: conversationRenderItemGapBeforePxAt(
                      virtualItem.index,
                      conversationRenderItems,
                      messages,
                    ),
                    // translateY (written directly by the virtualizer) makes the row wrapper its own
                    // stacking context, so the in-card z-40 cannot escape to compete with the z-30
                    // rewind overlay; rewind rows must be promoted in z at the wrapper level.
                    ...(rewindDraft &&
                    (() => {
                      const item = conversationRenderItems[virtualItem.index];
                      return (
                        item?.kind === "message" && item.messageIndex === rewindDraft.listIndex
                      );
                    })()
                      ? { zIndex: 40 }
                      : undefined),
                  }}
                >
                  {renderRow(virtualItem.index)}
                </div>
              ))}
            </div>
          </AsyncBlockScrollAnchorProvider>
        </ExecuteChildToolsProvider>
      </ToolCallDiffHostProvider>
    </div>
  );
}
