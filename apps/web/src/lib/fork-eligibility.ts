import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

export function isForkableAssistantMessage(message: ConversationMessageSnapshot): boolean {
  return (
    message.role === "assistant" &&
    !message.pending &&
    Boolean(
      message.content.trim() ||
      message.tool ||
      message.aux?.thinking?.trim() ||
      message.aux?.compaction?.trim(),
    )
  );
}

export type ForkSessionEligibilityInput = {
  conversationBusy: boolean;
  forkBusy: boolean;
  hasForkableAssistantMessage: boolean;
};

export type SideChatEligibilityInput = ForkSessionEligibilityInput & {
  sideChatBusy: boolean;
};

export function canForkSession({
  conversationBusy,
  forkBusy,
  hasForkableAssistantMessage,
}: ForkSessionEligibilityInput): boolean {
  if (forkBusy || conversationBusy) {
    return false;
  }
  return hasForkableAssistantMessage;
}

export function canBeginSideChat({
  sideChatBusy,
  ...forkInput
}: SideChatEligibilityInput): boolean {
  if (sideChatBusy) {
    return false;
  }
  return canForkSession(forkInput);
}
