import type { ActiveSessionSnapshot, DesktopSnapshot, PaneSessionSlice } from "@/types";

export function lookupPaneSessionSlice(
  snapshot: DesktopSnapshot | null | undefined,
  sessionPath: string,
): PaneSessionSlice | undefined {
  return snapshot?.paneSessions?.[sessionPath];
}

/** What the host reports about a session shown in the foreground or in a split pane. */
export function findShownSession(
  snapshot: DesktopSnapshot | null | undefined,
  sessionPath: string,
): ActiveSessionSnapshot | undefined {
  if (snapshot?.activeSession?.filePath === sessionPath) {
    return snapshot.activeSession;
  }
  return lookupPaneSessionSlice(snapshot, sessionPath)?.activeSession;
}

/** The empty session a workspace offers for a new conversation: a draft no split pane owns. */
export function isForegroundDraftSession(
  snapshot: DesktopSnapshot | null | undefined,
  sessionPath: string,
): boolean {
  const session = findShownSession(snapshot, sessionPath);
  return session?.draft === true && !session.paneId;
}

export function isSideChatSession(
  snapshot: DesktopSnapshot | null | undefined,
  sessionPath: string,
): boolean {
  return findShownSession(snapshot, sessionPath)?.sideChat === true;
}

export function resolvePaneDesktopSnapshot(
  snapshot: DesktopSnapshot | null,
  sessionPath: string,
): DesktopSnapshot | null {
  if (!snapshot) {
    return null;
  }

  if (snapshot.activeSession?.filePath === sessionPath) {
    return snapshot;
  }

  const pane = lookupPaneSessionSlice(snapshot, sessionPath);
  if (!pane) {
    // The host has not reported this pane's session yet: show it empty rather than project
    // the foreground conversation onto it.
    if (snapshot.paneSessions && Object.keys(snapshot.paneSessions).length > 0) {
      return {
        ...snapshot,
        activeSession: { filePath: sessionPath, displayName: "", kind: "stored", readOnly: false },
        conversation: {
          ...snapshot.conversation,
          messages: [],
          isBusy: false,
        },
        composerSessionKey: sessionPath,
      };
    }
    return snapshot;
  }
  if (pane.isForegroundActive) {
    return snapshot;
  }

  return {
    ...snapshot,
    conversation: pane.conversation,
    ...(pane.activeSession ? { activeSession: pane.activeSession } : {}),
    composerSessionKey: pane.composerSessionKey,
    ...(pane.workspaceRoot ? { workspaceRoot: pane.workspaceRoot } : {}),
    ...(pane.workspaceBinding ? { workspaceBinding: pane.workspaceBinding } : {}),
    ...(pane.git ? { git: pane.git } : {}),
    ...(pane.activeModel
      ? {
          config: {
            ...snapshot.config,
            activeModel: pane.activeModel,
          },
        }
      : {}),
  };
}

export function resolvePaneIsEmptySession(
  snapshot: DesktopSnapshot | null,
  sessionPath: string,
): boolean {
  const paneSnapshot = resolvePaneDesktopSnapshot(snapshot, sessionPath);
  if (!paneSnapshot) {
    return true;
  }
  return paneSnapshot.conversation.messages.length === 0;
}
