import type { ConversationRenderItem } from "./conversation-process-groups.js";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

export type TurnContinuePresentation = {
  continuableMessage: ConversationMessageSnapshot;
  /** List index where the turn action toolbar (Continue / Fork) should render. */
  showContinueAtIndex: number;
};

function lastUserMessageIndex(messages: readonly ConversationMessageSnapshot[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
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
): TurnContinuePresentation | undefined {
  let continuableMessage: ConversationMessageSnapshot | undefined;
  const lastUser = lastUserMessageIndex(messages);
  if (lastUser < 0) {
    return undefined;
  }

  let lastIndexInTurn = lastUser;
  for (let index = lastUser + 1; index < messages.length; index += 1) {
    const message = messages[index];
    if (!message) {
      continue;
    }
    lastIndexInTurn = index;
    if (message.canContinue === true) {
      continuableMessage = message;
    }
  }

  if (!continuableMessage) {
    return undefined;
  }

  const showContinueAtIndex =
    (renderItems ? lastVisibleRenderItemAnchorAfter(renderItems, lastUser) : undefined) ??
    lastIndexInTurn;

  return {
    continuableMessage,
    showContinueAtIndex,
  };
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
