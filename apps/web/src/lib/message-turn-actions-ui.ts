import type { PointerEvent as ReactPointerEvent } from "react";

import {
  displayableCompactionText,
  isStandaloneCompactionMessage,
} from "@/lib/conversation-compaction-ui";
import {
  isAssistantBodyTextMessage,
  isHiddenConversationMessage,
} from "@/lib/conversation-process-groups";
import type { ConversationRenderItem } from "@/lib/conversation-process-groups";
import { resolveTurnContinuePresentation } from "@/lib/conversation-continue-ui";
import { isStandaloneThinkingMessage } from "@/lib/conversation-thinking-ui";
import { isForkableForkAnchor } from "@/lib/fork-session-utils";
import {
  isGenericPendingThinkingStatusText,
  isLivePendingReasoningAux,
  isSubagentStatusSurfaceMessage,
} from "@/lib/subagent-display";
import { formatToolCallSummaryPlainText } from "@/lib/tool-call-display";
import { toolCallPhaseShowsShimmer } from "@spiritagent/sessions/lib/tool-call-shimmer";
import type { ConversationMessageSnapshot, PendingAssistantAux } from "@spiritagent/api/types";

export type ConversationTurnIndex = {
  readonly length: number;
  /** Index of the final user message or manual compaction in `messages`, or `-1` when there is none. */
  readonly activeTurnStart: number;
  readonly currentTurnHasAssistantTool: boolean;
  readonly currentTurnHasNonTerminalTool: boolean;
  readonly lastTurnActionsListIndex: number | null;
  readonly turnStartByIndex: Int32Array;
  /** Latest forkable assistant message through this row in its turn, or -1. */
  readonly forkAnchorByIndex: Int32Array;
  readonly hasLaterAssistantInTurn: Uint8Array;
  readonly hasLaterBodyInTurn: Uint8Array;
  readonly hasLaterToolInTurn: Uint8Array;
  readonly turnActionsEligible: Uint8Array;
  readonly canCopyTurnByIndex: Uint8Array;
};

/** Manual compaction is a one-card turn with no user row. */
export function startsAssistantTurn(message: ConversationMessageSnapshot): boolean {
  return message.role === "user" || message.aux?.manualCompaction === true;
}

function hasCopyableToolSummary(
  messages: readonly ConversationMessageSnapshot[],
  start: number,
  endExclusive: number,
): boolean {
  for (let index = start; index < endExclusive; index += 1) {
    const message = messages[index];
    if (
      message?.role === "assistant" &&
      message.tool &&
      !isHiddenConversationMessage(message) &&
      formatToolCallSummaryPlainText(message.tool).trim()
    ) {
      return true;
    }
  }
  return false;
}

function isTurnActionsEligibleMessage(message: ConversationMessageSnapshot | undefined): boolean {
  return Boolean(
    message &&
    (isAssistantBodyTextMessage(message) || isStandaloneCompactionMessage(message)) &&
    !message.pending &&
    !isSubagentStatusSurfaceMessage(message),
  );
}

/**
 * Precomputes per-message turn boundaries and turn-scoped flags in O(N) once per `messages`
 * snapshot so virtualized row rendering performs strictly O(1) lookups per mounted row.
 */
export function buildConversationTurnIndex(
  messages: readonly ConversationMessageSnapshot[],
): ConversationTurnIndex {
  const n = messages.length;
  const turnStartByIndex = new Int32Array(n);
  const forkAnchorByIndex = new Int32Array(n);
  const hasLaterAssistantInTurn = new Uint8Array(n);
  const hasLaterBodyInTurn = new Uint8Array(n);
  const hasLaterToolInTurn = new Uint8Array(n);
  const turnActionsEligible = new Uint8Array(n);
  const canCopyTurnByIndex = new Uint8Array(n);

  let currentTurnStart = -1;
  let forkAnchor = -1;
  let currentTurnHasAssistantTool = false;
  let currentTurnHasNonTerminalTool = false;
  let turnSegmentStart = 0;
  let turnHasCopyableText = false;

  const flushCopyableSegment = (endExclusive: number) => {
    // Only build localized tool summaries when the turn has no copyable text.
    if (
      turnHasCopyableText ||
      (currentTurnHasAssistantTool &&
        hasCopyableToolSummary(messages, turnSegmentStart, endExclusive))
    ) {
      canCopyTurnByIndex.fill(1, turnSegmentStart, endExclusive);
    }
  };

  for (let index = 0; index < n; index += 1) {
    const message = messages[index];
    if (isHiddenConversationMessage(message)) {
      turnStartByIndex[index] = currentTurnStart;
      forkAnchorByIndex[index] = forkAnchor;
      continue;
    }
    if (!message || message.role === "user") {
      forkAnchor = -1;
    } else if (isForkableForkAnchor(message)) {
      forkAnchor = index;
    }
    forkAnchorByIndex[index] = forkAnchor;
    if (!message) {
      flushCopyableSegment(index);
      turnSegmentStart = index + 1;
      turnHasCopyableText = false;
      turnStartByIndex[index] = currentTurnStart;
      continue;
    }
    if (startsAssistantTurn(message)) {
      flushCopyableSegment(index);
      turnSegmentStart = index;
      turnHasCopyableText = false;
      currentTurnStart = index;
      currentTurnHasAssistantTool = false;
      currentTurnHasNonTerminalTool = false;
    }
    turnStartByIndex[index] = currentTurnStart;
    if (message.role === "assistant") {
      if (message.tool) {
        currentTurnHasAssistantTool = true;
        if (!currentTurnHasNonTerminalTool && toolCallPhaseShowsShimmer(message.tool.phase)) {
          currentTurnHasNonTerminalTool = true;
        }
      }
      if (!turnHasCopyableText && (message.content.trim() || displayableCompactionText(message))) {
        turnHasCopyableText = true;
      }
    }
  }
  flushCopyableSegment(n);

  let seenLaterAssistant = false;
  let seenLaterBody = false;
  let seenLaterTool = false;
  let lastTurnActionsListIndex: number | null = null;

  for (let index = n - 1; index >= 0; index -= 1) {
    const message = messages[index];
    // A /compact card is a complete turn even if another command follows without a user row.
    const standalone = message?.aux?.manualCompaction;
    if (standalone) {
      seenLaterAssistant = false;
      seenLaterBody = false;
      seenLaterTool = false;
    }
    hasLaterAssistantInTurn[index] = seenLaterAssistant ? 1 : 0;
    hasLaterBodyInTurn[index] = seenLaterBody ? 1 : 0;
    hasLaterToolInTurn[index] = seenLaterTool ? 1 : 0;
    if (isHiddenConversationMessage(message)) continue;
    if (!seenLaterAssistant && isTurnActionsEligibleMessage(message)) {
      turnActionsEligible[index] = 1;
      if (lastTurnActionsListIndex === null) {
        lastTurnActionsListIndex = index;
      }
    }
    if (standalone) continue;
    if (!message) {
      seenLaterAssistant = false;
    } else if (message.role === "user") {
      seenLaterAssistant = false;
      seenLaterBody = false;
      seenLaterTool = false;
    } else if (message.role === "assistant") {
      seenLaterAssistant = true;
      if (message.tool) {
        seenLaterTool = true;
      } else if (message.content.trim()) {
        seenLaterBody = true;
      }
    }
  }

  return {
    length: n,
    activeTurnStart: n === 0 ? -1 : currentTurnStart,
    currentTurnHasAssistantTool,
    currentTurnHasNonTerminalTool,
    lastTurnActionsListIndex,
    turnStartByIndex,
    forkAnchorByIndex,
    hasLaterAssistantInTurn,
    hasLaterBodyInTurn,
    hasLaterToolInTurn,
    turnActionsEligible,
    canCopyTurnByIndex,
  };
}

function isLiveReasoningPlaceholderMessage(
  message: ConversationMessageSnapshot,
  pendingAuxState: PendingAssistantAux | undefined,
): boolean {
  return Boolean(
    message.role === "assistant" &&
    message.pending &&
    !message.content.trim() &&
    !message.tool &&
    isLivePendingReasoningAux(pendingAuxState) &&
    pendingAuxState?.kind === "thinking" &&
    pendingAuxState.detailText === undefined,
  );
}

/** O(1) indexed equivalent of `isAssistantReasoningLive` from `@spiritagent/sessions`. */
export function isAssistantReasoningLiveWithTurnIndex(
  message: ConversationMessageSnapshot,
  pendingAuxState: PendingAssistantAux | undefined,
  turnIndex: ConversationTurnIndex,
  messageIndex: number,
): boolean {
  if (message.role !== "assistant" || !message.pending || message.content.trim() || message.tool) {
    return false;
  }
  if (turnIndex.hasLaterBodyInTurn[messageIndex] === 1) {
    return false;
  }
  const thinking = message.aux?.thinking?.trim();
  if (thinking && !isGenericPendingThinkingStatusText(thinking)) {
    return true;
  }
  if (!isLiveReasoningPlaceholderMessage(message, pendingAuxState)) {
    return false;
  }
  const hasNonTerminalToolInCurrentTurn =
    messageIndex > turnIndex.activeTurnStart && turnIndex.currentTurnHasNonTerminalTool;
  return !hasNonTerminalToolInCurrentTurn;
}

/** O(1) indexed equivalent of `shouldShowAssistantThinkingCollapsible` from `@spiritagent/sessions`. */
export function shouldShowAssistantThinkingCollapsibleWithTurnIndex(
  message: ConversationMessageSnapshot,
  pendingAuxState: PendingAssistantAux | undefined,
  messages: readonly ConversationMessageSnapshot[],
  turnIndex: ConversationTurnIndex,
  listIndex: number,
): boolean {
  const hasLaterBody = turnIndex.hasLaterBodyInTurn[listIndex] === 1;
  const thinking = message.aux?.thinking?.trim();
  if (
    hasLaterBody &&
    message.pending &&
    !message.content.trim() &&
    thinking &&
    !isGenericPendingThinkingStatusText(thinking)
  ) {
    return false;
  }
  if (message.role === "user") {
    return false;
  }

  const hasDisplayableThinkingAux = Boolean(
    thinking &&
    !isGenericPendingThinkingStatusText(thinking) &&
    (!message.content.trim() || thinking !== message.content.trim()),
  );
  const isPlaceholder = isLiveReasoningPlaceholderMessage(message, pendingAuxState);
  if (!hasDisplayableThinkingAux && !isPlaceholder) {
    return false;
  }

  const hasLaterTool = turnIndex.hasLaterToolInTurn[listIndex] === 1;

  if (!message.pending && hasDisplayableThinkingAux) {
    const next = messages[listIndex + 1];
    const hasLiveReasoningLater =
      Boolean(next) &&
      next!.role !== "user" &&
      !(next!.role === "assistant" && next!.tool) &&
      !(next!.role === "assistant" && !next!.pending && !next!.tool && next!.content.trim()) &&
      isAssistantReasoningLiveWithTurnIndex(next!, pendingAuxState, turnIndex, listIndex + 1);
    if (hasLiveReasoningLater) {
      if (isStandaloneThinkingMessage(message) && hasLaterTool) {
        return true;
      }
      const hasToolInCurrentTurn =
        listIndex > turnIndex.activeTurnStart && turnIndex.currentTurnHasAssistantTool;
      if (isStandaloneThinkingMessage(message) && !hasToolInCurrentTurn) {
        return true;
      }
      return false;
    }
  }

  const hasNonTerminalToolInCurrentTurn =
    listIndex > turnIndex.activeTurnStart && turnIndex.currentTurnHasNonTerminalTool;
  if (isPlaceholder && hasNonTerminalToolInCurrentTurn) {
    return false;
  }

  if (!hasLaterTool) {
    return true;
  }

  if (isPlaceholder) {
    return false;
  }

  if (hasDisplayableThinkingAux) {
    return true;
  }

  return isAssistantReasoningLiveWithTurnIndex(message, pendingAuxState, turnIndex, listIndex);
}

export function assistantTurnStartIndex(
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
): number {
  for (let index = messageIndex; index >= 0; index -= 1) {
    const message = messages[index];
    if (message && startsAssistantTurn(message) && !isHiddenConversationMessage(message)) {
      return index;
    }
  }
  return -1;
}

/** Any later assistant row in the same turn (tools, thinking, trailing body, etc.). */
export function hasLaterAssistantMessagesInTurn(
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
): boolean {
  if (messages[messageIndex]?.aux?.manualCompaction) return false;
  for (let index = messageIndex + 1; index < messages.length; index += 1) {
    const message = messages[index];
    if (isHiddenConversationMessage(message)) continue;
    if (!message || startsAssistantTurn(message)) {
      break;
    }
    if (message.role === "assistant") {
      return true;
    }
  }
  return false;
}

/** True when the message belongs to the turn currently streaming (not prior completed turns). */
export function isMessageInActiveStreamingTurn(
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
  conversationIsBusy: boolean,
): boolean {
  if (!conversationIsBusy || messages.length === 0) {
    return false;
  }
  const activeTurnStart = assistantTurnStartIndex(messages, messages.length - 1);
  return messageIndex > activeTurnStart;
}

/** Last assistant body-text row in the same user turn (excludes tool/thinking rows). */
export function findLastAssistantBodyTextIndexInTurn(
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
): number | null {
  const turnStart = assistantTurnStartIndex(messages, messageIndex);
  let lastIndex: number | null = null;
  for (let index = turnStart + 1; index < messages.length; index += 1) {
    const message = messages[index];
    if (isHiddenConversationMessage(message)) continue;
    if (!message || startsAssistantTurn(message)) {
      break;
    }
    if (isAssistantBodyTextMessage(message) && isTurnActionsEligibleMessage(message)) {
      lastIndex = index;
    }
  }
  return lastIndex;
}

/** Anchor actions below a trailing summary or the final answer. */
export function messageShowsAssistantTurnActions(
  message: ConversationMessageSnapshot,
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
): boolean {
  if (!isTurnActionsEligibleMessage(message)) {
    return false;
  }
  if (hasLaterAssistantMessagesInTurn(messages, messageIndex)) {
    return false;
  }
  return true;
}

export function findLastAssistantTurnActionsListIndex(
  messages: readonly ConversationMessageSnapshot[],
): number | null {
  let seenLaterAssistant = false;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (isHiddenConversationMessage(message)) continue;
    if (!message || message.role === "user") {
      seenLaterAssistant = false;
      continue;
    }
    if (message.role === "assistant") {
      if (
        (!seenLaterAssistant || message.aux?.manualCompaction) &&
        isTurnActionsEligibleMessage(message)
      ) {
        return index;
      }
      seenLaterAssistant = !message.aux?.manualCompaction;
    }
  }
  return null;
}

/** Continue takes priority over the last answer or summary as the toolbar host. */
export function resolveTurnActionsToolbarHostIndex(
  messages: readonly ConversationMessageSnapshot[],
  renderItems?: readonly ConversationRenderItem[],
  turnIndex?: ConversationTurnIndex,
): number | null {
  const turnContinue = resolveTurnContinuePresentation(messages, renderItems);
  if (turnContinue) {
    return turnContinue.showContinueAtIndex;
  }
  return turnIndex
    ? turnIndex.lastTurnActionsListIndex
    : findLastAssistantTurnActionsListIndex(messages);
}

export function assistantTurnStartIndexForRenderItem(
  renderItem: ConversationRenderItem,
  messages: readonly ConversationMessageSnapshot[],
  turnIndex?: ConversationTurnIndex,
): number | null {
  if (renderItem.kind === "message") {
    const message = messages[renderItem.messageIndex];
    if (!message || message.role === "user") {
      return null;
    }
    if (turnIndex && renderItem.messageIndex >= 0 && renderItem.messageIndex < turnIndex.length) {
      return turnIndex.turnStartByIndex[renderItem.messageIndex]!;
    }
    return assistantTurnStartIndex(messages, renderItem.messageIndex);
  }
  const anchorIndex = renderItem.messageIndices[0] ?? 0;
  if (turnIndex && anchorIndex >= 0 && anchorIndex < turnIndex.length) {
    return turnIndex.turnStartByIndex[anchorIndex]!;
  }
  return assistantTurnStartIndex(messages, anchorIndex);
}

export function shouldClearAssistantTurnHoverForRelatedTurnStart(
  relatedTurnStart: string | null | undefined,
  turnStart: number,
): boolean {
  return relatedTurnStart !== String(turnStart);
}

export function shouldClearAssistantTurnHover(
  event: ReactPointerEvent,
  turnStart: number,
): boolean {
  const next = event.relatedTarget;
  if (!(next instanceof Element)) {
    return shouldClearAssistantTurnHoverForRelatedTurnStart(null, turnStart);
  }
  const nextTurn = next.closest("[data-spirit-fork-turn-start]");
  return shouldClearAssistantTurnHoverForRelatedTurnStart(
    nextTurn?.getAttribute("data-spirit-fork-turn-start") ?? null,
    turnStart,
  );
}

export const MESSAGE_TURN_ACTION_HIDDEN_CLASSES =
  "opacity-0 focus-visible:opacity-100 disabled:opacity-0";
