import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

/** Content of the last assistant body message in the latest turn; empty when that turn produced no reply text. */
export function latestTurnFinalReply(messages: readonly ConversationMessageSnapshot[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role === "user") {
      break;
    }
    if (!message.tool && message.content.trim()) {
      return message.content;
    }
  }
  return "";
}
