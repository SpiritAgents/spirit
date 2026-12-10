import type {
  ConversationMessageSnapshot,
  ConversationMessagesDelta,
  ConversationSnapshot,
  ConversationTailMessageAppend,
  DesktopConversationDelta,
  DesktopGitSnapshot,
  DesktopSnapshot,
  PaneSessionSlice,
  WorkspaceContentInvalidation,
} from "./types.js";

/**
 * Structural equality for plain JSON-shaped snapshot data. A missing key and an explicit
 * `undefined` value are treated as equal (matches how snapshots are built with conditional
 * spreads). References are compared first, so cached subtrees compare in O(1).
 */
function deepEqualPlain(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  const aIsArray = Array.isArray(a);
  if (aIsArray !== Array.isArray(b)) {
    return false;
  }
  if (aIsArray && Array.isArray(b)) {
    if (a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualPlain(a[i], b[i])) {
        return false;
      }
    }
    return true;
  }
  const aObj = a as Record<string, unknown>;
  const bObj = b as Record<string, unknown>;
  const aKeys = Object.keys(aObj);
  const bKeys = Object.keys(bObj);
  for (let i = 0; i < aKeys.length; i += 1) {
    const key = aKeys[i]!;
    const av = aObj[key];
    const bv = bObj[key];
    if (av === bv || (av === undefined && bv === undefined)) {
      continue;
    }
    if (!deepEqualPlain(av, bv)) {
      return false;
    }
  }
  for (let i = 0; i < bKeys.length; i += 1) {
    const key = bKeys[i]!;
    if (key in aObj) {
      continue;
    }
    if (bObj[key] !== undefined) {
      return false;
    }
  }
  return true;
}

/** Checks whether two objects are equal ignoring one specific key. */
function deepEqualExceptKey(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  skipKey: string,
): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  for (let i = 0; i < aKeys.length; i += 1) {
    const key = aKeys[i]!;
    if (key === skipKey) {
      continue;
    }
    const av = a[key];
    const bv = b[key];
    if (av === bv || (av === undefined && bv === undefined)) {
      continue;
    }
    if (!deepEqualPlain(av, bv)) {
      return false;
    }
  }
  for (let i = 0; i < bKeys.length; i += 1) {
    const key = bKeys[i]!;
    if (key === skipKey || key in a) {
      continue;
    }
    if (b[key] !== undefined) {
      return false;
    }
  }
  return true;
}

/**
 * Attempts to represent a tail-message update as an append-only chunk delta so streaming into
 * a large (30–512KB) tail message sends only the newly appended suffix instead of resending
 * the full message on every 33ms tick.
 */
function tryBuildTailAppend(
  index: number,
  prev: ConversationMessageSnapshot,
  next: ConversationMessageSnapshot,
): ConversationTailMessageAppend | undefined {
  if (prev.id !== next.id || prev.role !== next.role) {
    return undefined;
  }
  if (typeof prev.content !== "string" || typeof next.content !== "string") {
    return undefined;
  }
  if (!next.content.startsWith(prev.content)) {
    return undefined;
  }
  const contentDelta =
    next.content.length > prev.content.length ? next.content.slice(prev.content.length) : undefined;

  let thinkingDelta: string | undefined;
  if (prev.aux !== next.aux) {
    if (!next.aux) {
      return undefined;
    }
    const prevThinking = prev.aux?.thinking ?? "";
    const nextThinking = next.aux.thinking ?? "";
    if (!nextThinking.startsWith(prevThinking)) {
      return undefined;
    }
    if (
      !deepEqualExceptKey(
        (prev.aux ?? {}) as unknown as Record<string, unknown>,
        next.aux as unknown as Record<string, unknown>,
        "thinking",
      )
    ) {
      return undefined;
    }
    if (nextThinking.length > prevThinking.length) {
      thinkingDelta = nextThinking.slice(prevThinking.length);
    }
  }

  let toolOutputDelta: string | undefined;
  if (prev.tool !== next.tool) {
    if (!prev.tool || !next.tool) {
      return undefined;
    }
    const prevOutput = prev.tool.outputExcerpt ?? "";
    const nextOutput = next.tool.outputExcerpt ?? "";
    if (!nextOutput.startsWith(prevOutput)) {
      return undefined;
    }
    if (
      !deepEqualExceptKey(
        prev.tool as unknown as Record<string, unknown>,
        next.tool as unknown as Record<string, unknown>,
        "outputExcerpt",
      )
    ) {
      return undefined;
    }
    if (nextOutput.length > prevOutput.length) {
      toolOutputDelta = nextOutput.slice(prevOutput.length);
    }
  }

  if (contentDelta === undefined && thinkingDelta === undefined && toolOutputDelta === undefined) {
    return undefined;
  }

  // Verify no other message fields diverged (ignoring appendable/patchable keys).
  const prevRec = prev as unknown as Record<string, unknown>;
  const nextRec = next as unknown as Record<string, unknown>;
  const handledKeys = new Set([
    "id",
    "role",
    "content",
    "aux",
    "tool",
    "pending",
    "turnCompletedAt",
    "canContinue",
  ]);
  for (const key of Object.keys(prevRec)) {
    if (handledKeys.has(key)) continue;
    if (!deepEqualPlain(prevRec[key], nextRec[key])) {
      return undefined;
    }
  }
  for (const key of Object.keys(nextRec)) {
    if (handledKeys.has(key) || key in prevRec) continue;
    if (nextRec[key] !== undefined) {
      return undefined;
    }
  }

  // Reject removing optional fields via tailAppend (fall back to full tail replacement).
  if (prev.turnCompletedAt !== undefined && next.turnCompletedAt === undefined) {
    return undefined;
  }
  if (prev.canContinue !== undefined && next.canContinue === undefined) {
    return undefined;
  }

  return {
    index,
    messageId: next.id,
    ...(contentDelta !== undefined ? { contentDelta } : {}),
    ...(thinkingDelta !== undefined ? { thinkingDelta } : {}),
    ...(toolOutputDelta !== undefined ? { toolOutputDelta } : {}),
    ...(prev.pending !== next.pending ? { pending: next.pending } : {}),
    ...(prev.turnCompletedAt !== next.turnCompletedAt && next.turnCompletedAt !== undefined
      ? { turnCompletedAt: next.turnCompletedAt }
      : {}),
    ...(prev.canContinue !== next.canContinue && next.canContinue !== undefined
      ? { canContinue: next.canContinue }
      : {}),
  };
}

/** Tail-replacement or tail-append diff between two conversation snapshots (always delta-able). */
function diffConversationMessages(
  prev: ConversationSnapshot,
  next: ConversationSnapshot,
): ConversationMessagesDelta {
  const prevMessages = prev.messages;
  const nextMessages = next.messages;
  const shared = Math.min(prevMessages.length, nextMessages.length);
  let fromIndex = 0;
  while (
    fromIndex < shared &&
    (prevMessages[fromIndex] === nextMessages[fromIndex] ||
      deepEqualPlain(prevMessages[fromIndex], nextMessages[fromIndex]))
  ) {
    fromIndex += 1;
  }
  const { messages: _messages, revision: _revision, ...conversationHead } = next;

  if (
    prevMessages.length === nextMessages.length &&
    fromIndex === nextMessages.length - 1 &&
    fromIndex >= 0
  ) {
    const tailAppend = tryBuildTailAppend(
      fromIndex,
      prevMessages[fromIndex]!,
      nextMessages[fromIndex]!,
    );
    if (tailAppend) {
      return {
        baseRevision: prev.revision,
        revision: next.revision,
        conversationHead,
        fromIndex,
        tailMessages: [],
        tailAppend,
        totalCount: nextMessages.length,
      };
    }
  }

  return {
    baseRevision: prev.revision,
    revision: next.revision,
    conversationHead,
    fromIndex,
    tailMessages: nextMessages.slice(fromIndex),
    totalCount: nextMessages.length,
  };
}

/**
 * Diffs the paneSessions map. Returns "full" when a full push is required (pane opened/closed
 * or a pane's non-conversation fields changed), otherwise the per-pane conversation deltas.
 */
function diffPaneSessions(
  prev: Record<string, PaneSessionSlice> | undefined,
  next: Record<string, PaneSessionSlice> | undefined,
): "full" | Record<string, ConversationMessagesDelta> | undefined {
  if (prev === next) {
    return undefined;
  }
  if (!prev || !next) {
    return "full";
  }
  const prevSessionIds = Object.keys(prev);
  const nextSessionIds = Object.keys(next);
  if (
    prevSessionIds.length !== nextSessionIds.length ||
    prevSessionIds.some((sessionId) => !(sessionId in next)) ||
    nextSessionIds.some((sessionId) => !(sessionId in prev))
  ) {
    return "full";
  }
  let paneDeltas: Record<string, ConversationMessagesDelta> | undefined;
  for (const sessionId of nextSessionIds) {
    const prevSlice = prev[sessionId]!;
    const nextSlice = next[sessionId]!;
    if (prevSlice === nextSlice) {
      continue;
    }
    const { conversation: prevConversation, ...prevRest } = prevSlice;
    const { conversation: nextConversation, ...nextRest } = nextSlice;
    if (!deepEqualPlain(prevRest, nextRest)) {
      return "full";
    }
    if (
      prevConversation !== nextConversation &&
      !deepEqualPlain(prevConversation, nextConversation)
    ) {
      paneDeltas ??= {};
      paneDeltas[sessionId] = diffConversationMessages(prevConversation, nextConversation);
    }
  }
  return paneDeltas;
}

/**
 * Computes an incremental update from prev to next, or undefined when a full snapshot must be
 * sent instead (session switch, pane set change, or structural top-level changes).
 * Lightweight background metadata updates (`sessionListRevision`, `git`, `workspaceContentInvalidation`)
 * piggyback inside the delta so periodic git polls and background session-list updates never
 * force a full-transcript snapshot fallback during streaming.
 */
export function diffLiveSnapshots(
  prev: DesktopSnapshot,
  next: DesktopSnapshot,
): DesktopConversationDelta | undefined {
  const sessionId = next.activeSession?.sessionId ?? "";
  if ((prev.activeSession?.sessionId ?? "") !== sessionId) {
    return undefined;
  }
  let paneDeltas: Record<string, ConversationMessagesDelta> | undefined;
  let nextSessionListRevision: number | undefined;
  let nextGit: DesktopGitSnapshot | undefined;
  let nextWorkspaceInvalidation: WorkspaceContentInvalidation | undefined;

  const prevRecord = prev as unknown as Record<string, unknown>;
  const nextRecord = next as unknown as Record<string, unknown>;
  const prevKeys = Object.keys(prevRecord);
  const nextKeys = Object.keys(nextRecord);

  const checkKey = (key: string): boolean => {
    if (key === "conversation") {
      return true;
    }
    const av = prevRecord[key];
    const bv = nextRecord[key];
    if (av === bv || (av === undefined && bv === undefined)) {
      return true;
    }
    if (key === "paneSessions") {
      const result = diffPaneSessions(
        av as Record<string, PaneSessionSlice> | undefined,
        bv as Record<string, PaneSessionSlice> | undefined,
      );
      if (result === "full") {
        return false;
      }
      if (result) {
        paneDeltas = result;
      }
      return true;
    }
    if (key === "sessionListRevision" && typeof bv === "number") {
      nextSessionListRevision = bv;
      return true;
    }
    if (key === "git" && bv && typeof bv === "object") {
      if (!deepEqualPlain(av, bv)) {
        nextGit = bv as DesktopGitSnapshot;
      }
      return true;
    }
    if (key === "workspaceContentInvalidation" && bv && typeof bv === "object") {
      if (!deepEqualPlain(av, bv)) {
        nextWorkspaceInvalidation = bv as WorkspaceContentInvalidation;
      }
      return true;
    }
    return deepEqualPlain(av, bv);
  };

  for (let i = 0; i < prevKeys.length; i += 1) {
    if (!checkKey(prevKeys[i]!)) {
      return undefined;
    }
  }
  for (let i = 0; i < nextKeys.length; i += 1) {
    const key = nextKeys[i]!;
    if (key in prevRecord) {
      continue;
    }
    if (!checkKey(key)) {
      return undefined;
    }
  }

  const foreground = diffConversationMessages(prev.conversation, next.conversation);
  return {
    kind: "conversation-delta",
    sessionId,
    ...foreground,
    ...(paneDeltas ? { paneDeltas } : {}),
    ...(nextSessionListRevision !== undefined
      ? { sessionListRevision: nextSessionListRevision }
      : {}),
    ...(nextGit !== undefined ? { git: nextGit } : {}),
    ...(nextWorkspaceInvalidation !== undefined
      ? { workspaceContentInvalidation: nextWorkspaceInvalidation }
      : {}),
  };
}
