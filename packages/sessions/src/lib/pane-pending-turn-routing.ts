import type { DesktopSnapshot, PaneSessionSlice, PendingQuestionsSnapshot } from "../types.js";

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

/** Foreground session ID when it holds pending questions; otherwise a background pane slice. */
export function resolvePendingQuestionsSessionId(
  snapshot: DesktopSnapshot | null | undefined,
): string | undefined {
  if (!snapshot?.conversation.pendingQuestions) {
    if (!snapshot?.paneSessions) {
      return undefined;
    }
    for (const [sessionId, slice] of Object.entries(snapshot.paneSessions) as Array<
      [string, PaneSessionSlice]
    >) {
      if (slice.conversation.pendingQuestions && !slice.isForegroundActive) {
        return sessionId;
      }
    }
    return undefined;
  }
  return snapshot.activeSession?.sessionId?.trim() || undefined;
}

export function resolvePendingQuestionsSnapshot(
  snapshot: DesktopSnapshot | null | undefined,
  sessionId?: string,
): PendingQuestionsSnapshot | null | undefined {
  if (!snapshot) {
    return null;
  }
  const trimmed = sessionId?.trim();
  if (!trimmed || snapshot.activeSession?.sessionId === trimmed) {
    return snapshot.conversation.pendingQuestions ?? null;
  }
  return snapshot.paneSessions?.[trimmed]?.conversation.pendingQuestions ?? null;
}
