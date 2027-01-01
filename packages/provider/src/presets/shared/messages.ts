import type { ModelMessage, ToolResultPart } from "ai";

import type { ProviderAssetsAccessor } from "../../contract.js";
import { formatProviderToolReplayText } from "../../provider-tool-replay.js";
import type {
  ProviderAssetRef,
  ProviderAssistantMessage,
  ProviderMessage,
  ProviderToolMessage,
  ProviderToolPart,
  ProviderToolResultMediaPart,
  ProviderUserContentPart,
} from "../../types.js";

async function resolveAssetOrUrl(
  assets: ProviderAssetsAccessor,
  input: { asset?: ProviderAssetRef; url?: string; mimeType?: string },
): Promise<{ data: Uint8Array | URL; mediaType?: string }> {
  if (input.asset) {
    const loaded = await assets.read(input.asset);
    return {
      data: loaded.bytes,
      mediaType: input.mimeType ?? loaded.mimeType,
    };
  }
  if (input.url) {
    return {
      data: new URL(input.url),
      ...(input.mimeType ? { mediaType: input.mimeType } : {}),
    };
  }
  throw new Error("Media part is missing both asset reference and URL.");
}

async function convertUserPart(
  part: ProviderUserContentPart,
  assets: ProviderAssetsAccessor,
): Promise<
  | { type: "text"; text: string }
  | { type: "image"; image: Uint8Array | URL; mediaType?: string }
  | { type: "file"; data: Uint8Array | URL; mediaType: string; filename?: string }
> {
  switch (part.type) {
    case "text":
      return { type: "text", text: part.text };
    case "image": {
      const resolved = await resolveAssetOrUrl(assets, {
        ...(part.asset ? { asset: part.asset } : {}),
        ...(part.url ? { url: part.url } : {}),
        ...(part.mimeType ? { mimeType: part.mimeType } : {}),
      });
      return {
        type: "image",
        image: resolved.data,
        ...(resolved.mediaType ? { mediaType: resolved.mediaType } : {}),
      };
    }
    case "audio":
    case "video":
    case "file": {
      const resolved = await resolveAssetOrUrl(assets, {
        ...(part.asset ? { asset: part.asset } : {}),
        ...(part.url ? { url: part.url } : {}),
        ...(part.mimeType ? { mimeType: part.mimeType } : {}),
      });
      const filename = part.type === "file" ? part.filename : part.asset?.filename;
      return {
        type: "file",
        data: resolved.data,
        mediaType: resolved.mediaType ?? "application/octet-stream",
        ...(filename ? { filename } : {}),
      };
    }
  }
}

export interface AiSdkAssistantReasoningPart {
  type: "reasoning";
  text: string;
  providerOptions?: Record<string, Record<string, unknown>>;
}

export interface ProviderMessagesToAiSdkMessagesInput {
  system?: readonly string[];
  messages: readonly ProviderMessage[];
  assets: ProviderAssetsAccessor;
  replayForeignReasoning?: boolean;
  resolveAssistantReasoningParts?: (
    message: ProviderAssistantMessage,
  ) => readonly AiSdkAssistantReasoningPart[] | undefined;
  /** Optional per-tool-call `providerOptions` hook (e.g. Vertex `thoughtSignature` replay). */
  resolveToolCallProviderOptions?: (
    message: ProviderAssistantMessage,
    toolCallId: string,
  ) => Record<string, Record<string, unknown>> | undefined;
  /**
   * Optional projector for `role: "system"` messages appearing after the first non-system message
   * (e.g. Bedrock Converse rejects mid-conversation system blocks).
   */
  mapMidConversationSystemMessage?: (content: string) => ModelMessage;
}

type AiSdkAssistantPart =
  | { type: "text"; text: string }
  | AiSdkAssistantReasoningPart
  | {
      type: "tool-call";
      toolCallId: string;
      toolName: string;
      input: unknown;
      providerOptions?: Record<string, Record<string, unknown>>;
    };

function convertAssistantMessage(
  message: ProviderAssistantMessage,
  options?: Pick<
    ProviderMessagesToAiSdkMessagesInput,
    "replayForeignReasoning" | "resolveAssistantReasoningParts" | "resolveToolCallProviderOptions"
  >,
): ModelMessage {
  const parts: AiSdkAssistantPart[] = [];

  const resolvedReasoning = options?.resolveAssistantReasoningParts?.(message);
  const hasResolvedReasoning = resolvedReasoning !== undefined && resolvedReasoning.length > 0;
  if (hasResolvedReasoning) {
    for (const reasoningPart of resolvedReasoning) {
      parts.push({
        type: "reasoning",
        text: reasoningPart.text,
        ...(reasoningPart.providerOptions !== undefined
          ? { providerOptions: reasoningPart.providerOptions }
          : {}),
      });
    }
  }

  const buildToolCallPart = (
    toolCallId: string,
    toolName: string,
    input: unknown,
  ): Extract<AiSdkAssistantPart, { type: "tool-call" }> => {
    const providerOptions = options?.resolveToolCallProviderOptions?.(message, toolCallId);
    return {
      type: "tool-call",
      toolCallId,
      toolName,
      input,
      ...(providerOptions !== undefined ? { providerOptions } : {}),
    };
  };

  const providerToolParts: ProviderToolPart[] = [];
  for (const part of message.content) {
    if (part.type === "text" && part.text.length > 0) {
      parts.push({ type: "text", text: part.text });
    } else if (part.type === "reasoning" && part.text.length > 0) {
      if (!hasResolvedReasoning && options?.replayForeignReasoning !== false) {
        parts.push({ type: "reasoning", text: part.text });
      }
    } else if (part.type === "provider-tool") {
      providerToolParts.push(part);
    } else if (part.type === "tool-call") {
      parts.push(buildToolCallPart(part.toolCallId, part.toolName, part.arguments));
    }
  }

  const providerToolReplayText = formatProviderToolReplayText(providerToolParts);
  if (providerToolReplayText !== undefined) {
    const firstTextIndex = parts.findIndex((part) => part.type === "text");
    if (firstTextIndex >= 0) {
      const firstText = parts[firstTextIndex] as { type: "text"; text: string };
      parts[firstTextIndex] = {
        type: "text",
        text: `${providerToolReplayText}\n\n${firstText.text}`,
      };
    } else {
      const firstToolCallIndex = parts.findIndex((part) => part.type === "tool-call");
      const insertAt = firstToolCallIndex >= 0 ? firstToolCallIndex : parts.length;
      parts.splice(insertAt, 0, { type: "text", text: providerToolReplayText });
    }
  }

  const emittedToolCallIds = new Set(
    parts.filter((p) => p.type === "tool-call").map((p) => p.toolCallId),
  );
  for (const call of message.toolCalls ?? []) {
    if (emittedToolCallIds.has(call.id)) continue;
    emittedToolCallIds.add(call.id);
    parts.push(buildToolCallPart(call.id, call.name, call.arguments));
  }

  if (parts.length === 0) {
    parts.push({ type: "text", text: "" });
  }

  return {
    role: "assistant",
    content: parts as Extract<ModelMessage, { role: "assistant" }>["content"],
  };
}

async function convertToolResultMedia(
  parts: readonly ProviderToolResultMediaPart[],
  assets: ProviderAssetsAccessor,
): Promise<
  Array<
    | { type: "text"; text: string }
    | {
        type: "file";
        data: { type: "data"; data: Uint8Array };
        mediaType: string;
        filename?: string;
      }
  >
> {
  const resolved = await Promise.all(
    parts.map(async (part) => {
      if (part.type === "text") {
        return { type: "text" as const, text: part.text };
      }
      if (part.asset) {
        const loaded = await assets.read(part.asset);
        const filename = part.type === "file" ? part.filename : part.asset.filename;
        return {
          type: "file" as const,
          data: { type: "data" as const, data: loaded.bytes },
          mediaType: part.mimeType ?? loaded.mimeType,
          ...(filename ? { filename } : {}),
        };
      }
      if (part.url) {
        return {
          type: "text" as const,
          text: `[${part.type}: ${part.url}]`,
        };
      }
      return undefined;
    }),
  );

  return resolved.filter((item): item is NonNullable<typeof item> => item !== undefined);
}

function convertToolMessage(
  message: ProviderToolMessage,
  assets: ProviderAssetsAccessor,
): ModelMessage | Promise<ModelMessage> {
  const results = message.content.map<ToolResultPart | Promise<ToolResultPart>>((part) => {
    try {
      const output = part.output;
      if (typeof output === "string") {
        return {
          type: "tool-result",
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          output: { type: part.isError ? "error-text" : "text", value: output },
        };
      }
      return convertToolResultMedia(output, assets).then<ToolResultPart>((value) => ({
        type: "tool-result",
        toolCallId: part.toolCallId,
        toolName: part.toolName,
        output: { type: "content", value },
      }));
    } catch (error) {
      // Keep mapping so Promise.all observes every sibling media read, including failed ones.
      return Promise.reject(error);
    }
  });

  if (results.every((result): result is ToolResultPart => !(result instanceof Promise))) {
    return { role: "tool", content: results };
  }
  return Promise.all(results).then((content) => ({ role: "tool", content }));
}

/**
 * Converts neutral `ProviderMessage[]` and system sections into AI SDK v7 `ModelMessage[]`,
 * reading attachment bytes strictly through `ctx.assets.read`.
 */
export async function providerMessagesToAiSdkMessages(
  input: ProviderMessagesToAiSdkMessagesInput,
): Promise<ModelMessage[]> {
  const tasks: Array<ModelMessage | Promise<ModelMessage>> = [];
  let sawNonSystemMessage = false;
  let hasAsyncTask = false;

  const systemText = (input.system ?? [])
    .map((section) => section.trim())
    .filter((section) => section.length > 0)
    .join("\n\n");
  if (systemText.length > 0) {
    tasks.push({ role: "system", content: systemText });
  }

  const assistantOptions =
    input.replayForeignReasoning !== undefined ||
    input.resolveAssistantReasoningParts !== undefined ||
    input.resolveToolCallProviderOptions !== undefined
      ? {
          ...(input.replayForeignReasoning !== undefined
            ? { replayForeignReasoning: input.replayForeignReasoning }
            : {}),
          ...(input.resolveAssistantReasoningParts !== undefined
            ? { resolveAssistantReasoningParts: input.resolveAssistantReasoningParts }
            : {}),
          ...(input.resolveToolCallProviderOptions !== undefined
            ? { resolveToolCallProviderOptions: input.resolveToolCallProviderOptions }
            : {}),
        }
      : undefined;

  try {
    for (const message of input.messages) {
      switch (message.role) {
        case "system": {
          if (message.content.trim().length > 0) {
            if (sawNonSystemMessage && input.mapMidConversationSystemMessage) {
              tasks.push(input.mapMidConversationSystemMessage(message.content));
            } else {
              tasks.push({ role: "system", content: message.content });
            }
          }
          break;
        }
        case "user": {
          sawNonSystemMessage = true;
          if (message.content.length === 0) {
            tasks.push({ role: "user", content: [{ type: "text", text: "" }] });
          } else if (message.content.every((part) => part.type === "text")) {
            tasks.push({
              role: "user",
              content: message.content.map((part) => ({
                type: "text" as const,
                text: (part as Extract<ProviderUserContentPart, { type: "text" }>).text,
              })),
            });
          } else {
            hasAsyncTask = true;
            tasks.push(
              Promise.all(message.content.map((part) => convertUserPart(part, input.assets))).then(
                (parts) => ({
                  role: "user" as const,
                  content: parts.length > 0 ? parts : [{ type: "text" as const, text: "" }],
                }),
              ),
            );
          }
          break;
        }
        case "assistant": {
          sawNonSystemMessage = true;
          tasks.push(convertAssistantMessage(message, assistantOptions));
          break;
        }
        case "tool": {
          sawNonSystemMessage = true;
          const task = convertToolMessage(message, input.assets);
          hasAsyncTask ||= task instanceof Promise;
          tasks.push(task);
          break;
        }
      }
    }
  } catch (error) {
    for (const task of tasks) {
      if (task instanceof Promise) {
        void task.catch(() => {});
      }
    }
    throw error;
  }

  return hasAsyncTask ? Promise.all(tasks) : (tasks as ModelMessage[]);
}
