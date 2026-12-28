import { describeError } from "./errors.js";
import { isJsonObject } from "./json-guards.js";
import {
  cloneLlmMessageContent,
  cloneLlmProviderState,
  createLlmMessageContentFromText,
  llmMessageTextContent,
  type LlmMessage,
} from "./ports.js";
import {
  buildContextRetryExcerpt,
  exceedsContextInjectionByteLimit,
  type ToolAgentState,
} from "./tool-agent.js";

export type PersistToolOutputArchiveInput = {
  sessionId?: string;
  toolCallId?: string;
  content: string;
  messageIndex?: number;
};

export type PersistToolOutputArchiveFn = (
  input: PersistToolOutputArchiveInput,
) => Promise<string | undefined>;

export type PrepareToolOutputTruncationOptions = {
  sessionId?: string;
  persistArchive?: PersistToolOutputArchiveFn;
  onArchiveError?: (error: unknown) => void;
};

async function truncateToolMessageContent(
  content: string,
  options: PrepareToolOutputTruncationOptions & {
    toolCallId?: string;
    messageIndex?: number;
    maxBytes?: number;
  },
): Promise<string | undefined> {
  if (!exceedsContextInjectionByteLimit(content, options.maxBytes)) {
    return undefined;
  }

  let archivePath: string | undefined;
  if (options.persistArchive) {
    try {
      archivePath = await options.persistArchive({
        content,
        ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
        ...(options.toolCallId !== undefined ? { toolCallId: options.toolCallId } : {}),
        ...(options.messageIndex !== undefined ? { messageIndex: options.messageIndex } : {}),
      });
    } catch (error) {
      if (options.onArchiveError) {
        options.onArchiveError(error);
      } else {
        console.warn(`[agent-core] Failed to persist tool output archive: ${describeError(error)}`);
      }
    }
  }

  return buildContextRetryExcerpt(content, archivePath, options.maxBytes);
}

export async function prepareToolOutputForAppend(input: {
  content: string;
  sessionId?: string;
  toolCallId?: string;
  persistArchive?: PersistToolOutputArchiveFn;
  onArchiveError?: (error: unknown) => void;
}): Promise<string> {
  if (!exceedsContextInjectionByteLimit(input.content)) {
    return input.content;
  }
  const replacement = await truncateToolMessageContent(input.content, {
    ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
    ...(input.toolCallId !== undefined ? { toolCallId: input.toolCallId } : {}),
    ...(input.persistArchive !== undefined ? { persistArchive: input.persistArchive } : {}),
    ...(input.onArchiveError !== undefined ? { onArchiveError: input.onArchiveError } : {}),
  });
  return replacement ?? input.content;
}

function readToolCallIdFromToolAgentMessage(message: Record<string, unknown>): string | undefined {
  if (typeof message.tool_call_id === "string" && message.tool_call_id.length > 0) {
    return message.tool_call_id;
  }
  if (typeof message.toolCallId === "string" && message.toolCallId.length > 0) {
    return message.toolCallId;
  }
  return undefined;
}

function cloneLlmMessage(message: LlmMessage, includeProviderState = true): LlmMessage {
  return {
    role: message.role,
    content: cloneLlmMessageContent(message.content),
    ...(message.toolCallId !== undefined ? { toolCallId: message.toolCallId } : {}),
    ...(message.toolCalls !== undefined
      ? {
          toolCalls: message.toolCalls.map((toolCall) => ({
            id: toolCall.id,
            name: toolCall.name,
            argumentsJson: toolCall.argumentsJson,
          })),
        }
      : {}),
    ...(includeProviderState && message.providerState !== undefined
      ? { providerState: cloneLlmProviderState(message.providerState) }
      : {}),
  };
}

export async function prepareToolOutputTruncationForHistory(
  history: LlmMessage[],
  options: PrepareToolOutputTruncationOptions & { maxBytes?: number } = {},
): Promise<{ history: LlmMessage[]; changed: boolean }> {
  let changed = false;
  let pendingTruncations:
    | Array<{ index: number; promise: Promise<string | undefined> }>
    | undefined;

  const nextHistory = history.map((message, messageIndex) => {
    if (message.role !== "tool") {
      return cloneLlmMessage(message);
    }

    const contentText = llmMessageTextContent(message.content);
    if (!exceedsContextInjectionByteLimit(contentText, options.maxBytes)) {
      return cloneLlmMessage(message, false);
    }

    (pendingTruncations ??= []).push({
      index: messageIndex,
      promise: truncateToolMessageContent(contentText, {
        ...options,
        ...(message.toolCallId !== undefined ? { toolCallId: message.toolCallId } : {}),
        messageIndex,
      }),
    });
    return cloneLlmMessage(message);
  });

  if (pendingTruncations) {
    const replacements = await Promise.all(pendingTruncations.map((entry) => entry.promise));
    for (let i = 0; i < pendingTruncations.length; i += 1) {
      const replacement = replacements[i];
      if (replacement !== undefined) {
        const { index } = pendingTruncations[i]!;
        nextHistory[index] = {
          ...nextHistory[index]!,
          content: createLlmMessageContentFromText(replacement),
        };
        changed = true;
      }
    }
  }

  return {
    history: nextHistory,
    changed,
  };
}

export async function prepareToolOutputTruncationForToolAgentState(
  state: ToolAgentState,
  options: PrepareToolOutputTruncationOptions = {},
): Promise<{ state: ToolAgentState; changed: boolean }> {
  let changed = false;
  let pendingTruncations:
    | Array<{ index: number; promise: Promise<string | undefined> }>
    | undefined;

  const messages = state.messages.map((message, messageIndex) => {
    if (!isJsonObject(message) || typeof message.content !== "string" || message.role !== "tool") {
      return message;
    }

    if (!exceedsContextInjectionByteLimit(message.content)) {
      return message;
    }

    const toolCallId = readToolCallIdFromToolAgentMessage(message);
    (pendingTruncations ??= []).push({
      index: messageIndex,
      promise: truncateToolMessageContent(message.content, {
        ...options,
        ...(toolCallId !== undefined ? { toolCallId } : {}),
        messageIndex,
      }),
    });
    return message;
  });

  if (pendingTruncations) {
    const replacements = await Promise.all(pendingTruncations.map((entry) => entry.promise));
    for (let i = 0; i < pendingTruncations.length; i += 1) {
      const replacement = replacements[i];
      if (replacement !== undefined) {
        const { index } = pendingTruncations[i]!;
        const existing = messages[index];
        if (isJsonObject(existing)) {
          messages[index] = {
            ...existing,
            content: replacement,
          };
          changed = true;
        }
      }
    }
  }

  return {
    state: {
      messages,
      steps: state.steps,
    },
    changed,
  };
}
