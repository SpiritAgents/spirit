import type { ConversationMessageSnapshot } from "@spiritagent/api/types";
import { isForkableForkAnchor } from "@spiritagent/sessions/lib/fork-session-utils";

export { isForkableForkAnchor };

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
