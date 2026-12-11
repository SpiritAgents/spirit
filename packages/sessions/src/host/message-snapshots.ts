import type { ConversationMessageSnapshot, PendingAssistantAux } from "@spiritagent/api/types";
import { isGenericPendingThinkingStatusText } from "../lib/subagent-display.js";
import { shouldStripThinkingAuxNearToolCard } from "../lib/conversation-thinking-ui.js";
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

/** Structural-sharing cache keyed by source message object reference and 3-bit normalization flags. */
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
      messageIndex,
      messages: input.messages,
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
  messageIndex?: number;
  messages?: ConversationMessageSnapshot[];
  livePendingAux?: PendingAssistantAux;
  /** User messages the session can be rewound to. */
  rewindableMessageIds: ReadonlySet<number>;
}): ConversationMessageSnapshot | undefined {
  const hidePendingThinking = shouldHidePendingAssistantThinkingForLiveStandaloneSubagentStatus(
    input.message,
    input.livePendingAux,
  );
  const stripNearTool =
    input.messages !== undefined &&
    input.messageIndex !== undefined &&
    shouldStripThinkingAuxNearToolCard(input.message, input.messages, input.messageIndex);
  const canRewind =
    !input.message.pending &&
    input.message.role === "user" &&
    input.rewindableMessageIds.has(input.message.id);
  const cacheKey = (hidePendingThinking ? 4 : 0) | (stripNearTool ? 2 : 0) | (canRewind ? 1 : 0);

  let byFlags = visibleMessageSnapshotCache.get(input.message);
  if (byFlags?.has(cacheKey)) {
    return byFlags.get(cacheKey);
  }

  const tool = normalizeToolBlockSnapshot(input.message.tool);
  let normalizedAux = hidePendingThinking
    ? stripThinkingFromAux(input.message.aux)
    : normalizeMessageAuxSnapshot(input.message.aux);
  if (stripNearTool) {
    normalizedAux = stripThinkingFromAux(normalizedAux);
  }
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
