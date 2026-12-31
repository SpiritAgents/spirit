import {
  cloneLlmMessageContent,
  type LlmMessage,
  type LlmMessageContent,
  type LlmToolCall,
} from "./ports.js";
import { isManualCompactionUiStatusLlmMessage } from "./compaction-ui-status.js";
import { isCompactContextBlock } from "./llm-context-block.js";

export interface SessionTranscriptMessage {
  role: "user" | "assistant";
  content: LlmMessageContent;
  toolCalls?: LlmToolCall[];
}

// Replayed submissions and recovery instructions would mask the already-synced tail.
function isCompactionReplay(message: LlmMessage): boolean {
  if (message.role !== "user" || message.content.length !== 1) return false;
  const [part] = message.content;
  if (part?.type !== "text") return false;
  return (
    part.source === "compacted-user" ||
    (part.source === "harness" && isCompactContextBlock(part.text))
  );
}

/** The user and assistant messages of a history, in the shape written to a transcript file. */
export function buildSessionTranscriptMessages(
  history: readonly LlmMessage[],
): SessionTranscriptMessage[] {
  return history.flatMap((message): SessionTranscriptMessage[] => {
    if (message.role !== "user" && message.role !== "assistant") {
      return [];
    }
    if (isManualCompactionUiStatusLlmMessage(message) || isCompactionReplay(message)) {
      return [];
    }

    const entry: SessionTranscriptMessage = {
      role: message.role,
      content: cloneLlmMessageContent(message.content),
    };

    if (
      message.role === "assistant" &&
      message.toolCalls !== undefined &&
      message.toolCalls.length > 0
    ) {
      entry.toolCalls = message.toolCalls.map((toolCall) => ({
        id: toolCall.id,
        name: toolCall.name,
        argumentsJson: toolCall.argumentsJson,
      }));
    }

    return [entry];
  });
}

/** One line of a JSONL transcript file, without the trailing newline. */
export function serializeSessionTranscriptMessage(message: SessionTranscriptMessage): string {
  return JSON.stringify({
    role: message.role,
    content: message.content,
    ...(message.toolCalls !== undefined ? { toolCalls: message.toolCalls } : {}),
  });
}
