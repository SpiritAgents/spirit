import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useTranslation } from "react-i18next";

import { MoveToBackgroundButton } from "@/components/minimal-tool-call-card";
import { AssistantThinkingCollapsible } from "@/components/conversation/conversation-thinking-collapsibles";
import {
  TOOL_CARD_EXPAND_CHEVRON_CLASS,
  TOOL_CARD_HOVER_REVEAL_CLASS,
} from "@/components/tool-call/tool-call-chrome";
import type {
  ReadLocalImagePreview,
  ReadLocalVideoPreview,
} from "@/components/tool-call/tool-call-types";
import {
  AnimatedCollapse,
  AnimatedCollapseContent,
  AnimatedCollapseTrigger,
} from "@spiritagent/ui/animated-collapse";
import { isForegroundExecuteTool } from "@/lib/execute-tool-group";
import { toolCardFileNameDetailClass } from "@/lib/file-tool-lsp-diagnostics-display";
import { formatProcessGroupSummary } from "@/lib/process-summary-format";
import type { ProcessToolCounts } from "@/lib/process-tool-category";
import {
  isAssistantReasoningLive,
  shouldCollapseThinkingDuringToolPreview,
} from "@/lib/conversation-thinking-ui";
import { isGenericPendingThinkingStatusText } from "@/lib/subagent-display";
import { cn } from "@spiritagent/ui/cn";
import type { ConversationMessageSnapshot, PendingAssistantAux } from "@spiritagent/api/types";

/** One frame plus layout buffer so AnimatedCollapse can sync height before collapsing. */
const SEAL_COLLAPSE_LAYOUT_DELAY_MS = 32;

type ReadManagedImagePreview = (reference: string) => Promise<string | null>;
type ReadManagedVideoPreview = (reference: string) => Promise<string | null>;

export function ProcessCardCollapsible({
  groupId,
  messageIndices,
  elidedMessageIndices,
  messages,
  toolCounts,
  pendingAuxState,
  running = false,
  awaitingModel = false,
  failed = false,
  awaitsUser = false,
  activeExecuteToolCallId,
  onMoveToBackground,
  moveBackgroundShortcutEligible,
  manualOpen,
  onManualOpenChange,
  playSealAnimation = false,
  renderToolBlock,
  readManagedImagePreviewDataUrl,
  readManagedVideoPreviewUrl,
  readLocalImagePreviewDataUrl,
  readLocalVideoPreviewUrl,
  localImageBaseDir,
  localImageAllowedRootDir,
}: {
  groupId: string;
  messageIndices: readonly number[];
  elidedMessageIndices?: readonly number[];
  messages: readonly ConversationMessageSnapshot[];
  toolCounts: ProcessToolCounts;
  pendingAuxState?: PendingAssistantAux;
  running?: boolean;
  awaitingModel?: boolean;
  failed?: boolean;
  awaitsUser?: boolean;
  activeExecuteToolCallId?: string;
  onMoveToBackground?: (toolCallId: string) => void;
  moveBackgroundShortcutEligible?: boolean;
  manualOpen?: boolean;
  onManualOpenChange?(open: boolean): void;
  playSealAnimation?: boolean;
  renderToolBlock: (message: ConversationMessageSnapshot, messageIndex: number) => ReactNode;
  readManagedImagePreviewDataUrl: ReadManagedImagePreview;
  readManagedVideoPreviewUrl: ReadManagedVideoPreview;
  readLocalImagePreviewDataUrl?: ReadLocalImagePreview;
  readLocalVideoPreviewUrl?: ReadLocalVideoPreview;
  localImageBaseDir?: string;
  localImageAllowedRootDir?: string;
}) {
  const { t } = useTranslation();
  const elidedSet = useMemo(
    () => (elidedMessageIndices?.length ? new Set(elidedMessageIndices) : null),
    [elidedMessageIndices],
  );
  const renderableIndices = useMemo(
    () =>
      elidedSet
        ? messageIndices.filter((messageIndex) => !elidedSet.has(messageIndex))
        : messageIndices,
    [elidedSet, messageIndices],
  );
  const hasNonElidedExecute = useMemo(
    () =>
      renderableIndices.some((messageIndex) =>
        isForegroundExecuteTool(messages[messageIndex]?.tool),
      ),
    [messages, renderableIndices],
  );
  const summary = formatProcessGroupSummary(t, toolCounts, messages, messageIndices, {
    running,
    failed,
    hasNonElidedExecute,
  });
  const [autoExpanded, setAutoExpanded] = useState(playSealAnimation);
  const [localManualOpen, setLocalManualOpen] = useState(false);
  const manualOpenControlled = manualOpen !== undefined;
  const manualOpenValue = manualOpenControlled ? manualOpen : localManualOpen;
  const setManualOpenValue = useCallback(
    (open: boolean) => {
      if (manualOpenControlled) {
        onManualOpenChange?.(open);
        return;
      }
      setLocalManualOpen(open);
    },
    [manualOpenControlled, onManualOpenChange],
  );
  const setManualOpenValueRef = useRef(setManualOpenValue);
  useLayoutEffect(() => {
    setManualOpenValueRef.current = setManualOpenValue;
  });
  const sealGroupIdRef = useRef(groupId);
  const sealKey = `${groupId}\u0000${playSealAnimation}`;
  const [previousSealKey, setPreviousSealKey] = useState(sealKey);
  if (previousSealKey !== sealKey) {
    setPreviousSealKey(sealKey);
    setAutoExpanded(playSealAnimation);
  }

  // An inner approval or question opens the group; it closes again once answered unless the
  // user took over the expand state in between.
  const [autoOpenedForApproval, setAutoOpenedForApproval] = useState(awaitsUser);
  const [previousApprovalState, setPreviousApprovalState] = useState({ groupId, awaitsUser });
  if (
    previousApprovalState.groupId !== groupId ||
    previousApprovalState.awaitsUser !== awaitsUser
  ) {
    const groupChanged = previousApprovalState.groupId !== groupId;
    setPreviousApprovalState({ groupId, awaitsUser });
    if (groupChanged) {
      setAutoOpenedForApproval(awaitsUser);
    } else if (awaitsUser) {
      if (!manualOpenValue) {
        setAutoOpenedForApproval(true);
      }
    } else if (autoOpenedForApproval) {
      setAutoOpenedForApproval(false);
    }
  }

  // Keyed to the seal edge only: the manual-open callback identity churns with every parent
  // render, and depending on it would rewind the collapse and undo user clicks mid-stream.
  useLayoutEffect(() => {
    sealGroupIdRef.current = groupId;
    if (!playSealAnimation) {
      return;
    }
    queueMicrotask(() => setManualOpenValueRef.current(false));
    const collapseTimer = window.setTimeout(() => {
      if (sealGroupIdRef.current === groupId) {
        setAutoExpanded(false);
      }
    }, SEAL_COLLAPSE_LAYOUT_DELAY_MS);
    return () => {
      window.clearTimeout(collapseTimer);
    };
  }, [groupId, playSealAnimation]);

  const interactive = renderableIndices.length > 0;
  const expanded = interactive && (manualOpenValue || autoExpanded || autoOpenedForApproval);
  const moveToBackground =
    onMoveToBackground && activeExecuteToolCallId ? onMoveToBackground : undefined;

  if (!summary) {
    return null;
  }

  const headerLabel = (
    <span
      className={cn(
        "min-w-0 truncate text-[13px] font-normal tracking-wide",
        running || awaitingModel ? "spirit-thinking-shimmer-text" : "text-muted-foreground",
      )}
    >
      {summary}
      {failed && !running ? (
        <>
          {" "}
          <span className={toolCardFileNameDetailClass}>{t("settings.failed")}</span>
        </>
      ) : null}
    </span>
  );

  return (
    <AnimatedCollapse
      open={expanded}
      onOpenChange={(open) => {
        if (!interactive) {
          return;
        }
        setAutoExpanded(false);
        setAutoOpenedForApproval(false);
        setManualOpenValue(open);
      }}
      className="min-w-0 py-0.5"
      data-process-group-id={groupId}
    >
      <div className="group flex min-w-0 items-center gap-2">
        {interactive ? (
          <ProcessGroupTrigger expanded={expanded}>{headerLabel}</ProcessGroupTrigger>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-1">{headerLabel}</div>
        )}
        {moveToBackground && activeExecuteToolCallId ? (
          <div className="flex shrink-0 items-center gap-0.5">
            <MoveToBackgroundButton
              toolCallId={activeExecuteToolCallId}
              onMoveToBackground={moveToBackground}
              showShortcut={moveBackgroundShortcutEligible === true}
              className={TOOL_CARD_HOVER_REVEAL_CLASS}
            />
          </div>
        ) : null}
      </div>
      {interactive ? (
        <AnimatedCollapseContent className="min-w-0">
          <div className="space-y-3 pt-3">
            {renderableIndices.map((messageIndex) => {
              const message = messages[messageIndex];
              if (!message) {
                return null;
              }

              const thinkingText = message.aux?.thinking?.trim();
              // A provider tool can still be marked running when later reasoning starts streaming.
              const reasoningLive = isAssistantReasoningLive(
                message,
                pendingAuxState,
                messages,
                messageIndex,
              );
              const thinkingNode =
                reasoningLive ||
                (thinkingText && !isGenericPendingThinkingStatusText(thinkingText)) ? (
                  <AssistantThinkingCollapsible
                    message={message}
                    reasoningLive={reasoningLive}
                    collapseDuringToolPreview={
                      reasoningLive &&
                      shouldCollapseThinkingDuringToolPreview(messages, messageIndex)
                    }
                    readManagedImagePreviewDataUrl={readManagedImagePreviewDataUrl}
                    readManagedVideoPreviewUrl={readManagedVideoPreviewUrl}
                    readLocalImagePreviewDataUrl={readLocalImagePreviewDataUrl}
                    readLocalVideoPreviewUrl={readLocalVideoPreviewUrl}
                    localImageBaseDir={localImageBaseDir}
                    localImageAllowedRootDir={localImageAllowedRootDir}
                  />
                ) : null;

              const toolNode = message.tool ? renderToolBlock(message, messageIndex) : null;

              if (!thinkingNode && !toolNode) {
                return null;
              }

              return (
                <div
                  key={`${groupId}-${messageIndex}`}
                  data-conversation-message-id={String(message.id)}
                  className={thinkingNode && toolNode ? "space-y-3" : undefined}
                >
                  {thinkingNode}
                  {toolNode}
                </div>
              );
            })}
          </div>
        </AnimatedCollapseContent>
      ) : null}
    </AnimatedCollapse>
  );
}

export function ProcessGroupTrigger({
  expanded,
  onClick,
  children,
}: {
  expanded: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  const Trigger = onClick ? "button" : AnimatedCollapseTrigger;
  return (
    <Trigger
      type="button"
      aria-expanded={expanded}
      onClick={onClick}
      className={cn(
        "flex min-w-0 flex-1 items-center gap-1 text-start outline-none",
        "cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/50",
      )}
    >
      {children}
      <ChevronRight
        className={cn(TOOL_CARD_EXPAND_CHEVRON_CLASS, expanded ? "rotate-90" : "rtl:rotate-180")}
        aria-hidden
        strokeWidth={1.75}
      />
    </Trigger>
  );
}
