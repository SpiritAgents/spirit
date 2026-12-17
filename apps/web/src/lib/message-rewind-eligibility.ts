import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

export type MessageRewindStartInput = {
  messageRewindComposerEnabled: boolean;
  message: ConversationMessageSnapshot;
};

export function canStartMessageRewind({
  messageRewindComposerEnabled,
  message,
}: MessageRewindStartInput): boolean {
  return messageRewindComposerEnabled && message.canRewind === true;
}
