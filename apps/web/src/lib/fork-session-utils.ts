import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

/** Matches UI fork anchor: completed assistant row with body text or a tool card. */
export function isForkableForkAnchor(message: ConversationMessageSnapshot): boolean {
  if (message.role !== "assistant" || message.pending) {
    return false;
  }
  return Boolean(message.content.trim() || message.tool);
}

export function findLastForkableAssistantMessageId(
  messages: readonly ConversationMessageSnapshot[],
): number | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (isForkableForkAnchor(message)) {
      return message.id;
    }
  }
  return null;
}
