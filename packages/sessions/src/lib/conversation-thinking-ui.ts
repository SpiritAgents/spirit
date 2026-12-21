import {
  isGenericPendingThinkingStatusText,
  isLivePendingReasoningAux,
} from "./subagent-display.js";
import { toolCallPhaseShowsShimmer } from "./tool-call-shimmer.js";
import type { ConversationMessageSnapshot, PendingAssistantAux } from "@spiritagent/api/types";

interface CachedPendingAuxLiveResult {
  kind: PendingAssistantAux["kind"];
  statusText: string | undefined;
  result: boolean;
}

const liveReasoningAuxCache = new WeakMap<PendingAssistantAux, CachedPendingAuxLiveResult>();

function isLiveReasoningPlaceholderAux(pendingAuxState: PendingAssistantAux | undefined): boolean {
  if (
    !pendingAuxState ||
    pendingAuxState.kind !== "thinking" ||
    pendingAuxState.detailText !== undefined
  ) {
    return false;
  }
  const cached = liveReasoningAuxCache.get(pendingAuxState);
  if (
    cached &&
    cached.kind === pendingAuxState.kind &&
    cached.statusText === pendingAuxState.statusText
  ) {
    return cached.result;
  }
  const result = isLivePendingReasoningAux(pendingAuxState);
  liveReasoningAuxCache.set(pendingAuxState, {
    kind: pendingAuxState.kind,
    statusText: pendingAuxState.statusText,
    result,
  });
  return result;
}

interface CurrentTurnSummary {
  readonly lastUserIndex: number;
  readonly hasToolInCurrentTurn: boolean;
  readonly hasNonTerminalToolInCurrentTurn: boolean;
}

interface FullTurnStructure extends CurrentTurnSummary {
  readonly hasBodyAfter: Uint8Array;
  readonly hasToolAfter: Uint8Array;
}

function computeCurrentTurnSummary(
  messages: readonly ConversationMessageSnapshot[],
): CurrentTurnSummary {
  let lastUserIndex = -1;
  let hasToolInCurrentTurn = false;
  let hasNonTerminalToolInCurrentTurn = false;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const candidate = messages[index];
    if (!candidate) {
      continue;
    }
    if (candidate.role === "user") {
      lastUserIndex = index;
      break;
    }
    if (candidate.role === "assistant" && candidate.tool) {
      hasToolInCurrentTurn = true;
      if (!hasNonTerminalToolInCurrentTurn && toolCallPhaseShowsShimmer(candidate.tool.phase)) {
        hasNonTerminalToolInCurrentTurn = true;
      }
    }
  }
  return {
    lastUserIndex,
    hasToolInCurrentTurn,
    hasNonTerminalToolInCurrentTurn,
  };
}

function computeFullTurnStructure(
  messages: readonly ConversationMessageSnapshot[],
): FullTurnStructure {
  const length = messages.length;
  const hasBodyAfter = new Uint8Array(length);
  const hasToolAfter = new Uint8Array(length);
  let seenUserFromEnd = false;
  let lastUserIndex = -1;
  let seenBodyInTurn = false;
  let seenToolInTurn = false;
  let hasToolInCurrentTurn = false;
  let hasNonTerminalToolInCurrentTurn = false;

  for (let index = length - 1; index >= 0; index -= 1) {
    hasBodyAfter[index] = seenBodyInTurn ? 1 : 0;
    hasToolAfter[index] = seenToolInTurn ? 1 : 0;

    const candidate = messages[index];
    if (!candidate) {
      continue;
    }
    if (candidate.role === "user") {
      if (!seenUserFromEnd) {
        seenUserFromEnd = true;
        lastUserIndex = index;
      }
      seenBodyInTurn = false;
      seenToolInTurn = false;
      continue;
    }
    if (candidate.role === "assistant") {
      if (candidate.tool) {
        seenToolInTurn = true;
        if (!seenUserFromEnd) {
          hasToolInCurrentTurn = true;
          if (!hasNonTerminalToolInCurrentTurn && toolCallPhaseShowsShimmer(candidate.tool.phase)) {
            hasNonTerminalToolInCurrentTurn = true;
          }
        }
      } else if (candidate.content.trim()) {
        seenBodyInTurn = true;
      }
    }
  }

  return {
    lastUserIndex,
    hasToolInCurrentTurn,
    hasNonTerminalToolInCurrentTurn,
    hasBodyAfter,
    hasToolAfter,
  };
}

function hasBodyAfterDirect(
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
): boolean {
  if (messageIndex >= messages.length - 1) {
    return false;
  }
  for (let index = Math.max(0, messageIndex + 1); index < messages.length; index += 1) {
    const candidate = messages[index];
    if (!candidate) {
      continue;
    }
    if (candidate.role === "user") {
      break;
    }
    if (candidate.role === "assistant" && !candidate.tool && candidate.content.trim()) {
      return true;
    }
  }
  return false;
}

function hasToolAfterDirect(
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
): boolean {
  if (messageIndex >= messages.length - 1) {
    return false;
  }
  for (let index = Math.max(0, messageIndex + 1); index < messages.length; index += 1) {
    const candidate = messages[index];
    if (!candidate) {
      continue;
    }
    if (candidate.role === "user") {
      break;
    }
    if (candidate.role === "assistant" && candidate.tool) {
      return true;
    }
  }
  return false;
}

function hasBodyAfterAt(
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
  structure: FullTurnStructure | undefined,
): boolean {
  if (structure && messageIndex >= 0 && messageIndex < structure.hasBodyAfter.length) {
    return structure.hasBodyAfter[messageIndex] === 1;
  }
  return hasBodyAfterDirect(messages, messageIndex);
}

function hasToolAfterAt(
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
  structure: FullTurnStructure | undefined,
): boolean {
  if (structure && messageIndex >= 0 && messageIndex < structure.hasToolAfter.length) {
    return structure.hasToolAfter[messageIndex] === 1;
  }
  return hasToolAfterDirect(messages, messageIndex);
}

/**
 * Single-pass O(N) precomputed index for conversation thinking/reasoning UI queries across a
 * message snapshot array, turning per-row render evaluation from O(N^2) into O(N).
 */
export interface ConversationTurnUiIndex {
  readonly messages: readonly ConversationMessageSnapshot[];
  readonly lastUserIndex: number;
  readonly hasToolInCurrentTurn: boolean;
  readonly hasNonTerminalToolInCurrentTurn: boolean;
  readonly isLiveReasoningPlaceholderAux: boolean;
  hasAssistantBodyTextLaterInTurn(messageIndex: number): boolean;
  hasAssistantToolLaterInTurn(messageIndex: number): boolean;
  hasAssistantToolInCurrentTurn(messageIndex: number): boolean;
  hasAssistantNonTerminalToolInCurrentTurn(messageIndex: number): boolean;
  isAssistantReasoningLive(messageIndex: number, pendingAuxState?: PendingAssistantAux): boolean;
  hasAssistantLiveReasoningLaterInTurn(
    messageIndex: number,
    pendingAuxState?: PendingAssistantAux,
  ): boolean;
  shouldStripThinkingAuxNearToolCard(messageIndex: number): boolean;
  shouldShowAssistantThinkingCollapsible(
    messageIndex: number,
    pendingAuxState?: PendingAssistantAux,
  ): boolean;
}

interface InternalConversationTurnUiIndex extends ConversationTurnUiIndex {
  readonly structure: FullTurnStructure;
  readonly boundPendingAuxState: PendingAssistantAux | undefined;
}

export function buildConversationTurnUiIndex(
  messages: readonly ConversationMessageSnapshot[],
  pendingAuxState?: PendingAssistantAux,
): ConversationTurnUiIndex {
  const structure = computeFullTurnStructure(messages);
  const boundLivePlaceholderAux = isLiveReasoningPlaceholderAux(pendingAuxState);

  const indexObj: InternalConversationTurnUiIndex = {
    messages,
    structure,
    boundPendingAuxState: pendingAuxState,
    lastUserIndex: structure.lastUserIndex,
    hasToolInCurrentTurn: structure.hasToolInCurrentTurn,
    hasNonTerminalToolInCurrentTurn: structure.hasNonTerminalToolInCurrentTurn,
    isLiveReasoningPlaceholderAux: boundLivePlaceholderAux,
    hasAssistantBodyTextLaterInTurn(messageIndex: number): boolean {
      return hasBodyAfterAt(messages, messageIndex, structure);
    },
    hasAssistantToolLaterInTurn(messageIndex: number): boolean {
      return hasToolAfterAt(messages, messageIndex, structure);
    },
    hasAssistantToolInCurrentTurn(messageIndex: number): boolean {
      return messageIndex > structure.lastUserIndex && structure.hasToolInCurrentTurn;
    },
    hasAssistantNonTerminalToolInCurrentTurn(messageIndex: number): boolean {
      return messageIndex > structure.lastUserIndex && structure.hasNonTerminalToolInCurrentTurn;
    },
    isAssistantReasoningLive(
      messageIndex: number,
      overridePendingAuxState: PendingAssistantAux | undefined = pendingAuxState,
    ): boolean {
      const message = messages[messageIndex];
      if (!message) {
        return false;
      }
      return isAssistantReasoningLiveWithStructure(
        message,
        overridePendingAuxState,
        messages,
        messageIndex,
        structure,
        overridePendingAuxState === pendingAuxState ? boundLivePlaceholderAux : undefined,
      );
    },
    hasAssistantLiveReasoningLaterInTurn(
      messageIndex: number,
      overridePendingAuxState: PendingAssistantAux | undefined = pendingAuxState,
    ): boolean {
      return hasAssistantLiveReasoningLaterInTurnWithStructure(
        messages,
        messageIndex,
        overridePendingAuxState,
        structure,
        overridePendingAuxState === pendingAuxState ? boundLivePlaceholderAux : undefined,
      );
    },
    shouldStripThinkingAuxNearToolCard(messageIndex: number): boolean {
      const message = messages[messageIndex];
      if (!message) {
        return false;
      }
      return shouldStripThinkingAuxNearToolCard(message, messages, messageIndex, indexObj);
    },
    shouldShowAssistantThinkingCollapsible(
      messageIndex: number,
      overridePendingAuxState: PendingAssistantAux | undefined = pendingAuxState,
    ): boolean {
      const message = messages[messageIndex];
      if (!message) {
        return false;
      }
      return shouldShowAssistantThinkingCollapsibleWithStructure(
        message,
        overridePendingAuxState,
        messages,
        messageIndex,
        structure,
        overridePendingAuxState === pendingAuxState ? boundLivePlaceholderAux : undefined,
      );
    },
  };

  return indexObj;
}

function structureFromOptionalIndex(
  messages: readonly ConversationMessageSnapshot[],
  index: ConversationTurnUiIndex | undefined,
): FullTurnStructure | undefined {
  if (index && index.messages === messages && "structure" in index) {
    return (index as InternalConversationTurnUiIndex).structure;
  }
  return undefined;
}

function precomputedLivePlaceholderAuxFromIndex(
  pendingAuxState: PendingAssistantAux | undefined,
  index: ConversationTurnUiIndex | undefined,
): boolean | undefined {
  if (
    index &&
    "boundPendingAuxState" in index &&
    (index as InternalConversationTurnUiIndex).boundPendingAuxState === pendingAuxState
  ) {
    return index.isLiveReasoningPlaceholderAux;
  }
  return undefined;
}

export function isStandaloneThinkingMessage(
  message: ConversationMessageSnapshot | undefined,
): boolean {
  return Boolean(
    message?.role === "assistant" &&
    !message.tool &&
    !message.content.trim() &&
    message.aux?.thinking?.trim(),
  );
}

export function hasAssistantBodyTextLaterInTurn(
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
  index?: ConversationTurnUiIndex,
): boolean {
  return hasBodyAfterAt(messages, messageIndex, structureFromOptionalIndex(messages, index));
}

function isLiveReasoningPlaceholderMessage(
  message: ConversationMessageSnapshot,
  pendingAuxState: PendingAssistantAux | undefined,
  precomputedLivePlaceholderAux?: boolean,
): boolean {
  if (message.role !== "assistant" || !message.pending || message.tool || message.content.trim()) {
    return false;
  }
  return precomputedLivePlaceholderAux ?? isLiveReasoningPlaceholderAux(pendingAuxState);
}

function isAssistantReasoningLiveWithStructure(
  message: ConversationMessageSnapshot,
  pendingAuxState: PendingAssistantAux | undefined,
  messages: readonly ConversationMessageSnapshot[] | undefined,
  messageIndex: number | undefined,
  structure: FullTurnStructure | undefined,
  precomputedLivePlaceholderAux?: boolean,
): boolean {
  if (message.role !== "assistant" || !message.pending || message.content.trim() || message.tool) {
    return false;
  }
  if (
    messages !== undefined &&
    messageIndex !== undefined &&
    hasBodyAfterAt(messages, messageIndex, structure)
  ) {
    return false;
  }
  const thinking = message.aux?.thinking?.trim();
  if (thinking && !isGenericPendingThinkingStatusText(thinking)) {
    return true;
  }
  const isPlaceholder =
    precomputedLivePlaceholderAux ?? isLiveReasoningPlaceholderAux(pendingAuxState);
  if (!isPlaceholder) {
    return false;
  }
  if (messages !== undefined && messageIndex !== undefined) {
    const turnSummary = structure ?? computeCurrentTurnSummary(messages);
    if (messageIndex > turnSummary.lastUserIndex && turnSummary.hasNonTerminalToolInCurrentTurn) {
      return false;
    }
  }
  return true;
}

/** Pending assistant row still streaming reasoning (before answer body). */
export function isAssistantReasoningLive(
  message: ConversationMessageSnapshot,
  pendingAuxState: PendingAssistantAux | undefined,
  messages?: readonly ConversationMessageSnapshot[],
  messageIndex?: number,
  index?: ConversationTurnUiIndex,
): boolean {
  const structure =
    messages !== undefined && messageIndex !== undefined
      ? structureFromOptionalIndex(messages, index)
      : undefined;
  return isAssistantReasoningLiveWithStructure(
    message,
    pendingAuxState,
    messages,
    messageIndex,
    structure,
    precomputedLivePlaceholderAuxFromIndex(pendingAuxState, index),
  );
}

function hasAssistantLiveReasoningLaterInTurnWithStructure(
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
  pendingAuxState: PendingAssistantAux | undefined,
  structure: FullTurnStructure | undefined,
  precomputedLivePlaceholderAux?: boolean,
): boolean {
  const next = messages[messageIndex + 1];
  if (!next || next.role === "user") {
    return false;
  }
  if (next.role === "assistant" && next.tool) {
    return false;
  }
  if (next.role === "assistant" && !next.pending && !next.tool && next.content.trim()) {
    return false;
  }
  return isAssistantReasoningLiveWithStructure(
    next,
    pendingAuxState,
    messages,
    messageIndex + 1,
    structure,
    precomputedLivePlaceholderAux,
  );
}

/**
 * The very next assistant row is live reasoning with no tool in between — suppress
 * finalized Thought to avoid Thought + Thinking on the same stream. When a tool row
 * is next, pre-tool Thought must stay visible through tool execution.
 */
export function hasAssistantLiveReasoningLaterInTurn(
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
  pendingAuxState: PendingAssistantAux | undefined,
  index?: ConversationTurnUiIndex,
): boolean {
  return hasAssistantLiveReasoningLaterInTurnWithStructure(
    messages,
    messageIndex,
    pendingAuxState,
    structureFromOptionalIndex(messages, index),
    precomputedLivePlaceholderAuxFromIndex(pendingAuxState, index),
  );
}

export function hasAssistantToolLaterInTurn(
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
  index?: ConversationTurnUiIndex,
): boolean {
  return hasToolAfterAt(messages, messageIndex, structureFromOptionalIndex(messages, index));
}

/** Any in-flight tool card in the same user turn (preview / running / pending approval). */
export function hasAssistantNonTerminalToolInCurrentTurn(
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
  index?: ConversationTurnUiIndex,
): boolean {
  if (index && index.messages === messages) {
    return messageIndex > index.lastUserIndex && index.hasNonTerminalToolInCurrentTurn;
  }
  const summary = computeCurrentTurnSummary(messages);
  return messageIndex > summary.lastUserIndex && summary.hasNonTerminalToolInCurrentTurn;
}

export function hasAssistantToolInCurrentTurn(
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
  index?: ConversationTurnUiIndex,
): boolean {
  if (index && index.messages === messages) {
    return messageIndex > index.lastUserIndex && index.hasToolInCurrentTurn;
  }
  const summary = computeCurrentTurnSummary(messages);
  return messageIndex > summary.lastUserIndex && summary.hasToolInCurrentTurn;
}

export function shouldStripThinkingAuxNearToolCard(
  message: ConversationMessageSnapshot,
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
  index?: ConversationTurnUiIndex,
): boolean {
  const thinking = message.aux?.thinking?.trim();
  if (!thinking) {
    return false;
  }
  if (message.tool) {
    return false;
  }
  if (!hasAssistantToolInCurrentTurn(messages, messageIndex, index)) {
    return false;
  }
  return isGenericPendingThinkingStatusText(thinking);
}

function shouldShowAssistantThinkingCollapsibleWithStructure(
  message: ConversationMessageSnapshot,
  pendingAuxState: PendingAssistantAux | undefined,
  messages: readonly ConversationMessageSnapshot[] | undefined,
  listIndex: number | undefined,
  structure: FullTurnStructure | undefined,
  precomputedLivePlaceholderAux?: boolean,
): boolean {
  if (message.role === "user") {
    return false;
  }

  const trimmedContent = message.content.trim();
  const hasContent = trimmedContent.length > 0;
  const thinking = message.aux?.thinking?.trim();
  const hasNonGenericThinking = Boolean(thinking && !isGenericPendingThinkingStatusText(thinking));

  if (
    message.pending &&
    !hasContent &&
    hasNonGenericThinking &&
    messages !== undefined &&
    listIndex !== undefined
  ) {
    if (hasBodyAfterAt(messages, listIndex, structure)) {
      return false;
    }
  }

  const hasDisplayableThinkingAux = Boolean(
    hasNonGenericThinking && (!hasContent || thinking !== trimmedContent),
  );
  const isPlaceholder = isLiveReasoningPlaceholderMessage(
    message,
    pendingAuxState,
    precomputedLivePlaceholderAux,
  );
  if (!hasDisplayableThinkingAux && !isPlaceholder) {
    return false;
  }

  if (messages === undefined || listIndex === undefined) {
    return true;
  }

  let currentTurnSummary: CurrentTurnSummary | undefined = structure;
  const getCurrentTurnSummary = (): CurrentTurnSummary => {
    currentTurnSummary ??= computeCurrentTurnSummary(messages);
    return currentTurnSummary;
  };

  if (
    !message.pending &&
    hasDisplayableThinkingAux &&
    hasAssistantLiveReasoningLaterInTurnWithStructure(
      messages,
      listIndex,
      pendingAuxState,
      structure,
      precomputedLivePlaceholderAux,
    )
  ) {
    const isStandalone =
      message.role === "assistant" && !message.tool && !hasContent && Boolean(thinking);
    // A finalized standalone thinking row (no body text) must stay visible in tool turns, even if live reasoning follows later.
    if (isStandalone && hasToolAfterAt(messages, listIndex, structure)) {
      return true;
    }
    // Abort + continue (no tools): prior standalone Thought must stay visible while the next
    // segment streams live Thinking — deferAfterStream normally prevents this adjacency.
    const turnSummary = getCurrentTurnSummary();
    if (
      isStandalone &&
      !(listIndex > turnSummary.lastUserIndex && turnSummary.hasToolInCurrentTurn)
    ) {
      return true;
    }
    return false;
  }

  if (isPlaceholder) {
    const turnSummary = getCurrentTurnSummary();
    if (listIndex > turnSummary.lastUserIndex && turnSummary.hasNonTerminalToolInCurrentTurn) {
      return false;
    }
  }

  if (!hasToolAfterAt(messages, listIndex, structure)) {
    return true;
  }

  if (isPlaceholder) {
    return false;
  }

  // Keep finalized or in-flight substantive reasoning visible while tools run in the
  // same turn. Only suppress the empty pending placeholder row (see test below).
  if (hasDisplayableThinkingAux) {
    return true;
  }

  return isAssistantReasoningLiveWithStructure(
    message,
    pendingAuxState,
    messages,
    listIndex,
    structure,
    precomputedLivePlaceholderAux,
  );
}

export function shouldShowAssistantThinkingCollapsible(
  message: ConversationMessageSnapshot,
  pendingAuxState: PendingAssistantAux | undefined,
  messages?: readonly ConversationMessageSnapshot[],
  listIndex?: number,
  index?: ConversationTurnUiIndex,
): boolean {
  const structure =
    messages !== undefined && listIndex !== undefined
      ? structureFromOptionalIndex(messages, index)
      : undefined;
  return shouldShowAssistantThinkingCollapsibleWithStructure(
    message,
    pendingAuxState,
    messages,
    listIndex,
    structure,
    precomputedLivePlaceholderAuxFromIndex(pendingAuxState, index),
  );
}
