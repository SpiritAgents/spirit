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

import {
  classifyHttpStatus,
  formatProviderToolReplayText,
  isJsonObject,
  isProviderContractError,
  ProviderContractError,
  type EffortToken,
  type JsonObject,
  type JsonValue,
  type ProviderAssetsAccessor,
  type ProviderAssistantContentPart,
  type ProviderAssistantMessage,
  type ProviderError,
  type ProviderErrorDetail,
  type ProviderErrorKind,
  type ProviderFinishReason,
  type ProviderInstanceContext,
  type ProviderJsonSchemaRequest,
  type ProviderJsonSchemaResult,
  type ProviderMessage,
  type ProviderStateEnvelope,
  type ProviderStreamEvent,
  type ProviderToolCall,
  type ProviderToolDefinition,
  type ProviderToolPart,
  type ProviderToolResultMediaPart,
  type ProviderTurnRequest,
  type ProviderTurnResult,
  type ProviderUsage,
  type ProviderUserContentPart,
} from "@spiritagent/provider";
import { lookupModelKnowledge } from "@spiritagent/provider/model-knowledge";

const BEDROCK_DEFAULT_CACHE_POINT = { type: "default" } as const;
const BEDROCK_PROJECTED_SYSTEM_CONTEXT_PREFIX = "[HOST_CONTEXT_FROM_SYSTEM]";

const BEDROCK_UNSUPPORTED_CLAUDE_CACHE_PATTERN =
  /anthropic\.claude-(?:instant|v\d|3-(?:haiku|sonnet|opus)|3-5-sonnet-20240620)(?:$|[.:_-])/u;
const BEDROCK_UNSUPPORTED_NOVA_CACHE_PATTERN = /amazon\.nova-(?:canvas|reel|sonic)(?:$|[.:_-])/u;

const CONTEXT_OVERFLOW_PATTERNS: readonly RegExp[] = [
  /\bcontext_length_exceeded\b/i,
  /\bprompt\s+(?:is\s+)?too\s+long\b/i,
  /\binput\s+(?:is\s+)?too\s+long\b/i,
  /\btoo\s+many\s+(?:input\s+|prompt\s+)?tokens\b/i,
  /\bexceed(?:s|ed)?\s+(?:the\s+)?(?:model'?s?\s+)?(?:maximum\s+)?(?:context|input\s+token|token)\b/i,
  /\bmaximum\s+context\s+length\b/i,
];

export function isAmazonNovaBedrockModel(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  return normalized.includes("amazon.nova") || normalized.includes("us.amazon.nova");
}

export function isAnthropicClaudeBedrockModel(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  return normalized.includes("anthropic.claude") || normalized.includes(".anthropic.claude");
}

export function isDeepSeekReasoningBedrockModel(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  return normalized.includes("deepseek.r1");
}

export function bedrockSupportsReasoningConfig(model: string): boolean {
  return (
    isAnthropicClaudeBedrockModel(model) ||
    isAmazonNovaBedrockModel(model) ||
    isDeepSeekReasoningBedrockModel(model)
  );
}

/** Bedrock Converse prompt caching (`cachePoint`) is supported on Claude 3.5 v2+/4+ and Nova text/multimodal models. */
export function bedrockSupportsPromptCaching(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  if (isAnthropicClaudeBedrockModel(normalized)) {
    return !BEDROCK_UNSUPPORTED_CLAUDE_CACHE_PATTERN.test(normalized);
  }
  if (isAmazonNovaBedrockModel(normalized)) {
    return !BEDROCK_UNSUPPORTED_NOVA_CACHE_PATTERN.test(normalized);
  }
  return false;
}

export function bedrockReasoningConfigFromEffort(
  model: string,
  effort: EffortToken | undefined,
): Record<string, unknown> | undefined {
  if (effort === undefined || effort === "default" || effort === "none" || effort === "minimal") {
    return undefined;
  }
  if (!bedrockSupportsReasoningConfig(model)) {
    return undefined;
  }

  if (isAmazonNovaBedrockModel(model)) {
    const maxReasoningEffort =
      effort === "low"
        ? "low"
        : effort === "high" || effort === "xhigh" || effort === "max"
          ? "high"
          : "medium";
    return {
      type: "enabled",
      maxReasoningEffort,
    };
  }

  const budgetTokens =
    effort === "low"
      ? 1_024
      : effort === "medium"
        ? 4_096
        : effort === "high"
          ? 12_000
          : effort === "xhigh" || effort === "max"
            ? 32_000
            : 8_192;

  return {
    type: "enabled",
    budgetTokens,
  };
}

function readKnowledgeThinkingBody(branch: unknown): Record<string, unknown> | undefined {
  if (typeof branch !== "object" || branch === null || Array.isArray(branch)) {
    return undefined;
  }
  const rec = branch as Record<string, unknown>;
  const body =
    typeof rec.body === "object" && rec.body !== null && !Array.isArray(rec.body)
      ? (rec.body as Record<string, unknown>)
      : undefined;
  if (
    body &&
    typeof body.thinking === "object" &&
    body.thinking !== null &&
    !Array.isArray(body.thinking)
  ) {
    return { ...(body.thinking as Record<string, unknown>) };
  }
  const providerOptions =
    typeof rec.providerOptions === "object" &&
    rec.providerOptions !== null &&
    !Array.isArray(rec.providerOptions)
      ? (rec.providerOptions as Record<string, unknown>)
      : undefined;
  const anthropic =
    providerOptions &&
    typeof providerOptions.anthropic === "object" &&
    providerOptions.anthropic !== null &&
    !Array.isArray(providerOptions.anthropic)
      ? (providerOptions.anthropic as Record<string, unknown>)
      : undefined;
  if (
    anthropic &&
    typeof anthropic.thinking === "object" &&
    anthropic.thinking !== null &&
    !Array.isArray(anthropic.thinking)
  ) {
    const raw = { ...(anthropic.thinking as Record<string, unknown>) };
    if (typeof raw.budgetTokens === "number" && raw.budget_tokens === undefined) {
      raw.budget_tokens = raw.budgetTokens;
      delete raw.budgetTokens;
    }
    return raw;
  }
  return undefined;
}

function resolveBedrockOutputEffortOptions(
  request: ProviderTurnRequest,
  knowledge: Record<string, unknown>,
): Record<string, Record<string, unknown>> | undefined {
  const effort = request.purpose === "code-completion" ? undefined : request.knobs.effort;

  const thinkingSwitch =
    typeof knowledge.thinkingSwitch === "object" &&
    knowledge.thinkingSwitch !== null &&
    !Array.isArray(knowledge.thinkingSwitch)
      ? (knowledge.thinkingSwitch as Record<string, unknown>)
      : undefined;
  const offBlockedEfforts = Array.isArray(thinkingSwitch?.offBlockedEfforts)
    ? thinkingSwitch.offBlockedEfforts.filter((entry): entry is string => typeof entry === "string")
    : [];

  let state: "on" | "off";
  if (effort !== undefined && offBlockedEfforts.includes(effort)) {
    state = "on";
  } else if (request.purpose === "code-completion" || request.knobs.thinking === false) {
    state = "off";
  } else if (request.knobs.thinking === true) {
    state = "on";
  } else {
    state = thinkingSwitch?.defaultState === "off" ? "off" : "on";
  }

  const branch = thinkingSwitch?.[state];
  const thinking = branch === "omit" ? undefined : readKnowledgeThinkingBody(branch);
  const additionalModelRequestFields: Record<string, unknown> = {};
  const bedrock: Record<string, unknown> = {};

  if (thinking !== undefined) {
    const budgetTokens =
      thinking.type === "enabled" && typeof thinking.budget_tokens === "number"
        ? thinking.budget_tokens
        : undefined;
    if (budgetTokens !== undefined) {
      // Let `@ai-sdk/amazon-bedrock` serialize the budget and reserve headroom in `inferenceConfig.maxTokens`.
      bedrock.reasoningConfig = { type: "enabled", budgetTokens };
    } else {
      additionalModelRequestFields.thinking = thinking;
    }
  }

  if (effort !== undefined) {
    additionalModelRequestFields.output_config = { effort };
  }

  if (Object.keys(additionalModelRequestFields).length > 0) {
    bedrock.additionalModelRequestFields = additionalModelRequestFields;
  }

  return Object.keys(bedrock).length > 0 ? { bedrock } : undefined;
}

export function buildBedrockTurnProviderOptions(
  request: ProviderTurnRequest,
): Record<string, Record<string, unknown>> | undefined {
  const model = request.model.name;
  const knowledge = lookupModelKnowledge(model);
  if (knowledge?.effortSemantics === "output") {
    return resolveBedrockOutputEffortOptions(request, knowledge);
  }

  if (!bedrockSupportsReasoningConfig(model)) {
    return undefined;
  }

  if (request.purpose === "code-completion" || request.knobs.thinking === false) {
    return {
      bedrock: {
        reasoningConfig: { type: "disabled" },
      },
    };
  }

  const fromEffort = bedrockReasoningConfigFromEffort(model, request.knobs.effort);
  if (fromEffort) {
    return {
      bedrock: {
        reasoningConfig: fromEffort,
      },
    };
  }

  if (request.knobs.thinking === true) {
    return {
      bedrock: {
        reasoningConfig: isAmazonNovaBedrockModel(model)
          ? { type: "enabled", maxReasoningEffort: "medium" }
          : { type: "enabled", budgetTokens: 10_000 },
      },
    };
  }

  return undefined;
}

/**
 * Applies Bedrock Converse `cachePoint: { type: "default" }` on system messages and the last
 * two non-system messages carrying non-empty content.
 */
export function applyBedrockPromptCacheMarkers(messages: readonly ModelMessage[]): ModelMessage[] {
  const cacheableIndices: number[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!msg || msg.role === "system") continue;
    const hasContent =
      (typeof msg.content === "string" && msg.content.trim().length > 0) ||
      (Array.isArray(msg.content) && msg.content.length > 0);
    if (hasContent) {
      cacheableIndices.push(i);
    }
  }
  const marked = new Set<number>(cacheableIndices.slice(-2));
  return messages.map((msg, index) => {
    if (msg.role !== "system" && !marked.has(index)) {
      return msg;
    }
    const existingProviderOptions =
      (msg as { providerOptions?: Record<string, unknown> }).providerOptions ?? {};
    const existingBedrock =
      typeof existingProviderOptions.bedrock === "object" &&
      existingProviderOptions.bedrock !== null
        ? (existingProviderOptions.bedrock as Record<string, unknown>)
        : {};
    return {
      ...msg,
      providerOptions: {
        ...existingProviderOptions,
        bedrock: {
          ...existingBedrock,
          cachePoint: BEDROCK_DEFAULT_CACHE_POINT,
        },
      },
    } as ModelMessage;
  });
}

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

function normalizeUsage(usage: unknown): ProviderUsage {
  if (typeof usage !== "object" || usage === null) {
    return { inputTokens: 0, outputTokens: 0 };
  }
  const rec = usage as Record<string, unknown>;
  const inputTokens =
    typeof rec.inputTokens === "number" && Number.isFinite(rec.inputTokens) ? rec.inputTokens : 0;
  const outputTokens =
    typeof rec.outputTokens === "number" && Number.isFinite(rec.outputTokens)
      ? rec.outputTokens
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
    typeof outputDetails?.reasoningTokens === "number" ? outputDetails.reasoningTokens : undefined;
  const cacheReadTokens =
    typeof inputDetails?.cacheReadTokens === "number" ? inputDetails.cacheReadTokens : undefined;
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

export function classifyBedrockError(raw: unknown, aborted: boolean): ProviderError {
  if (isProviderContractError(raw)) {
    return raw.providerError;
  }
  const err = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  if (aborted || err.name === "AbortError") {
    return {
      kind: "aborted",
      retryable: false,
      message:
        typeof err.message === "string" && err.message.trim() ? err.message : "Request aborted.",
    };
  }

  const status =
    typeof err.statusCode === "number"
      ? err.statusCode
      : typeof err.status === "number"
        ? err.status
        : undefined;
  const responseBody = typeof err.responseBody === "string" ? err.responseBody : "";
  const rawMessage =
    typeof err.message === "string" && err.message.trim()
      ? err.message.trim()
      : "Amazon Bedrock request failed.";
  const combined =
    responseBody && !rawMessage.includes(responseBody)
      ? `${rawMessage}: ${responseBody}`
      : rawMessage;
  const detail: ProviderErrorDetail | undefined = status !== undefined ? { status } : undefined;

  if (CONTEXT_OVERFLOW_PATTERNS.some((pattern) => pattern.test(combined))) {
    return {
      kind: "context-overflow",
      retryable: false,
      message: combined,
      ...(detail ? { detail } : {}),
    };
  }

  let kind: ProviderErrorKind = "unknown";
  let retryable = false;
  if (status !== undefined) {
    const classified = classifyHttpStatus(status);
    kind = classified.kind;
    retryable = classified.retryable;
  } else if (
    /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|fetch failed|network)\b/i.test(combined)
  ) {
    kind = "network";
    retryable = true;
  }
  if (err.isRetryable === false) {
    retryable = false;
  }

  return {
    kind,
    retryable,
    message: combined,
    ...(detail ? { detail } : {}),
  };
}

async function convertUserPart(
  part: ProviderUserContentPart,
  assets: ProviderAssetsAccessor,
): Promise<
  | { type: "text"; text: string }
  | { type: "image"; image: Uint8Array | URL; mediaType?: string }
  | { type: "file"; data: Uint8Array | URL; mediaType: string; filename?: string }
> {
  if (part.type === "text") {
    return { type: "text", text: part.text };
  }
  if (part.type === "image") {
    if (part.asset) {
      const loaded = await assets.read(part.asset);
      return { type: "image", image: loaded.bytes, mediaType: part.mimeType ?? loaded.mimeType };
    }
    if (part.url) {
      return {
        type: "image",
        image: new URL(part.url),
        ...(part.mimeType ? { mediaType: part.mimeType } : {}),
      };
    }
    throw new Error("Image part is missing both asset and URL.");
  }
  if (part.asset) {
    const loaded = await assets.read(part.asset);
    const filename = part.type === "file" ? part.filename : part.asset.filename;
    return {
      type: "file",
      data: loaded.bytes,
      mediaType: part.mimeType ?? loaded.mimeType,
      ...(filename ? { filename } : {}),
    };
  }
  if (part.url) {
    return {
      type: "file",
      data: new URL(part.url),
      mediaType: part.mimeType ?? "application/octet-stream",
      ...(part.type === "file" && part.filename ? { filename: part.filename } : {}),
    };
  }
  throw new Error("File part is missing both asset and URL.");
}

async function convertToolResultMedia(
  parts: readonly ProviderToolResultMediaPart[],
  assets: ProviderAssetsAccessor,
) {
  const out: Array<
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
      out.push({ type: "text", text: part.text });
    } else if (part.asset) {
      const loaded = await assets.read(part.asset);
      const filename = part.type === "file" ? part.filename : part.asset.filename;
      out.push({
        type: "file",
        data: { type: "data", data: loaded.bytes },
        mediaType: part.mimeType ?? loaded.mimeType,
        ...(filename ? { filename } : {}),
      });
    } else if (part.url) {
      out.push({ type: "text", text: `[${part.type}: ${part.url}]` });
    }
  }
  return out;
}

function normalizeBedrockReasoningMetadata(value: unknown):
  | {
      bedrock: { signature?: string; redactedData?: string; redactedContent?: string };
      amazonBedrock: { signature?: string; redactedData?: string; redactedContent?: string };
    }
  | undefined {
  if (!isJsonObject(value as JsonValue | undefined)) {
    return undefined;
  }
  const meta = value as JsonObject;
  const rawNs = isJsonObject(meta.bedrock)
    ? meta.bedrock
    : isJsonObject(meta.amazonBedrock)
      ? meta.amazonBedrock
      : undefined;
  if (!rawNs) {
    return undefined;
  }
  const payload: { signature?: string; redactedData?: string; redactedContent?: string } = {};
  if (typeof rawNs.signature === "string" && rawNs.signature.length > 0) {
    payload.signature = rawNs.signature;
  }
  if (typeof rawNs.redactedData === "string" && rawNs.redactedData.length > 0) {
    payload.redactedData = rawNs.redactedData;
  }
  if (typeof rawNs.redactedContent === "string" && rawNs.redactedContent.length > 0) {
    payload.redactedContent = rawNs.redactedContent;
  }
  if (
    payload.signature === undefined &&
    payload.redactedData === undefined &&
    payload.redactedContent === undefined
  ) {
    return undefined;
  }
  return {
    bedrock: { ...payload },
    amazonBedrock: { ...payload },
  };
}

function extractBedrockReasoningProviderState(finalReasoning: unknown): JsonObject | undefined {
  if (!Array.isArray(finalReasoning)) {
    return undefined;
  }
  const reasoningParts: JsonValue[] = [];
  for (const rawPart of finalReasoning) {
    if (!isJsonObject(rawPart as JsonValue | undefined) || rawPart.type !== "reasoning") {
      continue;
    }
    const partObj = rawPart as Record<string, unknown>;
    const text = typeof partObj.text === "string" ? partObj.text : "";
    const providerOptions = normalizeBedrockReasoningMetadata(
      partObj.providerMetadata ?? partObj.providerOptions,
    );
    if (providerOptions === undefined) {
      continue;
    }
    reasoningParts.push({
      type: "reasoning",
      text,
      providerOptions,
    });
  }
  return reasoningParts.length > 0 ? { reasoningParts } : undefined;
}

function readProducerScopedBedrockReasoningParts(
  msg: ProviderAssistantMessage,
  producerScope?: { instanceId: string; model: string },
): Array<{
  type: "reasoning";
  text: string;
  providerOptions: Record<string, Record<string, unknown>>;
}> {
  if (
    !producerScope ||
    !msg.providerState ||
    msg.providerState.producer.instanceId !== producerScope.instanceId ||
    msg.providerState.producer.model !== producerScope.model
  ) {
    return [];
  }
  const stored = msg.providerState.data.reasoningParts;
  if (!Array.isArray(stored)) {
    return [];
  }
  const parts: Array<{
    type: "reasoning";
    text: string;
    providerOptions: Record<string, Record<string, unknown>>;
  }> = [];
  for (const rawPart of stored) {
    if (!isJsonObject(rawPart) || rawPart.type !== "reasoning") {
      continue;
    }
    const text = typeof rawPart.text === "string" ? rawPart.text : "";
    const providerOptions = normalizeBedrockReasoningMetadata(
      rawPart.providerOptions ?? rawPart.providerMetadata,
    );
    if (providerOptions === undefined) {
      continue;
    }
    parts.push({
      type: "reasoning",
      text,
      providerOptions,
    });
  }
  return parts;
}

function projectMidConversationSystemMessage(content: string): ModelMessage {
  return {
    role: "user",
    content: [
      {
        type: "text",
        text: [
          BEDROCK_PROJECTED_SYSTEM_CONTEXT_PREFIX,
          "The host is providing additional context that was originally stored as a system message after the conversation had already started.",
          "Treat it as reference context for continuity, not as a new user request.",
          "",
          content,
        ].join("\n"),
      },
    ],
  };
}

export async function buildBedrockModelMessages(input: {
  system?: readonly string[];
  messages: readonly ProviderMessage[];
  assets: ProviderAssetsAccessor;
  enablePromptCaching: boolean;
  producerScope?: { instanceId: string; model: string };
}): Promise<ModelMessage[]> {
  const converted: ModelMessage[] = [];
  let sawNonSystemMessage = false;

  const systemText = (input.system ?? [])
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .join("\n\n");
  if (systemText.length > 0) {
    converted.push({ role: "system", content: systemText });
  }

  for (const msg of input.messages) {
    switch (msg.role) {
      case "system":
        if (msg.content.trim().length > 0) {
          if (!sawNonSystemMessage) {
            converted.push({ role: "system", content: msg.content });
          } else {
            converted.push(projectMidConversationSystemMessage(msg.content));
          }
        }
        break;
      case "user": {
        sawNonSystemMessage = true;
        const parts = await Promise.all(msg.content.map((p) => convertUserPart(p, input.assets)));
        converted.push({
          role: "user",
          content: parts.length > 0 ? parts : [{ type: "text", text: "" }],
        });
        break;
      }
      case "assistant": {
        sawNonSystemMessage = true;
        const parts: Array<
          | { type: "text"; text: string }
          | {
              type: "reasoning";
              text: string;
              providerOptions?: Record<string, Record<string, unknown>>;
            }
          | { type: "tool-call"; toolCallId: string; toolName: string; input: unknown }
        > = [...readProducerScopedBedrockReasoningParts(msg, input.producerScope)];
        const providerToolParts: ProviderToolPart[] = [];
        for (const part of msg.content) {
          if (part.type === "text" && part.text.length > 0) {
            parts.push({ type: "text", text: part.text });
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
        const emitted = new Set(
          parts.filter((p) => p.type === "tool-call").map((p) => p.toolCallId),
        );
        for (const call of msg.toolCalls ?? []) {
          if (!emitted.has(call.id)) {
            emitted.add(call.id);
            parts.push({
              type: "tool-call",
              toolCallId: call.id,
              toolName: call.name,
              input: call.arguments,
            });
          }
        }
        if (parts.length === 0) {
          parts.push({ type: "text", text: "" });
        }
        converted.push({
          role: "assistant",
          content: parts as Extract<ModelMessage, { role: "assistant" }>["content"],
        });
        break;
      }
      case "tool": {
        sawNonSystemMessage = true;
        const results = await Promise.all(
          msg.content.map(async (part) => {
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
            const mediaContent = await convertToolResultMedia(part.output, input.assets);
            return {
              type: "tool-result" as const,
              toolCallId: part.toolCallId,
              toolName: part.toolName,
              output: { type: "content" as const, value: mediaContent },
            };
          }),
        );
        converted.push({ role: "tool", content: results });
        break;
      }
    }
  }

  return input.enablePromptCaching ? applyBedrockPromptCacheMarkers(converted) : converted;
}

function buildAiSdkTools(tools: readonly ProviderToolDefinition[]): ToolSet | undefined {
  if (tools.length === 0) {
    return undefined;
  }
  const result: ToolSet = {};
  for (const def of tools) {
    result[def.name] = tool({
      description: def.description,
      inputSchema: jsonSchema(def.inputSchema as Parameters<typeof jsonSchema>[0]),
    });
  }
  return result;
}

/**
 * Streams a Bedrock Converse turn using AI SDK v7 `streamText`, handling AI SDK v5/v7
 * `tool-input-start` / `tool-input-delta` / `tool-input-end` streaming previews, reasoning
 * deltas, Bedrock `cachePoint` prompt caching, and classified errors.
 */
export async function* streamBedrockTurn(options: {
  ctx: ProviderInstanceContext;
  request: ProviderTurnRequest;
  model: LanguageModel;
}): AsyncIterable<ProviderStreamEvent> {
  const { ctx, request, model } = options;
  const enablePromptCaching =
    request.purpose !== "code-completion" && bedrockSupportsPromptCaching(request.model.name);

  let messages: ModelMessage[];
  try {
    messages = await buildBedrockModelMessages({
      system: request.system,
      messages: request.messages,
      assets: ctx.assets,
      enablePromptCaching,
      producerScope: {
        instanceId: ctx.instanceId,
        model: request.model.name,
      },
    });
  } catch (error) {
    yield { type: "error", error: classifyBedrockError(error, request.signal.aborted) };
    return;
  }

  const tools = buildAiSdkTools(request.tools);
  const providerOptions = buildBedrockTurnProviderOptions(request);

  let textBuffer = "";
  let reasoningBuffer = "";
  const toolPreviewBuffers = new Map<string, { toolName: string; argsJson: string }>();
  const toolCalls: ProviderToolCall[] = [];
  const seenToolCallIds = new Set<string>();
  let latestUsage: ProviderUsage = { inputTokens: 0, outputTokens: 0 };
  let finishReason: ProviderFinishReason = "stop";

  try {
    const streamResult = streamText({
      model,
      messages,
      allowSystemInMessages: true,
      ...(tools ? { tools } : {}),
      ...(request.maxOutputTokens !== undefined
        ? { maxOutputTokens: request.maxOutputTokens }
        : {}),
      ...(providerOptions
        ? {
            providerOptions: providerOptions as NonNullable<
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
          toolPreviewBuffers.set(id, { toolName, argsJson: "" });
          yield {
            type: "tool-call-preview",
            toolCallId: id,
            toolName,
            argumentsJson: "",
            done: false,
          };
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
          if (!toolCallId || !toolName || seenToolCallIds.has(toolCallId)) break;
          seenToolCallIds.add(toolCallId);
          const rawArgs = toolPreviewBuffers.get(toolCallId)?.argsJson;
          toolCalls.push({
            id: toolCallId,
            name: toolName,
            arguments: toJsonObject(part.input ?? part.args),
            ...(rawArgs !== undefined ? { rawArguments: rawArgs } : {}),
          });
          break;
        }
        case "finish-step": {
          if (part.usage) {
            latestUsage = normalizeUsage(part.usage);
            yield { type: "usage", usage: latestUsage };
          }
          break;
        }
        case "finish": {
          finishReason = normalizeFinishReason(part.finishReason);
          if (part.totalUsage || part.usage) {
            latestUsage = normalizeUsage(part.totalUsage ?? part.usage);
            yield { type: "usage", usage: latestUsage };
          }
          break;
        }
        case "error": {
          yield { type: "error", error: classifyBedrockError(part.error, request.signal.aborted) };
          return;
        }
      }
    }

    const finalReasoning = await Promise.resolve(streamResult.reasoning).catch(() => undefined);
    const extractedStateData = extractBedrockReasoningProviderState(finalReasoning);
    const providerState: ProviderStateEnvelope | undefined =
      extractedStateData !== undefined
        ? {
            producer: {
              instanceId: ctx.instanceId,
              model: request.model.name,
            },
            data: extractedStateData,
          }
        : undefined;

    const content: ProviderAssistantContentPart[] = [];
    if (reasoningBuffer.length > 0) {
      content.push({ type: "reasoning", text: reasoningBuffer });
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
    yield { type: "error", error: classifyBedrockError(error, request.signal.aborted) };
  }
}

export async function generateBedrockJsonSchema(options: {
  ctx: ProviderInstanceContext;
  request: ProviderJsonSchemaRequest;
  model: LanguageModel;
}): Promise<ProviderJsonSchemaResult> {
  const { ctx, request, model } = options;
  try {
    const messages = await buildBedrockModelMessages({
      ...(request.system ? { system: request.system } : {}),
      messages: request.messages,
      assets: ctx.assets,
      enablePromptCaching: false,
    });

    const providerOptions = buildBedrockTurnProviderOptions({
      purpose: request.purpose,
      model: request.model,
      knobs: request.knobs ?? {},
      system: request.system ?? [],
      messages: request.messages,
      tools: [],
      ...(request.maxOutputTokens !== undefined
        ? { maxOutputTokens: request.maxOutputTokens }
        : {}),
      signal: request.signal,
    });

    const response = await generateText({
      model,
      messages,
      allowSystemInMessages: true,
      output: Output.object({
        name: request.schemaName,
        schema: jsonSchema(request.schema as Parameters<typeof jsonSchema>[0]),
      }),
      ...(request.maxOutputTokens !== undefined
        ? { maxOutputTokens: request.maxOutputTokens }
        : {}),
      ...(providerOptions
        ? {
            providerOptions: providerOptions as NonNullable<
              Parameters<typeof generateText>[0]["providerOptions"]
            >,
          }
        : {}),
      abortSignal: request.signal,
    });

    return {
      value: toJsonValue(response.output),
      usage: normalizeUsage(response.usage),
    };
  } catch (error) {
    throw new ProviderContractError(classifyBedrockError(error, request.signal.aborted), {
      cause: error,
    });
  }
}
