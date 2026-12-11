import type { ModelMessage } from "ai";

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
): Promise<{ data: Uint8Array | URL; mediaType: string }> {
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
      mediaType: input.mimeType ?? "application/octet-stream",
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
        mediaType: resolved.mediaType,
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
        mediaType: resolved.mediaType,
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

function convertAssistantMessage(
  message: ProviderAssistantMessage,
  options?: {
    replayForeignReasoning?: boolean;
    resolveAssistantReasoningParts?: (
      message: ProviderAssistantMessage,
    ) => readonly AiSdkAssistantReasoningPart[] | undefined;
  },
): ModelMessage {
  const parts: Array<
    | { type: "text"; text: string }
    | AiSdkAssistantReasoningPart
    | { type: "tool-call"; toolCallId: string; toolName: string; input: unknown }
  > = [];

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
      parts.push({
        type: "tool-call",
        toolCallId: part.toolCallId,
        toolName: part.toolName,
        input: part.arguments,
      });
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

  // Also ensure any toolCalls declared on the top-level assistant message are emitted once.
  const emittedToolCallIds = new Set(
    parts.filter((p) => p.type === "tool-call").map((p) => p.toolCallId),
  );
  for (const call of message.toolCalls ?? []) {
    if (emittedToolCallIds.has(call.id)) continue;
    emittedToolCallIds.add(call.id);
    parts.push({
      type: "tool-call",
      toolCallId: call.id,
      toolName: call.name,
      input: call.arguments,
    });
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
  const output: Array<
    | { type: "text"; text: string }
    | {
        type: "file";
        data: { type: "data"; data: Uint8Array };
        mediaType: string;
        filename?: string;
      }
  > = [];

  for (const part of parts) {
    if (part.type === "text") {
      output.push({ type: "text", text: part.text });
      continue;
    }
    if (part.asset) {
      const loaded = await assets.read(part.asset);
      const filename = part.type === "file" ? part.filename : part.asset.filename;
      output.push({
        type: "file",
        data: { type: "data", data: loaded.bytes },
        mediaType: part.mimeType ?? loaded.mimeType,
        ...(filename ? { filename } : {}),
      });
    } else if (part.url) {
      output.push({
        type: "text",
        text: `[${part.type}: ${part.url}]`,
      });
    }
  }

  return output;
}

async function convertToolMessage(
  message: ProviderToolMessage,
  assets: ProviderAssetsAccessor,
): Promise<ModelMessage> {
  const results = await Promise.all(
    message.content.map(async (part) => {
      if (typeof part.output === "string") {
        return {
          type: "tool-result" as const,
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          output: part.isError
            ? { type: "error-text" as const, value: part.output }
            : { type: "text" as const, value: part.output },
        };
      }
      const mediaContent = await convertToolResultMedia(part.output, assets);
      return {
        type: "tool-result" as const,
        toolCallId: part.toolCallId,
        toolName: part.toolName,
        output: {
          type: "content" as const,
          value: mediaContent,
        },
      };
    }),
  );

  return {
    role: "tool",
    content: results,
  };
}

/**
 * Converts neutral `ProviderMessage[]` and system sections into AI SDK v7 `ModelMessage[]`,
 * reading attachment bytes strictly through `ctx.assets.read`.
 */
export async function providerMessagesToAiSdkMessages(input: {
  system?: readonly string[];
  messages: readonly ProviderMessage[];
  assets: ProviderAssetsAccessor;
  replayForeignReasoning?: boolean;
  resolveAssistantReasoningParts?: (
    message: ProviderAssistantMessage,
  ) => readonly AiSdkAssistantReasoningPart[] | undefined;
}): Promise<ModelMessage[]> {
  const converted: ModelMessage[] = [];

  const systemText = (input.system ?? [])
    .map((section) => section.trim())
    .filter((section) => section.length > 0)
    .join("\n\n");
  if (systemText.length > 0) {
    converted.push({ role: "system", content: systemText });
  }

  for (const message of input.messages) {
    switch (message.role) {
      case "system": {
        if (message.content.trim().length > 0) {
          converted.push({ role: "system", content: message.content });
        }
        break;
      }
      case "user": {
        const parts = await Promise.all(
          message.content.map((part) => convertUserPart(part, input.assets)),
        );
        converted.push({
          role: "user",
          content: parts.length > 0 ? parts : [{ type: "text", text: "" }],
        });
        break;
      }
      case "assistant": {
        converted.push(
          convertAssistantMessage(message, {
            ...(input.replayForeignReasoning !== undefined
              ? { replayForeignReasoning: input.replayForeignReasoning }
              : {}),
            ...(input.resolveAssistantReasoningParts !== undefined
              ? { resolveAssistantReasoningParts: input.resolveAssistantReasoningParts }
              : {}),
          }),
        );
        break;
      }
      case "tool": {
        converted.push(await convertToolMessage(message, input.assets));
        break;
      }
    }
  }

  return converted;
}
