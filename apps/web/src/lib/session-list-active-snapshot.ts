import type { DesktopSnapshot, SessionListItem } from "@spiritagent/api/types";

/**
 * Keep the active session's sidebar title and activity in sync with its snapshot.
 * Background sessions still come from listSessions; the active snapshot is authoritative here.
 */
export function patchActiveSessionSnapshotInList(
  list: SessionListItem[],
  snapshot: Pick<DesktopSnapshot, "activeSession" | "conversation">,
): SessionListItem[] | null {
  const sessionId = snapshot.activeSession?.sessionId;
  const displayName = snapshot.activeSession?.displayName;
  if (!sessionId || displayName === undefined) {
    return null;
  }

  const isBusy = snapshot.conversation.isBusy;
  const isBlocked =
    isBusy &&
    (snapshot.conversation.pendingToolApproval !== undefined ||
      snapshot.conversation.pendingQuestions !== undefined);

  let next: SessionListItem[] | null = null;
  for (let index = 0; index < list.length; index++) {
    const session = list[index]!;
    if (
      session.sessionId !== sessionId ||
      (session.displayName === displayName &&
        session.isBusy === (isBusy ? true : undefined) &&
        session.isBlocked === (isBlocked ? true : undefined))
    ) {
      continue;
    }

    // Most streaming updates leave the sidebar unchanged.
    next ??= list.slice();
    const patched = { ...session, displayName };
    if (isBusy) {
      patched.isBusy = true;
    } else {
      delete patched.isBusy;
    }
    if (isBlocked) {
      patched.isBlocked = true;
    } else {
      delete patched.isBlocked;
    }
    next[index] = patched;
  }
  return next;
}
