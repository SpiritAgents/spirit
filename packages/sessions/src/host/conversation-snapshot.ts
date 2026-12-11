import type { ConversationMessageSnapshot, PendingAssistantAux } from "@spiritagent/api/types";
import { buildVisibleMessageSnapshots } from "./message-snapshots.js";

export interface BuildConversationMessagesInput {
  messages: ConversationMessageSnapshot[];
  livePendingAux?: PendingAssistantAux;
  rewindableMessageIds: ReadonlySet<number>;
}

export class DesktopConversationSnapshotView {
  buildMessagesWithPendingAssistant(
    input: BuildConversationMessagesInput,
  ): ConversationMessageSnapshot[] {
    return buildVisibleMessageSnapshots({
      messages: input.messages,
      livePendingAux: input.livePendingAux,
      rewindableMessageIds: input.rewindableMessageIds,
    });
  }
}
