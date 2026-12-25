import type { ConversationRenderItem } from "@/lib/conversation-process-groups";
import { generatedMediaLayout } from "@/lib/generated-media-layout";
import {
  conversationRenderItemGapBeforePx,
  shouldTightenAfterPreviousRenderItem,
  shouldTightenBodyAfterPreviousMeta,
  shouldTightenMetaAfterPreviousBody,
} from "@/lib/message-card-spacing";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

// Estimate error = virtual-core first-measure compensation = the perceptible jump when scrolling
// up manually (the compensation writes scrollTop synchronously while row positions update
// asynchronously through React, so a missed frame shows up as a jump), so estimates must stay
// close to measured values: process-group is measured in the collapsed state (the expanded state
// is covered by the measured-size cache); numbers come from long-session demo measurements.
// The message-row body estimate excludes pb-3: virtual row spacing is carried by paddingTop, and
// MessageCard uses externalRowGap.
const PROCESS_GROUP_BODY_ESTIMATE_PX = 20;
const USER_MESSAGE_BODY_ESTIMATE_PX = 56;
const TOOL_MESSAGE_BODY_ESTIMATE_PX = 40;
const MCP_APP_CARD_BODY_ESTIMATE_PX = 340;
// Media cards have a 28rem max width, 0.5rem grid gap and 0.25rem vertical padding per side.
const MEDIA_CARD_WIDTH_PX = 448;
const MEDIA_CARD_GAP_PX = 8;
const ASSISTANT_BODY_ESTIMATE_PX = 241;
const ASSISTANT_META_BODY_ESTIMATE_PX = 80;
const FALLBACK_BODY_ESTIMATE_PX = 120;

function gapBeforePxForRenderIndex(
  index: number,
  items: readonly ConversationRenderItem[],
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
): number {
  const previousItem = items[index - 1];
  const message = messages[messageIndex];
  if (!message) {
    return 0;
  }
  return conversationRenderItemGapBeforePx({
    isFirst: index === 0,
    tightenAfterPreviousMeta: shouldTightenAfterPreviousRenderItem(previousItem, message, messages),
    tightenBodyAfterPreviousMeta: shouldTightenBodyAfterPreviousMeta(
      previousItem,
      message,
      messages,
    ),
    tightenMetaAfterPreviousBody: shouldTightenMetaAfterPreviousBody(
      previousItem,
      message,
      messages,
    ),
  });
}

function bodyEstimateForMessage(message: ConversationMessageSnapshot): number {
  if (message.role === "user") {
    return USER_MESSAGE_BODY_ESTIMATE_PX;
  }
  if (message.tool) {
    if (message.tool.artifact) {
      const { assets, aspectRatio } = generatedMediaLayout(message.tool);
      if (!assets.length) return TOOL_MESSAGE_BODY_ESTIMATE_PX;
      const width =
        assets.length === 1 ? MEDIA_CARD_WIDTH_PX : (MEDIA_CARD_WIDTH_PX - MEDIA_CARD_GAP_PX) / 2;
      const rows = Math.ceil(assets.length / 2);
      return Math.round(rows * (width / aspectRatio + MEDIA_CARD_GAP_PX));
    }
    return message.tool.mcpApp
      ? TOOL_MESSAGE_BODY_ESTIMATE_PX + MCP_APP_CARD_BODY_ESTIMATE_PX
      : TOOL_MESSAGE_BODY_ESTIMATE_PX;
  }
  if (message.content.trim()) {
    return ASSISTANT_BODY_ESTIMATE_PX;
  }
  return ASSISTANT_META_BODY_ESTIMATE_PX;
}

export function conversationRenderItemGapBeforePxAt(
  index: number,
  items: readonly ConversationRenderItem[],
  messages: readonly ConversationMessageSnapshot[],
): number {
  const item = items[index];
  if (!item) {
    return 0;
  }
  const messageIndex = item.kind === "process-group" ? item.messageIndices[0] : item.messageIndex;
  if (messageIndex === undefined) {
    return 0;
  }
  return gapBeforePxForRenderIndex(index, items, messages, messageIndex);
}

export function estimateConversationRenderItemHeight(
  index: number,
  items: readonly ConversationRenderItem[],
  messages: readonly ConversationMessageSnapshot[],
): number {
  const item = items[index];
  if (!item) {
    return FALLBACK_BODY_ESTIMATE_PX;
  }

  if (item.kind === "process-group") {
    const anchorIndex = item.messageIndices[0];
    const anchor = anchorIndex === undefined ? undefined : messages[anchorIndex];
    const gap = anchor ? gapBeforePxForRenderIndex(index, items, messages, anchorIndex) : 0;
    return gap + PROCESS_GROUP_BODY_ESTIMATE_PX;
  }

  const message = messages[item.messageIndex];
  if (!message) {
    return FALLBACK_BODY_ESTIMATE_PX;
  }

  const gap = gapBeforePxForRenderIndex(index, items, messages, item.messageIndex);
  return gap + bodyEstimateForMessage(message);
}
