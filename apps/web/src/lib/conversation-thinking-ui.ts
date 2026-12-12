import type { ConversationMessageSnapshot } from "@spiritagent/api/types";
import { hasAssistantToolLaterInTurn } from "@spiritagent/sessions/lib/conversation-thinking-ui";

export {
  hasAssistantBodyTextLaterInTurn,
  hasAssistantLiveReasoningLaterInTurn,
  hasAssistantNonTerminalToolInCurrentTurn,
  hasAssistantToolInCurrentTurn,
  hasAssistantToolLaterInTurn,
  isAssistantReasoningLive,
  isStandaloneThinkingMessage,
  shouldShowAssistantThinkingCollapsible,
} from "@spiritagent/sessions/lib/conversation-thinking-ui";

export function shouldCollapseThinkingDuringToolPreview(
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
): boolean {
  return hasAssistantToolLaterInTurn(messages, messageIndex);
}
