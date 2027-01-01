import type {
  ConversationMessageSnapshot,
  ConversationMessagesDelta,
  ConversationSnapshot,
  ConversationTailMessageAppend,
  DesktopConversationDelta,
  DesktopSnapshot,
  PaneSessionSlice,
} from "@spiritagent/api/types";

function applyTailAppend(
  existing: ConversationMessageSnapshot,
  append: ConversationTailMessageAppend,
): ConversationMessageSnapshot | undefined {
  if (existing.id !== append.messageId) {
    return undefined;
  }
  let nextAux = existing.aux;
  if (append.thinkingDelta !== undefined) {
    nextAux = {
      ...existing.aux,
      thinking: `${existing.aux?.thinking ?? ""}${append.thinkingDelta}`,
    };
  }
  let nextTool = existing.tool;
  if (append.toolOutputDelta !== undefined) {
    if (!existing.tool) {
      return undefined;
    }
    nextTool = {
      ...existing.tool,
      outputExcerpt: `${existing.tool.outputExcerpt ?? ""}${append.toolOutputDelta}`,
    };
  }
  return {
    ...existing,
    ...(append.contentDelta !== undefined
      ? { content: `${existing.content}${append.contentDelta}` }
      : {}),
    ...(nextAux !== existing.aux ? { aux: nextAux } : {}),
    ...(nextTool !== existing.tool ? { tool: nextTool } : {}),
    ...(append.pending !== undefined ? { pending: append.pending } : {}),
    ...(append.turnCompletedAt !== undefined ? { turnCompletedAt: append.turnCompletedAt } : {}),
    ...(append.canContinue !== undefined ? { canContinue: append.canContinue } : {}),
  };
}

/** Applies a tail-replacement or tail-append delta to one conversation; undefined when inapplicable. */
function applyMessagesDelta(
  current: ConversationSnapshot,
  delta: ConversationMessagesDelta,
): ConversationSnapshot | undefined {
  if (current.revision !== delta.baseRevision) {
    return undefined;
  }
  if (delta.tailAppend) {
    if (
      delta.tailMessages.length !== 0 ||
      delta.totalCount !== current.messages.length ||
      delta.tailAppend.index !== current.messages.length - 1 ||
      delta.fromIndex !== delta.tailAppend.index
    ) {
      return undefined;
    }
    const existingTail = current.messages[delta.tailAppend.index];
    if (!existingTail) {
      return undefined;
    }
    const updatedTail = applyTailAppend(existingTail, delta.tailAppend);
    if (!updatedTail) {
      return undefined;
    }
    const messages = current.messages.slice(0, delta.tailAppend.index);
    messages.push(updatedTail);
    return {
      ...delta.conversationHead,
      revision: delta.revision,
      messages,
    };
  }
  if (delta.fromIndex > current.messages.length) {
    return undefined;
  }
  // A split pane can stream while the foreground only receives a new header.
  // Keep its history reference so the renderer can reuse the reconciled rows.
  let messages = current.messages;
  if (
    delta.fromIndex !== current.messages.length ||
    !Array.isArray(delta.tailMessages) ||
    delta.tailMessages.length !== 0
  ) {
    messages = current.messages.slice(0, delta.fromIndex);
    messages.push(...delta.tailMessages);
  }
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
    ...(delta.snapshotRevision !== undefined ? { snapshotRevision: delta.snapshotRevision } : {}),
    ...(delta.sessionListRevision !== undefined
      ? { sessionListRevision: delta.sessionListRevision }
      : {}),
    ...(delta.git !== undefined ? { git: delta.git } : {}),
    ...(delta.workspaceContentInvalidation !== undefined
      ? { workspaceContentInvalidation: delta.workspaceContentInvalidation }
      : {}),
    conversation,
    ...(paneSessions ? { paneSessions } : {}),
  };
}
