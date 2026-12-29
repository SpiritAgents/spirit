import type { ConversationRenderItem } from "./conversation-process-groups.js";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

export type TurnContinuePresentation = {
  continuableMessage: ConversationMessageSnapshot;
  showContinueAtIndex: number;
};

function lastUserMessageIndex(messages: readonly ConversationMessageSnapshot[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user" && messages[index]?.sender?.kind !== "internal") {
      return index;
    }
  }
  return -1;
}

function lastVisibleRenderItemAnchorAfter(
  renderItems: readonly ConversationRenderItem[],
  lastUser: number,
): number | undefined {
  for (let index = renderItems.length - 1; index >= 0; index -= 1) {
    const item = renderItems[index];
    if (!item) {
      continue;
    }
    if (item.kind === "message") {
      if (item.messageIndex > lastUser) {
        return item.messageIndex;
      }
      break;
    }
    const lastInGroup = item.messageIndices[item.messageIndices.length - 1];
    if (lastInGroup === undefined) {
      continue;
    }
    if (lastInGroup > lastUser) {
      return lastInGroup;
    }
    break;
  }
  return undefined;
}

/** The Continue / Fork toolbar is attached after the last visible assistant row of the current turn. */
export function resolveTurnContinuePresentation(
  messages: readonly ConversationMessageSnapshot[],
  renderItems?: readonly ConversationRenderItem[],
  sourceMessages: readonly ConversationMessageSnapshot[] = messages,
): TurnContinuePresentation | undefined {
  const lastUser = lastUserMessageIndex(messages);
  if (lastUser < 0 || lastUser === messages.length - 1) {
    return undefined;
  }

  // The host validates the target id even when replay deduplication hid that row.
  const sourceLastUser =
    sourceMessages === messages ? lastUser : lastUserMessageIndex(sourceMessages);
  for (let index = sourceMessages.length - 1; index > sourceLastUser; index -= 1) {
    const message = sourceMessages[index];
    if (message?.canContinue === true) {
      return {
        continuableMessage: message,
        showContinueAtIndex:
          (renderItems ? lastVisibleRenderItemAnchorAfter(renderItems, lastUser) : undefined) ??
          messages.length - 1,
      };
    }
  }
  return undefined;
}

export function shouldShowContinueToolbarOnProcessGroup(
  messageIndices: readonly number[],
  turnContinue: TurnContinuePresentation | undefined,
  conversationIsBusy: boolean,
  activeSessionReadOnly: boolean,
): boolean {
  if (!turnContinue || conversationIsBusy || activeSessionReadOnly) {
    return false;
  }
  return messageIndices.includes(turnContinue.showContinueAtIndex);
}
