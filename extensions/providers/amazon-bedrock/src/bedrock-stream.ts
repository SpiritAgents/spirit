import type { LanguageModel, ModelMessage } from "ai";

import {
  isJsonObject,
  ProviderContractError,
  type EffortToken,
  type JsonObject,
  type JsonValue,
  type ProviderAssetsAccessor,
  type ProviderAssistantMessage,
  type ProviderError,
  type ProviderInstanceContext,
  type ProviderJsonSchemaRequest,
  type ProviderJsonSchemaResult,
  type ProviderMessage,
  type ProviderStreamEvent,
  type ProviderTurnRequest,
} from "@spiritagent/provider";
import { asRecord } from "@spiritagent/provider/helpers";
import { lookupModelKnowledge } from "@spiritagent/provider/model-knowledge";
import {
  classifyPresetError,
  generateAiSdkJsonSchema,
  providerMessagesToAiSdkMessages,
  streamAiSdkTurn,
  type AiSdkAssistantReasoningPart,
} from "@spiritagent/provider/presets/stream-bridge";

const BEDROCK_DEFAULT_CACHE_POINT = { type: "default" } as const;
const BEDROCK_PROJECTED_SYSTEM_CONTEXT_PREFIX = "[HOST_CONTEXT_FROM_SYSTEM]";

const BEDROCK_UNSUPPORTED_CLAUDE_CACHE_PATTERN =
  /anthropic\.claude-(?:instant|v\d|3-(?:haiku|sonnet|opus)|3-5-sonnet-20240620)(?:$|[.:_-])/u;
const BEDROCK_UNSUPPORTED_NOVA_CACHE_PATTERN = /amazon\.nova-(?:canvas|reel|sonic)(?:$|[.:_-])/u;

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
  const rec = asRecord(branch);
  if (!rec) {
    return undefined;
  }
  const body = asRecord(rec.body);
  const bodyThinking = asRecord(body?.thinking);
  if (bodyThinking) {
    return { ...bodyThinking };
  }
  const providerOptions = asRecord(rec.providerOptions);
  const anthropic = asRecord(providerOptions?.anthropic);
  const anthropicThinking = asRecord(anthropic?.thinking);
  if (anthropicThinking) {
    const raw = { ...anthropicThinking };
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

  const thinkingSwitch = asRecord(knowledge.thinkingSwitch);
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
      asRecord((msg as { providerOptions?: unknown }).providerOptions) ?? {};
    const existingBedrock = asRecord(existingProviderOptions.bedrock) ?? {};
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

export function classifyBedrockError(raw: unknown, aborted: boolean): ProviderError {
  return classifyPresetError(raw, {
    aborted,
    defaultMessage: "Amazon Bedrock request failed.",
  });
}

function normalizeBedrockReasoningMetadata(value: unknown):
  | {
      bedrock: { signature?: string; redactedData?: string; redactedContent?: string };
      amazonBedrock: { signature?: string; redactedData?: string; redactedContent?: string };
    }
  | undefined {
  const meta = asRecord(value);
  if (!meta) {
    return undefined;
  }
  const rawNs = asRecord(meta.bedrock) ?? asRecord(meta.amazonBedrock);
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
    const partObj = asRecord(rawPart);
    if (!partObj || partObj.type !== "reasoning") {
      continue;
    }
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
): AiSdkAssistantReasoningPart[] | undefined {
  if (
    !producerScope ||
    !msg.providerState ||
    msg.providerState.producer.instanceId !== producerScope.instanceId ||
    msg.providerState.producer.model !== producerScope.model
  ) {
    return undefined;
  }
  const stored = msg.providerState.data.reasoningParts;
  if (!Array.isArray(stored)) {
    return undefined;
  }
  const parts: AiSdkAssistantReasoningPart[] = [];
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
  return parts.length > 0 ? parts : undefined;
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
  const converted = await providerMessagesToAiSdkMessages({
    ...(input.system ? { system: input.system } : {}),
    messages: input.messages,
    assets: input.assets,
    replayForeignReasoning: false,
    resolveAssistantReasoningParts: (msg) =>
      readProducerScopedBedrockReasoningParts(msg, input.producerScope),
    mapMidConversationSystemMessage: projectMidConversationSystemMessage,
  });

  return input.enablePromptCaching ? applyBedrockPromptCacheMarkers(converted) : converted;
}

/**
 * Streams a Bedrock Converse turn via the shared AI SDK stream bridge, applying Bedrock
 * `cachePoint` prompt caching, reasoning signature state extraction, and mid-conversation system
 * projection.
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

  const providerOptions = buildBedrockTurnProviderOptions(request);

  yield* streamAiSdkTurn({
    ctx,
    request,
    model,
    messages,
    ...(providerOptions ? { providerOptions } : {}),
    defaultErrorMessage: "Amazon Bedrock request failed.",
    extractProviderState: ({ reasoning }) => extractBedrockReasoningProviderState(reasoning),
  });
}

export async function generateBedrockJsonSchema(options: {
  ctx: ProviderInstanceContext;
  request: ProviderJsonSchemaRequest;
  model: LanguageModel;
}): Promise<ProviderJsonSchemaResult> {
  const { ctx, request, model } = options;
  let messages: ModelMessage[];
  try {
    messages = await buildBedrockModelMessages({
      ...(request.system ? { system: request.system } : {}),
      messages: request.messages,
      assets: ctx.assets,
      enablePromptCaching: false,
    });
  } catch (error) {
    throw new ProviderContractError(classifyBedrockError(error, request.signal.aborted), {
      cause: error,
    });
  }

  const providerOptions = buildBedrockTurnProviderOptions({
    purpose: request.purpose,
    model: request.model,
    knobs: request.knobs ?? {},
    system: request.system ?? [],
    messages: request.messages,
    tools: [],
    ...(request.maxOutputTokens !== undefined ? { maxOutputTokens: request.maxOutputTokens } : {}),
    signal: request.signal,
  });

  return generateAiSdkJsonSchema({
    ctx,
    request,
    model,
    messages,
    ...(providerOptions ? { providerOptions } : {}),
    defaultErrorMessage: "Amazon Bedrock request failed.",
  });
}
