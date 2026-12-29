import type { PendingAssistantAux } from "@spiritagent/api/types";
import type { SessionBundle } from "./session-bundle.js";
import { parsePendingSubagentStatusText } from "./message-ordering.js";

export function syncLivePendingAuxSnapshot(input: {
  pendingAux: PendingAssistantAux | undefined;
  activeBundle: SessionBundle;
}): void {
  // Promotion can deliver buffered text together with begin-assistant-response.
  // Let the queued events create their segment before projecting that snapshot.
  if (input.pendingAux?.kind === "compacting" && input.activeBundle.runtime?.needsProjection())
    return;
  if (input.pendingAux && !parsePendingSubagentStatusText(input.pendingAux.statusText)) {
    const auxText = input.pendingAux.detailText?.trim();
    if (auxText) {
      const alreadyFinalized = input.activeBundle.messageTimeline.hasFinalizedAuxInActiveSegment(
        input.pendingAux.kind,
        auxText,
      );
      const skipDuplicatePendingThinking =
        input.pendingAux.kind === "thinking" &&
        input.activeBundle.messageTimeline.hasPendingThinkingAuxInActiveSegment(auxText);
      if (!alreadyFinalized && !skipDuplicatePendingThinking) {
        input.activeBundle.messageTimeline.updatePendingAssistantAux(
          input.pendingAux.kind,
          auxText,
        );
      }
    }
  }
}
