import type { ConversationMessageSnapshot } from "@spiritagent/api/types";
import {
  isSubagentStatusSurfaceText,
  stripSubagentSpinnerPrefix,
} from "@spiritagent/sessions/lib/subagent-display";

export {
  isGenericPendingThinkingStatusText,
  isLivePendingReasoningAux,
  isSubagentStatusSurfaceText,
  parsePendingSubagentStatusText,
  stripSubagentSpinnerPrefix,
} from "@spiritagent/sessions/lib/subagent-display";

/** Placeholder compaction aux before summary text arrives (e.g. `| Compacting…`). */
export function isGenericPendingCompactionStatusText(text: string | undefined): boolean {
  const normalized = text?.trim();
  if (!normalized) {
    return false;
  }
  const withoutSpinner = stripSubagentSpinnerPrefix(normalized);
  return withoutSpinner === "Compacting…";
}

export function isSubagentStatusSurfaceMessage(
  message: ConversationMessageSnapshot | undefined,
): boolean {
  return Boolean(
    message?.role === "assistant" && !message.tool && isSubagentStatusSurfaceText(message.content),
  );
}
