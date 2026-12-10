import type { MutableRefObject } from "react";

export type ConversationAbortShortcutTarget = {
  eligible: boolean;
  sessionId?: string;
};

export type ConversationAbortShortcutTargetRef = MutableRefObject<ConversationAbortShortcutTarget>;

export function countVisiblePaneSessions(
  snapshot:
    | {
        activeSession?: { sessionId?: string };
        paneSessions?: Record<string, unknown>;
      }
    | null
    | undefined,
): number {
  if (!snapshot?.paneSessions) {
    return 1;
  }
  const keys = Object.keys(snapshot.paneSessions);
  const activeSessionId = snapshot.activeSession?.sessionId;
  if (activeSessionId && !(activeSessionId in snapshot.paneSessions)) {
    return keys.length + 1;
  }
  return Math.max(1, keys.length);
}
