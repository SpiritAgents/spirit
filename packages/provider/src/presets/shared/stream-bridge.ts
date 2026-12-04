import {
  generateText,
  jsonSchema,
  Output,
  streamText,
  tool,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
} from "ai";

import type {
  ProviderInstanceContext,
  ProviderJsonSchemaRequest,
  ProviderJsonSchemaResult,
  ProviderTurnRequest,
  ProviderTurnResult,
  ProviderStreamEvent,
} from "../../contract.js";
import { ProviderContractError } from "../../error.js";
import type {
  JsonObject,
  JsonValue,
  ProviderAssistantContentPart,
  ProviderFinishReason,
  ProviderStateEnvelope,
  ProviderToolCall,
  ProviderToolDefinition,
  ProviderToolPart,
  ProviderUsage,
} from "../../types.js";
import { isJsonObject } from "../../types.js";
import { classifyPresetError } from "./error-classify.js";
import { providerMessagesToAiSdkMessages } from "./messages.js";

function toJsonValue(value: unknown): JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => toJsonValue(item));
  }
  if (typeof value === "object") {
    const out: JsonObject = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry !== undefined) {
        out[key] = toJsonValue(entry);
      }
    }
    return out;
  }
  return String(value);
}

function toJsonObject(value: unknown): JsonObject {
  const converted = toJsonValue(value);
  return isJsonObject(converted) ? converted : {};
}

function normalizeFinishReason(reason: unknown): ProviderFinishReason {
  switch (reason) {
    case "stop":
    case "tool-calls":
    case "length":
    case "content-filter":
    case "error":
      return reason;
    default:
      return "other";
  }
}

export function normalizeAiSdkUsage(usage: unknown): ProviderUsage {
  if (typeof usage !== "object" || usage === null) {
    return { inputTokens: 0, outputTokens: 0 };
  }
  const rec = usage as Record<string, unknown>;
  const inputTokens =
    typeof rec.inputTokens === "number" && Number.isFinite(rec.inputTokens)
      ? rec.inputTokens
      : typeof rec.promptTokens === "number" && Number.isFinite(rec.promptTokens)
        ? rec.promptTokens
        : 0;
  const outputTokens =
    typeof rec.outputTokens === "number" && Number.isFinite(rec.outputTokens)
      ? rec.outputTokens
      : typeof rec.completionTokens === "number" && Number.isFinite(rec.completionTokens)
        ? rec.completionTokens
        : 0;
  const inputDetails =
    typeof rec.inputTokenDetails === "object" && rec.inputTokenDetails !== null
      ? (rec.inputTokenDetails as Record<string, unknown>)
      : undefined;
  const outputDetails =
    typeof rec.outputTokenDetails === "object" && rec.outputTokenDetails !== null
      ? (rec.outputTokenDetails as Record<string, unknown>)
      : undefined;

  const reasoningTokens =
    typeof outputDetails?.reasoningTokens === "number"
      ? outputDetails.reasoningTokens
      : typeof rec.reasoningTokens === "number"
        ? rec.reasoningTokens
        : undefined;
  const cacheReadTokens =
    typeof inputDetails?.cacheReadTokens === "number"
      ? inputDetails.cacheReadTokens
      : typeof rec.cachedInputTokens === "number"
        ? rec.cachedInputTokens
        : undefined;
  const cacheWriteTokens =
    typeof inputDetails?.cacheWriteTokens === "number" ? inputDetails.cacheWriteTokens : undefined;

  return {
    inputTokens,
    outputTokens,
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
  };
}

/** Converts neutral `ProviderToolDefinition[]` to an AI SDK `ToolSet` without renaming tools. */
export function buildAiSdkTools(
  tools: readonly ProviderToolDefinition[],
  extraTools?: ToolSet,
  options?: {
    lastToolProviderOptions?: Record<string, Record<string, unknown>>;
  },
): ToolSet | undefined {
  const result: ToolSet = { ...extraTools };
  for (let index = 0; index < tools.length; index += 1) {
    const def = tools[index]!;
    const isLast = index === tools.length - 1;
    result[def.name] = tool({
      description: def.description,
      inputSchema: jsonSchema(def.inputSchema as Parameters<typeof jsonSchema>[0]),
      ...(isLast && options?.lastToolProviderOptions
        ? {
            providerOptions: options.lastToolProviderOptions as NonNullable<
              Parameters<typeof tool>[0]["providerOptions"]
            >,
          }
        : {}),
    });
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export interface StreamAiSdkTurnOptions {
  ctx: ProviderInstanceContext;
  request: ProviderTurnRequest;
  model: LanguageModel;
  messages?: ModelMessage[];
  extraTools?: ToolSet;
  lastToolProviderOptions?: Record<string, Record<string, unknown>>;
  providerOptions?: Record<string, Record<string, unknown>>;
  headers?: Record<string, string>;
  nonRetryableCodes?: ReadonlySet<string>;
  isProviderBuiltinToolName?: (toolName: string) => boolean;
  providerBuiltinToolLabel?: (toolName: string) => string;
  extractProviderState?: (input: {
    response: unknown;
    providerMetadata: unknown;
    reasoning?: unknown;
  }) => JsonObject | undefined;
}

/**
 * Single unified AI SDK v7 `streamText` -> `ProviderStreamEvent` bridge shared by all standard
 * protocol presets (`chat-completions`, `responses`, `messages`). Handles AI SDK v5/v7
 * `tool-input-start` / `tool-input-delta` streaming previews, reasoning deltas, in-band provider
 * tools, usage events, deduplicated tool calls, and classified errors.
 */
export async function* streamAiSdkTurn(
  options: StreamAiSdkTurnOptions,
): AsyncIterable<ProviderStreamEvent> {
  const { ctx, request } = options;
  const hostToolNames = new Set(request.tools.map((t) => t.name));

  let messages: ModelMessage[];
  try {
    messages =
      options.messages ??
      (await providerMessagesToAiSdkMessages({
        system: request.system,
        messages: request.messages,
        assets: ctx.assets,
      }));
  } catch (error) {
    yield {
      type: "error",
      error: classifyPresetError(error, {
        ...(options.nonRetryableCodes ? { nonRetryableCodes: options.nonRetryableCodes } : {}),
        aborted: request.signal.aborted,
      }),
    };
    return;
  }

  const tools = buildAiSdkTools(
    request.tools,
    options.extraTools,
    options.lastToolProviderOptions
      ? { lastToolProviderOptions: options.lastToolProviderOptions }
      : undefined,
  );

  let textBuffer = "";
  let reasoningBuffer = "";
  const toolPreviewBuffers = new Map<string, { toolName: string; argsJson: string }>();
  const toolCalls: ProviderToolCall[] = [];
  const seenToolCallIds = new Set<string>();
  const providerToolParts = new Map<string, ProviderToolPart>();
  let latestUsage: ProviderUsage = { inputTokens: 0, outputTokens: 0 };
  let finishReason: ProviderFinishReason = "stop";
  let lastProviderMetadata: unknown;
  let lastResponse: unknown;

  try {
    const streamResult = streamText({
      model: options.model,
      messages,
      allowSystemInMessages: true,
      ...(tools ? { tools } : {}),
      ...(request.maxOutputTokens !== undefined
        ? { maxOutputTokens: request.maxOutputTokens }
        : {}),
      ...(options.headers ? { headers: options.headers } : {}),
      ...(options.providerOptions
        ? {
            providerOptions: options.providerOptions as NonNullable<
              Parameters<typeof streamText>[0]["providerOptions"]
            >,
          }
        : {}),
      abortSignal: request.signal,
    });

    for await (const rawPart of streamResult.fullStream) {
      const part = rawPart as Record<string, unknown>;
      const partType = typeof part.type === "string" ? part.type : "";

      switch (partType) {
        case "text-delta": {
          const delta =
            typeof part.text === "string"
              ? part.text
              : typeof part.textDelta === "string"
                ? part.textDelta
                : "";
          if (delta.length > 0) {
            textBuffer += delta;
            yield { type: "text-delta", delta };
          }
          break;
        }
        case "reasoning-delta": {
          const delta =
            typeof part.text === "string"
              ? part.text
              : typeof part.textDelta === "string"
                ? part.textDelta
                : "";
          if (delta.length > 0) {
            reasoningBuffer += delta;
            yield { type: "reasoning-delta", delta };
          }
          break;
        }
        case "tool-input-start": {
          const id = String(part.id ?? part.toolCallId ?? "");
          const toolName = String(part.toolName ?? "");
          if (!id || !toolName) break;
          const isBuiltin =
            !hostToolNames.has(toolName) &&
            (options.isProviderBuiltinToolName?.(toolName) ?? false);
          if (isBuiltin) {
            const label = options.providerBuiltinToolLabel?.(toolName);
            yield {
              type: "provider-tool",
              id,
              name: toolName,
              ...(label ? { label } : {}),
              phase: "start",
            };
          } else {
            toolPreviewBuffers.set(id, { toolName, argsJson: "" });
            yield {
              type: "tool-call-preview",
              toolCallId: id,
              toolName,
              argumentsJson: "",
              done: false,
            };
          }
          break;
        }
        case "tool-input-delta": {
          const id = String(part.id ?? part.toolCallId ?? "");
          const delta = String(part.delta ?? part.argsTextDelta ?? "");
          const existing = toolPreviewBuffers.get(id);
          if (existing && delta.length > 0) {
            existing.argsJson += delta;
            yield {
              type: "tool-call-preview",
              toolCallId: id,
              toolName: existing.toolName,
              argumentsJson: existing.argsJson,
              done: false,
            };
          }
          break;
        }
        case "tool-input-end": {
          const id = String(part.id ?? part.toolCallId ?? "");
          const existing = toolPreviewBuffers.get(id);
          if (existing) {
            yield {
              type: "tool-call-preview",
              toolCallId: id,
              toolName: existing.toolName,
              argumentsJson: existing.argsJson,
              done: true,
            };
          }
          break;
        }
        case "tool-call": {
          const toolCallId = String(part.toolCallId ?? "");
          const toolName = String(part.toolName ?? "");
          if (!toolCallId || !toolName) break;
          const args = toJsonObject(part.input ?? part.args);
          const isBuiltin =
            !hostToolNames.has(toolName) &&
            (part.providerExecuted === true ||
              (options.isProviderBuiltinToolName?.(toolName) ?? false));
          if (isBuiltin) {
            const label = options.providerBuiltinToolLabel?.(toolName);
            providerToolParts.set(toolCallId, {
              type: "provider-tool",
              id: toolCallId,
              name: toolName,
              ...(label ? { label } : {}),
              status: "done",
              input: args,
            });
            yield {
              type: "provider-tool",
              id: toolCallId,
              name: toolName,
              ...(label ? { label } : {}),
              phase: "start",
              input: args,
            };
          } else if (!seenToolCallIds.has(toolCallId)) {
            seenToolCallIds.add(toolCallId);
            const rawArgs = toolPreviewBuffers.get(toolCallId)?.argsJson;
            toolCalls.push({
              id: toolCallId,
              name: toolName,
              arguments: args,
              ...(rawArgs !== undefined ? { rawArguments: rawArgs } : {}),
            });
          }
          break;
        }
        case "tool-result": {
          const toolCallId = String(part.toolCallId ?? "");
          const toolName = String(part.toolName ?? "");
          if (!toolCallId || !toolName) break;
          if (!hostToolNames.has(toolName)) {
            const label = options.providerBuiltinToolLabel?.(toolName);
            const output = toJsonValue(part.output ?? part.result);
            const prev = providerToolParts.get(toolCallId);
            const merged: ProviderToolPart = {
              type: "provider-tool",
              id: toolCallId,
              name: toolName,
              ...(label ? { label } : {}),
              status: "done",
              ...(prev?.input !== undefined ? { input: prev.input } : {}),
              output,
              expandable: true,
            };
            providerToolParts.set(toolCallId, merged);
            yield {
              type: "provider-tool",
              id: toolCallId,
              name: toolName,
              ...(label ? { label } : {}),
              phase: "done",
              ...(prev?.input !== undefined ? { input: prev.input } : {}),
              output,
              expandable: true,
            };
          }
          break;
        }
        case "tool-error": {
          const toolCallId = String(part.toolCallId ?? "");
          const toolName = String(part.toolName ?? "");
          if (!toolCallId || !toolName) break;
          if (!hostToolNames.has(toolName)) {
            const label = options.providerBuiltinToolLabel?.(toolName);
            const errOutput = toJsonValue(part.error ?? "Provider tool failed");
            providerToolParts.set(toolCallId, {
              type: "provider-tool",
              id: toolCallId,
              name: toolName,
              ...(label ? { label } : {}),
              status: "error",
              output: errOutput,
            });
            yield {
              type: "provider-tool",
              id: toolCallId,
              name: toolName,
              ...(label ? { label } : {}),
              phase: "error",
              output: errOutput,
            };
          }
          break;
        }
        case "finish-step": {
          if (part.usage) {
            latestUsage = normalizeAiSdkUsage(part.usage);
            yield { type: "usage", usage: latestUsage };
          }
          if (part.providerMetadata !== undefined) {
            lastProviderMetadata = part.providerMetadata;
          }
          if (part.response !== undefined) {
            lastResponse = part.response;
          }
          break;
        }
        case "finish": {
          finishReason = normalizeFinishReason(part.finishReason);
          if (part.totalUsage || part.usage) {
            latestUsage = normalizeAiSdkUsage(part.totalUsage ?? part.usage);
            yield { type: "usage", usage: latestUsage };
          }
          break;
        }
        case "abort": {
          const reason =
            typeof part.reason === "string" && part.reason.trim().length > 0
              ? part.reason.trim()
              : "Request aborted.";
          yield {
            type: "error",
            error: {
              kind: "aborted",
              retryable: false,
              message: reason,
            },
          };
          return;
        }
        case "error": {
          const classified = classifyPresetError(part.error, {
            ...(options.nonRetryableCodes ? { nonRetryableCodes: options.nonRetryableCodes } : {}),
            aborted: request.signal.aborted,
          });
          yield { type: "error", error: classified };
          return;
        }
      }
    }

    if (request.signal.aborted) {
      const abortReason = request.signal.reason;
      const message =
        abortReason instanceof Error && abortReason.message.trim().length > 0
          ? abortReason.message.trim()
          : typeof abortReason === "string" && abortReason.trim().length > 0
            ? abortReason.trim()
            : "Request aborted.";
      yield {
        type: "error",
        error: {
          kind: "aborted",
          retryable: false,
          message,
        },
      };
      return;
    }

    const [finalResponse, finalMetadata, finalReasoning] = await Promise.all([
      Promise.resolve(streamResult.response).catch(() => lastResponse),
      Promise.resolve(streamResult.providerMetadata).catch(() => lastProviderMetadata),
      Promise.resolve(streamResult.reasoning).catch(() => undefined),
    ]);

    const content: ProviderAssistantContentPart[] = [];
    if (reasoningBuffer.length > 0) {
      content.push({ type: "reasoning", text: reasoningBuffer });
    }
    for (const toolPart of providerToolParts.values()) {
      content.push(toolPart);
    }
    if (textBuffer.length > 0) {
      content.push({ type: "text", text: textBuffer });
    }
    for (const call of toolCalls) {
      content.push({
        type: "tool-call",
        toolCallId: call.id,
        toolName: call.name,
        arguments: call.arguments,
        ...(call.rawArguments !== undefined ? { rawArguments: call.rawArguments } : {}),
      });
    }

    const extractedData = options.extractProviderState?.({
      response: finalResponse ?? lastResponse,
      providerMetadata: finalMetadata ?? lastProviderMetadata,
      reasoning: finalReasoning,
    });
    const providerState: ProviderStateEnvelope | undefined =
      extractedData && Object.keys(extractedData).length > 0
        ? {
            producer: {
              instanceId: ctx.instanceId,
              model: request.model.name,
            },
            data: extractedData,
          }
        : undefined;

    const result: ProviderTurnResult = {
      assistant: {
        role: "assistant",
        content,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(providerState ? { providerState } : {}),
      },
      ...(providerState ? { providerState } : {}),
      usage: latestUsage,
      finishReason: toolCalls.length > 0 && finishReason === "stop" ? "tool-calls" : finishReason,
    };

    yield { type: "finish", result };
  } catch (error) {
    yield {
      type: "error",
      error: classifyPresetError(error, {
        ...(options.nonRetryableCodes ? { nonRetryableCodes: options.nonRetryableCodes } : {}),
        aborted: request.signal.aborted,
      }),
    };
  }
}

/** Shared JSON-Schema structured generation helper using AI SDK v7 `generateText` + `Output.object`. */
export async function generateAiSdkJsonSchema(options: {
  ctx: ProviderInstanceContext;
  request: ProviderJsonSchemaRequest;
  model: LanguageModel;
  providerOptions?: Record<string, Record<string, unknown>>;
  headers?: Record<string, string>;
  nonRetryableCodes?: ReadonlySet<string>;
}): Promise<ProviderJsonSchemaResult> {
  const { ctx, request } = options;
  try {
    const messages = await providerMessagesToAiSdkMessages({
      ...(request.system ? { system: request.system } : {}),
      messages: request.messages,
      assets: ctx.assets,
    });

    const response = await generateText({
      model: options.model,
      messages,
      allowSystemInMessages: true,
      output: Output.object({
        name: request.schemaName,
        schema: jsonSchema(request.schema as Parameters<typeof jsonSchema>[0]),
      }),
      ...(request.maxOutputTokens !== undefined
        ? { maxOutputTokens: request.maxOutputTokens }
        : {}),
      ...(options.headers ? { headers: options.headers } : {}),
      ...(options.providerOptions
        ? {
            providerOptions: options.providerOptions as NonNullable<
              Parameters<typeof generateText>[0]["providerOptions"]
            >,
          }
        : {}),
      abortSignal: request.signal,
    });

    return {
      value: toJsonValue(response.output),
      usage: normalizeAiSdkUsage(response.usage),
    };
  } catch (error) {
    throw new ProviderContractError(
      classifyPresetError(error, {
        ...(options.nonRetryableCodes ? { nonRetryableCodes: options.nonRetryableCodes } : {}),
        aborted: request.signal.aborted,
      }),
      { cause: error },
    );
  }
}
