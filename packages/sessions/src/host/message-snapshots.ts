import type { ConversationMessageSnapshot, PendingAssistantAux } from "@spiritagent/api/types";
import { isGenericPendingThinkingStatusText } from "../lib/subagent-display.js";
import {
  normalizeMessageAuxSnapshot,
  normalizeToolBlockSnapshot,
  shouldDropEmptyAssistantMessage,
  shouldHideEmptyPendingAssistantSnapshot,
  shouldHidePendingAssistantThinkingForLiveStandaloneSubagentStatus,
  stripRedundantThinkingFromMessageAux,
  stripThinkingFromAux,
} from "./message-ordering.js";

function stripGenericPendingThinkingStatusFromAux(
  aux: ReturnType<typeof normalizeMessageAuxSnapshot>,
): ReturnType<typeof normalizeMessageAuxSnapshot> {
  if (!aux?.thinking || !isGenericPendingThinkingStatusText(aux.thinking)) {
    return aux;
  }
  return stripThinkingFromAux(aux);
}

/** Structural-sharing cache keyed by source message and the flags that change its snapshot. */
const visibleMessageSnapshotCache = new WeakMap<
  ConversationMessageSnapshot,
  Map<number, ConversationMessageSnapshot | undefined>
>();

export function buildVisibleMessageSnapshots(input: {
  messages: ConversationMessageSnapshot[];
  livePendingAux?: PendingAssistantAux;
  /** User messages the session can be rewound to. */
  rewindableMessageIds: ReadonlySet<number>;
}): ConversationMessageSnapshot[] {
  const result: ConversationMessageSnapshot[] = [];
  for (let messageIndex = 0; messageIndex < input.messages.length; messageIndex += 1) {
    const message = input.messages[messageIndex]!;
    const snapshot = buildVisibleMessageSnapshot({
      message,
      livePendingAux: input.livePendingAux,
      rewindableMessageIds: input.rewindableMessageIds,
    });
    if (
      snapshot &&
      !shouldHideEmptyPendingAssistantSnapshot(
        snapshot,
        input.livePendingAux,
        input.messages,
        messageIndex,
      )
    ) {
      result.push(snapshot);
    }
  }
  return result;
}

export function buildVisibleMessageSnapshot(input: {
  message: ConversationMessageSnapshot;
  livePendingAux?: PendingAssistantAux;
  /** User messages the session can be rewound to. */
  rewindableMessageIds: ReadonlySet<number>;
}): ConversationMessageSnapshot | undefined {
  const hidePendingThinking = shouldHidePendingAssistantThinkingForLiveStandaloneSubagentStatus(
    input.message,
    input.livePendingAux,
  );
  const canRewind =
    !input.message.pending &&
    input.message.role === "user" &&
    input.rewindableMessageIds.has(input.message.id);
  const cacheKey = (hidePendingThinking ? 2 : 0) | (canRewind ? 1 : 0);

  let byFlags = visibleMessageSnapshotCache.get(input.message);
  if (byFlags?.has(cacheKey)) {
    return byFlags.get(cacheKey);
  }

  const tool = normalizeToolBlockSnapshot(input.message.tool);
  const normalizedAux = hidePendingThinking
    ? stripThinkingFromAux(input.message.aux)
    : normalizeMessageAuxSnapshot(input.message.aux);
  // Generic status text is filtered for every row, regardless of tools in the current turn.
  const baseAux = stripGenericPendingThinkingStatusFromAux(normalizedAux);
  const aux = stripRedundantThinkingFromMessageAux(input.message.content, baseAux);
  let snapshot: ConversationMessageSnapshot | undefined;
  if (!shouldDropEmptyAssistantMessage(input.message, tool, aux)) {
    const { canRewind: _canRewind, ...base } = input.message;
    snapshot = {
      ...base,
      ...(tool ? { tool } : {}),
      ...(aux ? { aux } : {}),
      ...(canRewind ? { canRewind: true } : {}),
    };
  }

  if (!byFlags) {
    byFlags = new Map();
    visibleMessageSnapshotCache.set(input.message, byFlags);
  }
  byFlags.set(cacheKey, snapshot);
  return snapshot;
}
