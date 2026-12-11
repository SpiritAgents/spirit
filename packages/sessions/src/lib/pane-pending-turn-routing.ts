import type { DesktopSnapshot, PaneSessionSlice } from "@spiritagent/api/types";

/** Foreground session ID when it holds pending approval; otherwise a background pane slice. */
export function resolvePendingApprovalSessionId(
  snapshot: DesktopSnapshot | null | undefined,
): string | undefined {
  if (!snapshot?.conversation.pendingToolApproval) {
    if (!snapshot?.paneSessions) {
      return undefined;
    }
    for (const [sessionId, slice] of Object.entries(snapshot.paneSessions) as Array<
      [string, PaneSessionSlice]
    >) {
      if (slice.conversation.pendingToolApproval && !slice.isForegroundActive) {
        return sessionId;
      }
    }
    return undefined;
  }
  return snapshot.activeSession?.sessionId?.trim() || undefined;
}
