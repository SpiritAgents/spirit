import { isHiddenConversationMessage } from "@/lib/conversation-process-groups";
import { displayableCompactionText } from "@/lib/conversation-compaction-ui";
import { assistantTurnStartIndex, startsAssistantTurn } from "@/lib/message-turn-actions-ui";
import { formatToolCallSummaryPlainText } from "@/lib/tool-call-display";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

export function assistantTurnMessageIndices(
  messages: readonly ConversationMessageSnapshot[],
  anchorIndex: number,
): number[] {
  if (messages[anchorIndex]?.aux?.manualCompaction) return [anchorIndex];
  const turnStart = assistantTurnStartIndex(messages, anchorIndex);
  const indices: number[] = [];
  for (let index = turnStart + 1; index < messages.length; index += 1) {
    const message = messages[index];
    if (isHiddenConversationMessage(message)) continue;
    if (!message || startsAssistantTurn(message)) {
      break;
    }
    if (message.role === "assistant") {
      indices.push(index);
    }
  }
  return indices;
}

export function formatAssistantMessageCopySegments(message: ConversationMessageSnapshot): string[] {
  const segments: string[] = [];
  const compaction = displayableCompactionText(message);
  if (compaction) {
    segments.push(compaction);
  }
  const content = message.content.trim();
  if (content) {
    segments.push(content);
  }
  if (message.tool) {
    segments.push(formatToolCallSummaryPlainText(message.tool));
  }
  return segments;
}

export function formatAssistantTurnCopyText(
  messages: readonly ConversationMessageSnapshot[],
  anchorIndex: number,
): string {
  const indices = assistantTurnMessageIndices(messages, anchorIndex);
  const parts: string[] = [];
  for (const index of indices) {
    const message = messages[index];
    if (!message) {
      continue;
    }
    parts.push(...formatAssistantMessageCopySegments(message));
  }
  return parts.join("\n\n");
}

export function canCopyAssistantTurn(
  messages: readonly ConversationMessageSnapshot[],
  anchorIndex: number,
): boolean {
  return formatAssistantTurnCopyText(messages, anchorIndex).trim().length > 0;
}
