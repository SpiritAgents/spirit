import type {
  ConversationMessagesDelta,
  ConversationSnapshot,
  DesktopConversationDelta,
  DesktopSnapshot,
  PaneSessionSlice,
} from "../types.js";

/** Applies a tail-replacement delta to one conversation; undefined when inapplicable. */
function applyMessagesDelta(
  current: ConversationSnapshot,
  delta: ConversationMessagesDelta,
): ConversationSnapshot | undefined {
  if (current.revision !== delta.baseRevision) {
    return undefined;
  }
  if (delta.fromIndex > current.messages.length) {
    return undefined;
  }
  const messages = current.messages.slice(0, delta.fromIndex);
  messages.push(...delta.tailMessages);
  if (messages.length !== delta.totalCount) {
    return undefined;
  }
  return {
    ...delta.conversationHead,
    revision: delta.revision,
    messages,
  };
}

/**
 * Applies a delta to the receiver's current snapshot, preserving the identity of unchanged
 * prefix messages so memoized rows do not re-render. Returns undefined when the delta cannot
 * be applied (stale base revision, session mismatch, inconsistent shape); the caller must then
 * resync with a full snapshot.
 */
export function applyConversationDelta(
  current: DesktopSnapshot | undefined,
  delta: DesktopConversationDelta,
): DesktopSnapshot | undefined {
  if (!current) {
    return undefined;
  }
  if ((current.activeSession?.sessionId ?? "") !== delta.sessionId) {
    return undefined;
  }
  const conversation = applyMessagesDelta(current.conversation, delta);
  if (!conversation) {
    return undefined;
  }
  let paneSessions = current.paneSessions;
  if (delta.paneDeltas) {
    if (!paneSessions) {
      return undefined;
    }
    const nextPanes: Record<string, PaneSessionSlice> = { ...paneSessions };
    for (const [sessionId, paneDelta] of Object.entries(delta.paneDeltas)) {
      const slice = paneSessions[sessionId];
      if (!slice) {
        return undefined;
      }
      const paneConversation = applyMessagesDelta(slice.conversation, paneDelta);
      if (!paneConversation) {
        return undefined;
      }
      nextPanes[sessionId] = { ...slice, conversation: paneConversation };
    }
    paneSessions = nextPanes;
  }
  return {
    ...current,
    conversation,
    ...(paneSessions ? { paneSessions } : {}),
  };
}
