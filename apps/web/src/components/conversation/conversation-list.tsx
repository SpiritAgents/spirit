import { useTranslation } from "react-i18next";

import { WorkedGroupCollapsible } from "./worked-group";
import { rangeWithQuote, useMeasureConversationRow } from "./conversation-row-virtualization";
import { ProcessCardCollapsible } from "@/components/process-card-collapsible";
import { ToolCallDiffHostProvider } from "@/components/tool-call-diff-host-context";
import { ExecuteChildToolsProvider } from "@/components/tool-call/execute-child-tools-context";
import { GeneratedImagePreviewHost } from "@/components/tool-call/generated-media-tool-card";
import { ToolCallCollapsible } from "@/components/tool-call/tool-call-collapsible";
import type {
  ComposerLocalFileAttachmentView,
  ComposerRichInputHandle,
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
  type ConversationRenderItem,
} from "@/lib/conversation-process-groups";
import { PROCESS_TOOL_CATEGORY_ORDER } from "@/lib/process-tool-category";
import {
  assistantTurnStartIndexForRenderItem,
  buildConversationTurnIndex,
  isAssistantReasoningLiveWithTurnIndex,
  resolveTurnActionsToolbarHostIndex,
  shouldClearAssistantTurnHover,
  shouldShowAssistantThinkingCollapsibleWithTurnIndex,
} from "@/lib/message-turn-actions-ui";
import { copyTextToClipboard } from "@/lib/copy-text-to-clipboard";
import { formatAssistantTurnCopyText } from "@/lib/message-turn-copy";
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
import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { elementScroll, useVirtualizer } from "@tanstack/react-virtual";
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

function GroupContinue({
  turnContinue,
  continueBusy,
  onContinueMessage,
  turnActionsHoverRevealed,
}: Pick<ProcessGroupRowProps, "continueBusy" | "onContinueMessage" | "turnActionsHoverRevealed"> & {
  turnContinue: TurnContinuePresentation;
}) {
  return (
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
  );
}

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
        onAbortShell={onAbortShell}
      />
    ),
    [
      onAbortShell,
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
      data-spirit-message-pending={
        renderItem.running || renderItem.awaitingModel ? "true" : "false"
      }
      data-spirit-fork-turn-start={assistantTurnStart ?? undefined}
      onPointerEnter={assistantTurnStart === null ? undefined : handlePointerEnter}
      onPointerLeave={assistantTurnStart === null ? undefined : handlePointerLeave}
      className="scroll-mt-4 flex w-full justify-start"
    >
      <div data-spirit-surface="message-assistant" className="min-w-0 w-full">
        <ProcessCardCollapsible
          groupId={renderItem.groupId}
          messageIndices={renderItem.messageIndices}
          elidedMessageIndices={renderItem.elidedMessageIndices}
          messages={messages}
          toolCounts={renderItem.toolCounts}
          pendingAuxState={pendingAuxState}
          running={renderItem.running}
          awaitingModel={renderItem.awaitingModel}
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
          <GroupContinue
            turnContinue={turnContinue}
            continueBusy={continueBusy}
            onContinueMessage={onContinueMessage}
            turnActionsHoverRevealed={turnActionsHoverRevealed}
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
    prev.awaitingModel !== next.awaitingModel ||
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
  pauseTailFollow?: (durationMs: number) => void;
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
  onOpenSubagentViewer: ((toolCallId: string) => void) | undefined;
  onOpenReadFile: ((target: EditorFileTarget) => void) | undefined;
  onStartMessageRewind: (message: ConversationMessageSnapshot, listIndex: number) => void;
  onSubmitMessageRewind: () => void;
  onRewindRemoveLocalFileAttachment: (path: string) => void;
  onRewindPickLocalFile: () => void;
  onRewindPaste: (event: import("react").ClipboardEvent<HTMLTextAreaElement>) => void;
  onRewindDragOver: (event: import("react").DragEvent<HTMLElement>) => void;
  onRewindDrop: (event: import("react").DragEvent<HTMLElement>) => void;
  onForkMessage: (message: ConversationMessageSnapshot, listIndex: number) => void;
  moveBackgroundShortcutTarget?: MoveBackgroundShortcutTarget;
};

export function ConversationList({
  messages,
  conversationRenderItems,
  executeChildTools,
  pinScrollToTail,
  releaseTailFollow,
  pauseTailFollow,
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
  onOpenSubagentViewer,
  onOpenReadFile,
  onStartMessageRewind,
  onSubmitMessageRewind,
  onRewindRemoveLocalFileAttachment,
  onRewindPickLocalFile,
  onRewindPaste,
  onRewindDragOver,
  onRewindDrop,
  onForkMessage,
  moveBackgroundShortcutTarget,
}: ConversationListProps) {
  const { t } = useTranslation();
  const [hoveredAssistantTurnStart, setHoveredAssistantTurnStart] = useState<number | null>(null);
  const turnIndex = useMemo(() => buildConversationTurnIndex(messages), [messages]);
  const turnActionsToolbarHostIndex = useMemo(
    () => resolveTurnActionsToolbarHostIndex(messages, conversationRenderItems, turnIndex),
    [conversationRenderItems, messages, turnIndex],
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

  const [prevConversationIsBusy, setPrevConversationIsBusy] = useState(conversationIsBusy);
  if (prevConversationIsBusy !== conversationIsBusy) {
    setPrevConversationIsBusy(conversationIsBusy);
    if (conversationIsBusy && hoveredAssistantTurnStart !== null) {
      setHoveredAssistantTurnStart(null);
    }
  }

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
      readHostTextFile: runtime.readHostTextFile,
    }),
    [runtime.readHostTextFile],
  );

  const sizingRef = useRef<HTMLDivElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);

  // The list's DOM is attached before its layout effects, but the ancestor ScrollArea ref
  // is not. Resolve the viewport from our own node so surface remounts bind the virtualizer
  // before paint instead of showing an empty message area while waiting for another frame.
  useLayoutEffect(() => {
    setScrollElement(
      sizingRef.current?.closest<HTMLElement>("[data-slot=scroll-area-viewport]") ?? null,
    );
  }, []);

  const getItemKey = useCallback(
    (index: number) => {
      const item = conversationRenderItems[index];
      if (!item) {
        return index;
      }
      if (item.kind !== "message") {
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

  const quoteTarget = useMemo(
    () =>
      quoteScrollRequest
        ? findRenderIndexForMessageId(
            messages,
            conversationRenderItems,
            quoteScrollRequest.messageId,
          )
        : null,
    [messages, conversationRenderItems, quoteScrollRequest],
  );
  const quoteGroupIndex = quoteTarget?.workedGroupId ? quoteTarget.renderIndex : undefined;
  const rangeExtractor = useMemo(() => rangeWithQuote(quoteGroupIndex), [quoteGroupIndex]);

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
    rangeExtractor,
    getScrollElement: () => scrollElement,
    getItemKey,
    estimateSize,
    overscan: 8,
    scrollMargin,
    // Update row positions and container height before pinning in the same animation frame.
    directDomUpdates: true,
    scrollToFn: (offset, options, instance) => {
      // A resize adjustment runs before directDomUpdates publishes the new height.
      // Near the tail, the browser would clamp the adjusted offset to the old scroll range.
      if (sizingRef.current && (options.adjustments ?? 0) > 0) {
        sizingRef.current.style.height = `${instance.getTotalSize()}px`;
      }
      elementScroll(offset, options, instance);
    },
    onChange: (instance) => {
      // Scroll-only notifications near the bottom must not pull the reader to the end.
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

  const rowKeyOf = useCallback((element: HTMLElement) => {
    const indexAttr = element.closest<HTMLElement>("[data-index]")?.getAttribute("data-index");
    const rowIndex = Number.parseInt(indexAttr ?? "", 10);
    return Number.isFinite(rowIndex) ? getItemKeyRef.current(rowIndex) : undefined;
  }, []);

  const asyncBlockScrollAnchorValue = useMemo<AsyncBlockScrollAnchorValue>(
    () => ({
      getCachedHeight: (blockKey) => sharedAsyncBlockHeightCache.get(blockKey),
      setCachedHeight: (blockKey, heightPx) => sharedAsyncBlockHeightCache.set(blockKey, heightPx),
      notifyAsyncBlockWillResize: (element) => {
        const viewport = scrollElementRef.current;
        const rowKey = element ? rowKeyOf(element) : undefined;
        if (!element || !viewport || rowKey === undefined) {
          return;
        }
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
      notifyAsyncBlockWillGrow: (element, durationMs) => {
        const rowKey = rowKeyOf(element);
        if (rowKey !== undefined) {
          pendingAsyncResizeByKeyRef.current.set(rowKey, {
            compensate: false,
            expiresAt: performance.now() + durationMs,
          });
        }
        pauseTailFollow?.(durationMs);
      },
    }),
    [pauseTailFollow, rowKeyOf],
  );

  const showSubagentEmptyNotice = subagentViewActive && conversationRenderItems.length === 0;

  // scrollMargin = offset of the list start relative to the scroll viewport top (including shell
  // pt-6/7), otherwise translateY and scrollToIndex would be offset as a whole. Observe only the
  // viewport (never the growing listEl) so streaming height growth does not trigger layout reads.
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
    return () => observer.disconnect();
  }, [
    scrollElement,
    sessionId,
    conversationListScopeKey,
    conversationListRemountEpoch,
    showSubagentEmptyNotice,
  ]);

  const setContainerRef = useCallback((el: HTMLDivElement | null) => {
    sizingRef.current = el;
    virtualizerRef.current.containerRef(el);
  }, []);

  const measureRowElement = useMeasureConversationRow(virtualizer);

  const notifyQuoteScrollHandled = useEffectEvent(() => {
    onQuoteScrollHandled?.();
  });

  const quoteWorkedGroup = quoteTarget?.workedGroupId;
  const quoteNeedsOpen =
    quoteWorkedGroup !== undefined &&
    !processGroupManualOpen[processGroupManualOpenKey(quoteWorkedGroup)];
  const runQuoteScroll = useEffectEvent(() => {
    if (!quoteScrollRequest) {
      return undefined;
    }
    const found = quoteTarget;
    if (found?.workedGroupId && quoteNeedsOpen) {
      onProcessGroupManualOpenChange(found.workedGroupId, true);
      return;
    }
    if (!found) {
      onQuoteScrollHandled?.();
      return undefined;
    }
    if (found.processGroupId) {
      onProcessGroupManualOpenChange(found.processGroupId, true);
    }
    suppressTailPinRef.current = true;
    cancelSendTop?.();
    releaseTailFollow?.();
    const { behavior } = quoteScrollRequest;
    let timer: number;
    let cancelled = false;
    const scroll = () => {
      if (cancelled) return;
      if (found.childIndex !== undefined) {
        const child = sizingRef.current?.querySelector<HTMLElement>(
          `[data-index="${found.renderIndex}"] [data-worked-index="${found.childIndex}"]`,
        );
        child?.scrollIntoView({ block: "start", behavior });
      } else {
        virtualizer.scrollToIndex(found.renderIndex, { align: "start", behavior });
      }
      timer = window.setTimeout(
        () => {
          suppressTailPinRef.current = false;
          notifyQuoteScrollHandled();
        },
        behavior === "smooth" ? 450 : 50,
      );
    };
    // Wait until the outer disclosure no longer clips the target. Scrolling while
    // clipped would scroll the overflow-hidden content instead of the viewport.
    if (found.childIndex !== undefined) {
      const group = sizingRef.current?.querySelector(
        `[data-index="${found.renderIndex}"] [data-slot="animated-collapse-content"]`,
      );
      const animations = group?.getAnimations?.() ?? [];
      void Promise.allSettled(animations.map((animation) => animation.finished)).then(scroll);
    } else {
      scroll();
    }
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      suppressTailPinRef.current = false;
    };
  });

  const quoteScrollNonce = quoteScrollRequest?.nonce ?? null;
  useEffect(() => {
    if (quoteScrollNonce === null) {
      return;
    }
    return runQuoteScroll();
  }, [quoteScrollNonce, quoteNeedsOpen]);

  const renderRow = (
    renderItem: ConversationRenderItem | undefined,
    insideWorked = false,
  ): ReactNode => {
    if (!renderItem) {
      return null;
    }
    const assistantTurnStart = assistantTurnStartIndexForRenderItem(
      renderItem,
      messages,
      turnIndex,
    );
    const turnActionsHoverRevealed =
      assistantTurnStart !== null && hoveredAssistantTurnStart === assistantTurnStart;

    if (renderItem.kind === "worked-group") {
      const expanded =
        processGroupManualOpen[processGroupManualOpenKey(renderItem.groupId)] === true;
      const showContinue =
        turnContinue &&
        shouldShowContinueToolbarOnProcessGroup(
          renderItem.messageIndices,
          turnContinue,
          conversationIsBusy === true,
          activeSessionReadOnly,
        );
      return (
        <div
          id={renderItem.groupId}
          data-spirit-surface="message-row"
          data-spirit-message-role="assistant"
        >
          <WorkedGroupCollapsible
            group={renderItem}
            expanded={expanded}
            onOpenChange={(open) => onProcessGroupManualOpenChange(renderItem.groupId, open)}
            messages={messages}
            viewport={scrollElement}
            renderRow={(item) => renderRow(item, true)}
            quoteIndex={
              quoteWorkedGroup === renderItem.groupId ? quoteTarget?.childIndex : undefined
            }
          />
          {showContinue && turnContinue ? (
            <GroupContinue
              turnContinue={turnContinue}
              continueBusy={continueBusy}
              onContinueMessage={handleContinueMessage}
              turnActionsHoverRevealed={turnActionsHoverRevealed}
            />
          ) : null}
        </div>
      );
    }
    if (renderItem.kind === "process-group") {
      const anchorMessage = messages[renderItem.messageIndices[0]];
      if (!anchorMessage) {
        return null;
      }
      const showProcessGroupContinue =
        !insideWorked &&
        shouldShowContinueToolbarOnProcessGroup(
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
          pendingAuxState={renderItem.awaitingModel ? conversationPendingAuxState : undefined}
          assistantTurnStart={assistantTurnStart}
          turnActionsHoverRevealed={turnActionsHoverRevealed}
          showProcessGroupContinue={showProcessGroupContinue}
          turnContinue={showProcessGroupContinue ? turnContinue : undefined}
          continueBusy={continueBusy}
          manualOpen={
            processGroupManualOpen[processGroupManualOpenKey(renderItem.groupId)] ??
            (insideWorked ? false : undefined)
          }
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
    const forkAnchorIndex = turnIndex.forkAnchorByIndex[index]!;
    const rewindSelected = rewindDraft?.listIndex === index;
    const showContinueButton =
      !insideWorked &&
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
        hiddenByProcessGroup={false}
        externalRowGap
        compactAfterPrevious={false}
        tightenAfterPreviousMeta={false}
        showThinkingCollapsible={shouldShowAssistantThinkingCollapsibleWithTurnIndex(
          message,
          conversationPendingAuxState,
          messages,
          turnIndex,
          index,
        )}
        thinkingReasoningLive={isAssistantReasoningLiveWithTurnIndex(
          message,
          conversationPendingAuxState,
          turnIndex,
          index,
        )}
        collapseThinkingDuringToolPreview={turnIndex.hasLaterToolInTurn[index] === 1}
        turnActionsEligible={turnIndex.turnActionsEligible[index] === 1}
        inActiveStreamingTurn={
          conversationIsBusy === true && turnIndex.length > 0 && index > turnIndex.activeTurnStart
        }
        canCopyTurn={turnIndex.canCopyTurnByIndex[index] === 1}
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
        readManagedImagePreviewDataUrl={runtime.readManagedImagePreviewDataUrl}
        readManagedVideoPreviewUrl={runtime.readManagedVideoPreviewUrl}
        readLocalImagePreviewDataUrl={runtime.readLocalImagePreviewDataUrl}
        readLocalVideoPreviewUrl={runtime.readLocalVideoPreviewUrl}
        saveLocalImageAs={runtime.saveLocalImageAs}
        workspaceRoot={workspaceRoot}
        onOpenSubagentViewer={onOpenSubagentViewer}
        onOpenReadFile={onOpenReadFile}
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
        forkAnchor={forkAnchorIndex >= 0 ? messages[forkAnchorIndex] : undefined}
        forkAnchorIndex={forkAnchorIndex}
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

  // ResizeObserver may defer notifications for animated rows. Pin before this commit paints.
  useLayoutEffect(() => {
    syncSendTopLayoutRef.current?.();
    pinScrollToTail();
  }, [virtualTotalSize, pinScrollToTail]);

  const list = (
    <div
      data-spirit-surface="conversation-list-shell"
      // overflow-x-hidden would create a vertical scroll container while rows are measured.
      className={cn(
        "mx-auto w-full overflow-x-clip pt-6 sm:pt-7",
        CONVERSATION_GUTTER_X,
        CONVERSATION_MESSAGE_LIST_MAX_W,
      )}
    >
      <ToolCallDiffHostProvider value={toolCallDiffHostValue}>
        <ExecuteChildToolsProvider value={executeChildTools}>
          <AsyncBlockScrollAnchorProvider value={asyncBlockScrollAnchorValue}>
            {showSubagentEmptyNotice ? (
              <p className="text-sm leading-relaxed text-muted-foreground">
                {t("app.subagentViewerEmpty")}
              </p>
            ) : null}
            <div
              key={`${sessionId || "__no-session__"}:${conversationListScopeKey}:e${conversationListRemountEpoch}`}
              // The virtualizer and its scrollToFn own container height and row transforms.
              ref={setContainerRef}
              data-spirit-surface="conversation-list"
              className="relative w-full"
            >
              {virtualItems.map((virtualItem) => (
                <div
                  key={virtualItem.key}
                  ref={measureRowElement}
                  data-index={virtualItem.index}
                  className="absolute left-0 top-0 w-full"
                  style={{
                    paddingTop: conversationRenderItemGapBeforePxAt(
                      virtualItem.index,
                      conversationRenderItems,
                      messages,
                    ),
                    // A transformed row creates a stacking context. Raise the row above the rewind overlay.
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
                  {renderRow(conversationRenderItems[virtualItem.index])}
                </div>
              ))}
            </div>
          </AsyncBlockScrollAnchorProvider>
        </ExecuteChildToolsProvider>
      </ToolCallDiffHostProvider>
    </div>
  );
  return (
    <GeneratedImagePreviewHost
      scopeKey={`${sessionId}:${conversationListScopeKey}`}
      saveLocalImageAs={runtime.saveLocalImageAs}
    >
      {list}
    </GeneratedImagePreviewHost>
  );
}
