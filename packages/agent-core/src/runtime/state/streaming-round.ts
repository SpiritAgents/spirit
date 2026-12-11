import type { PendingStreamingRound } from "../types.js";

/**
 * Owns live streaming-round and assistant auxiliary text UI state.
 */
export class StreamingRoundState<State, ToolRequest> {
  pendingRound: PendingStreamingRound<State, ToolRequest> | undefined;
  pendingAssistantText = "";
  thinkingText = "";
  compactionText = "";
  toolPreviewSeenInRound = false;
  providerBuiltinToolTerminalSeenInRound = false;
  awaitingPostBuiltInToolStreamDelta = false;
  pendingLastEventAt: number | undefined;
}
