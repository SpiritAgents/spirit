import { groupCompletedWork, type WorkedGroup } from "./conversation-worked-groups.js";
import {
  buildProcessItems,
  type ConversationProcessItem,
} from "@spiritagent/sessions/lib/process-groups";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

export {
  isAssistantBodyTextMessage,
  isHiddenConversationMessage,
  isProcessEligibleMetaMessage,
  type ConversationProcessGroupRenderItem,
  type ConversationProcessItem,
} from "@spiritagent/sessions/lib/process-groups";
export type ConversationRenderItem = ConversationProcessItem | WorkedGroup;

export function buildConversationRenderItems(
  messages: readonly ConversationMessageSnapshot[],
  scopeKey: string,
  options?: Parameters<typeof buildProcessItems>[2],
): ConversationRenderItem[] {
  return groupCompletedWork(messages, buildProcessItems(messages, scopeKey, options), scopeKey);
}

function messageIndexInSealedProcessGroup(
  renderItems: readonly ConversationRenderItem[],
  messageIndex: number,
): ConversationRenderItem | undefined {
  return renderItems.find(
    (item) => item.kind !== "message" && item.messageIndices.includes(messageIndex),
  );
}

export function isMessageHiddenByProcessGroup(
  renderItems: readonly ConversationRenderItem[],
  messageIndex: number,
): boolean {
  return messageIndexInSealedProcessGroup(renderItems, messageIndex) !== undefined;
}

/** Map a message id to the virtualizer render index (process-group rows consume multiple messages). */
export function findRenderIndexForMessageId(
  messages: readonly { id: number }[],
  renderItems: readonly ConversationRenderItem[],
  messageId: number,
): {
  renderIndex: number;
  processGroupId?: string;
  workedGroupId?: string;
  childIndex?: number;
} | null {
  const messageIndex = messages.findIndex((message) => message.id === messageId);
  if (messageIndex < 0) {
    return null;
  }
  for (let renderIndex = 0; renderIndex < renderItems.length; renderIndex += 1) {
    const item = renderItems[renderIndex];
    if (!item) {
      continue;
    }
    if (item.kind === "message" && item.messageIndex === messageIndex) {
      return { renderIndex };
    }
    if (item.kind === "worked-group" && item.messageIndices.includes(messageIndex)) {
      const childIndex = item.children.findIndex((child) =>
        child.kind === "message"
          ? child.messageIndex === messageIndex
          : child.messageIndices.includes(messageIndex),
      );
      const child = item.children[childIndex];
      return {
        renderIndex,
        workedGroupId: item.groupId,
        childIndex,
        ...(child?.kind === "process-group" ? { processGroupId: child.groupId } : {}),
      };
    }
    if (item.kind === "process-group" && item.messageIndices.includes(messageIndex)) {
      return { renderIndex, processGroupId: item.groupId };
    }
  }
  return null;
}

export function resolveMessageForRenderSpacing(
  item: ConversationRenderItem | undefined,
  messages: readonly ConversationMessageSnapshot[],
): ConversationMessageSnapshot | undefined {
  if (!item) {
    return undefined;
  }
  if (item.kind === "message") {
    return messages[item.messageIndex];
  }
  const lastIndex = item.messageIndices[item.messageIndices.length - 1];
  return lastIndex === undefined ? undefined : messages[lastIndex];
}
