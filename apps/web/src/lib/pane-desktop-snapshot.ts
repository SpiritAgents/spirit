import type {
  ActiveSessionSnapshot,
  DesktopSnapshot,
  PaneSessionSlice,
} from "@spiritagent/api/types";

export function lookupPaneSessionSlice(
  snapshot: DesktopSnapshot | null | undefined,
  sessionId: string,
): PaneSessionSlice | undefined {
  return snapshot?.paneSessions?.[sessionId];
}

export function findShownSession(
  snapshot: DesktopSnapshot | null | undefined,
  sessionId: string,
): ActiveSessionSnapshot | undefined {
  if (snapshot?.activeSession?.sessionId === sessionId) {
    return snapshot.activeSession;
  }
  return lookupPaneSessionSlice(snapshot, sessionId)?.activeSession;
}

/** The empty session a workspace offers for a new conversation: a draft no split pane owns. */
export function isForegroundDraftSession(
  snapshot: DesktopSnapshot | null | undefined,
  sessionId: string,
): boolean {
  const session = findShownSession(snapshot, sessionId);
  return session?.draft === true && !session.paneId;
}

export function isSideChatSession(
  snapshot: DesktopSnapshot | null | undefined,
  sessionId: string,
): boolean {
  return findShownSession(snapshot, sessionId)?.sideChat === true;
}

export function resolvePaneDesktopSnapshot(
  snapshot: DesktopSnapshot | null,
  sessionId: string,
): DesktopSnapshot | null {
  if (!snapshot) {
    return null;
  }

  if (snapshot.activeSession?.sessionId === sessionId) {
    return snapshot;
  }

  const pane = lookupPaneSessionSlice(snapshot, sessionId);
  if (!pane) {
    // The host has not reported this pane's session yet: show it empty rather than project
    // the foreground conversation onto it.
    if (snapshot.paneSessions) {
      return {
        ...snapshot,
        runtimeReady: false,
        activeSession: { sessionId, displayName: "", kind: "stored", readOnly: false },
        conversation: {
          ...snapshot.conversation,
          composerPrediction: undefined,
          messages: [],
          isBusy: false,
        },
      };
    }
    return snapshot;
  }
  if (pane.isForegroundActive) {
    return snapshot;
  }

  // The subagent viewer belongs to the foreground session; slices carry none of their own.
  const { subagentViewer: _foregroundViewer, ...shared } = snapshot;
  return {
    ...shared,
    conversation: pane.conversation,
    ...(pane.activeSession ? { activeSession: pane.activeSession } : {}),
    ...(pane.workspaceRoot ? { workspaceRoot: pane.workspaceRoot } : {}),
    ...(pane.workspaceBinding ? { workspaceBinding: pane.workspaceBinding } : {}),
    ...(pane.git ? { git: pane.git } : {}),
    ...(pane.activeModel
      ? {
          config: {
            ...snapshot.config,
            activeModel: pane.activeModel,
            activeApiKeyConfigured: pane.activeApiKeyConfigured === true,
          },
        }
      : {}),
  };
}
