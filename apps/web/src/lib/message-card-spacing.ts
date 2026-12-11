import type { ConversationMessageSnapshot } from "@spiritagent/api/types";
import type { ConversationRenderItem } from "./conversation-process-groups.js";
import { resolveMessageForRenderSpacing } from "./conversation-process-groups.js";
import { isSubagentStatusSurfaceMessage } from "./subagent-display.js";
import { isMinimalToolCallMessage } from "./tool-call-display.js";

export function isGrayMetaLeadingMessage(
  message: ConversationMessageSnapshot | undefined,
): boolean {
  if (!message || message.role !== "assistant") {
    return false;
  }
  if (isSubagentStatusSurfaceMessage(message)) {
    return true;
  }
  if (message.tool) {
    return isMinimalToolCallMessage(message);
  }
  if (message.content.trim()) {
    return false;
  }
  // A pending row without body or tool renders at most the live Thinking placeholder, which
  // keeps the meta rhythm before its reasoning text arrives.
  return Boolean(
    message.pending ||
    message.aux?.thinking?.trim() ||
    message.aux?.compaction?.trim() ||
    message.aux?.finishTaskNotice?.trim(),
  );
}

export function isGrayMetaTrailingMessage(
  message: ConversationMessageSnapshot | undefined,
): boolean {
  if (!message || message.role !== "assistant") {
    return false;
  }
  if (isSubagentStatusSurfaceMessage(message)) {
    return true;
  }
  if (message.content.trim()) {
    return false;
  }
  if (message.tool) {
    return isMinimalToolCallMessage(message);
  }
  return Boolean(
    message.aux?.thinking?.trim() ||
    message.aux?.compaction?.trim() ||
    message.aux?.finishTaskNotice?.trim(),
  );
}

export function shouldTightenAfterPreviousMetaMessage(
  previous: ConversationMessageSnapshot | undefined,
  current: ConversationMessageSnapshot,
): boolean {
  return isGrayMetaTrailingMessage(previous) && isGrayMetaLeadingMessage(current);
}

export function shouldTightenAfterPreviousRenderItem(
  previousItem: ConversationRenderItem | undefined,
  current: ConversationMessageSnapshot,
  messages: readonly ConversationMessageSnapshot[],
): boolean {
  if (previousItem?.kind === "process-group") {
    return isGrayMetaLeadingMessage(current);
  }
  return shouldTightenAfterPreviousMetaMessage(
    resolveMessageForRenderSpacing(previousItem, messages),
    current,
  );
}

/** Assistant body text right after gray meta (process group, tool row, Thought, notices). */
export function shouldTightenBodyAfterPreviousMeta(
  previousItem: ConversationRenderItem | undefined,
  current: ConversationMessageSnapshot,
  messages: readonly ConversationMessageSnapshot[],
): boolean {
  if (current.role !== "assistant" || current.tool || !current.content.trim()) {
    return false;
  }
  if (previousItem?.kind === "process-group") {
    return true;
  }
  return isGrayMetaTrailingMessage(resolveMessageForRenderSpacing(previousItem, messages));
}

/** Gray meta (process group anchor, tool row, Thought, notices) right after assistant body text. */
export function shouldTightenMetaAfterPreviousBody(
  previousItem: ConversationRenderItem | undefined,
  current: ConversationMessageSnapshot,
  messages: readonly ConversationMessageSnapshot[],
): boolean {
  if (previousItem?.kind !== "message" || !isGrayMetaLeadingMessage(current)) {
    return false;
  }
  const previous = messages[previousItem.messageIndex];
  return Boolean(previous?.role === "assistant" && !previous.tool && previous.content.trim());
}

// Row spacing is self-contained: after virtualization, adjacent-sibling margin collapse no
// longer applies, so the inter-row gap is folded into the next row's paddingTop (measured by
// measureElement).
// normal = 24px; within an assistant turn, gray meta next to gray meta or body text = 12px, the
// same rhythm as tool rows inside a group; the first row is covered by the shell's pt-6/7.
const CONVERSATION_ROW_GAP_NORMAL_PX = 24;
const CONVERSATION_ROW_GAP_COMPACT_PX = 12;

export function conversationRenderItemGapBeforePx(options: {
  isFirst: boolean;
  tightenAfterPreviousMeta: boolean;
  tightenBodyAfterPreviousMeta: boolean;
  tightenMetaAfterPreviousBody: boolean;
}): number {
  if (options.isFirst) {
    return 0;
  }
  if (
    options.tightenAfterPreviousMeta ||
    options.tightenBodyAfterPreviousMeta ||
    options.tightenMetaAfterPreviousBody
  ) {
    return CONVERSATION_ROW_GAP_COMPACT_PX;
  }
  return CONVERSATION_ROW_GAP_NORMAL_PX;
}
