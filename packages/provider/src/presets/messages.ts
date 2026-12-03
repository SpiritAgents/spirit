import { createAnthropic } from "@ai-sdk/anthropic";
import type { LanguageModel, ToolSet } from "ai";

import type {
  ProviderChatCapability,
  ProviderInstanceContext,
  ProviderJsonSchemaCapability,
  ProviderJsonSchemaRequest,
  ProviderTurnRequest,
} from "../contract.js";
import { lookupModelKnowledge } from "../model-knowledge/records.js";
import type { JsonObject, JsonValue, ProviderAssistantMessage } from "../types.js";
import { isJsonObject } from "../types.js";
import {
  providerMessagesToAiSdkMessages,
  type AiSdkAssistantReasoningPart,
} from "./shared/messages.js";
import {
  ANTHROPIC_EPHEMERAL_CACHE_CONTROL,
  applyAnthropicPromptCacheMarkers,
} from "./shared/prompt-cache.js";
import { generateAiSdkJsonSchema, streamAiSdkTurn } from "./shared/stream-bridge.js";

export interface MessagesPresetOptions {
  baseUrl?: string;
  apiKey?: string | (() => Promise<string | undefined>);
  headers?: Record<string, string>;
  fetch?: typeof globalThis.fetch;
  /** Enables Anthropic ephemeral prompt cache control breakpoints (default: true). */
  promptCaching?: boolean;
  /** Optional override for `@ai-sdk/anthropic`'s `toolStreaming` option. */
  toolStreaming?: boolean;
  /** Optional default thinking token budget when budgeted thinking is enabled. */
  thinkingBudgetTokens?: number;
  /** Optional custom resolver for the `anthropic.thinking` wire object (`undefined` omits it). */
  buildThinkingOptions?: (request: ProviderTurnRequest) => Record<string, unknown> | undefined;
  /** Optional custom AI SDK model factory (e.g. `@ai-sdk/minimax`). */
  createModel?: (input: {
    modelName: string;
    apiKey: string | undefined;
    fetch: typeof globalThis.fetch;
  }) => LanguageModel | Promise<LanguageModel>;
  buildHeaders?: (
    request: ProviderTurnRequest | ProviderJsonSchemaRequest,
  ) => Record<string, string> | undefined;
  buildProviderOptions?: (
    request: ProviderTurnRequest,
  ) => Record<string, Record<string, unknown>> | undefined;
  buildExtraTools?: (request: ProviderTurnRequest) => ToolSet | undefined;
  isProviderBuiltinToolName?: (toolName: string) => boolean;
  providerBuiltinToolLabel?: (toolName: string) => string;
  nonRetryableCodes?: ReadonlySet<string>;
}

async function resolveApiKey(
  apiKey: string | (() => Promise<string | undefined>) | undefined,
): Promise<string | undefined> {
  if (typeof apiKey === "function") {
    return apiKey();
  }
  return apiKey;
}

const DEFAULT_THINKING_BUDGET_TOKENS = 10_000;

function jsonSchemaRequestAsTurnRequest(request: ProviderJsonSchemaRequest): ProviderTurnRequest {
  return {
    purpose: request.purpose,
    model: request.model,
    knobs: request.knobs ?? {},
    system: request.system ?? [],
    messages: request.messages,
    tools: [],
    ...(request.maxOutputTokens !== undefined ? { maxOutputTokens: request.maxOutputTokens } : {}),
    signal: request.signal,
  };
}

function mergeProviderOptions(
  base: Record<string, Record<string, unknown>>,
  extra: Record<string, Record<string, unknown>> | undefined,
): Record<string, Record<string, unknown>> {
  const merged: Record<string, Record<string, unknown>> = {};
  for (const [ns, value] of Object.entries(base)) {
    const clean: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry !== undefined) {
        clean[key] = entry;
      }
    }
    if (Object.keys(clean).length > 0) {
      merged[ns] = clean;
    }
  }
  for (const [ns, value] of Object.entries(extra ?? {})) {
    const nextNs: Record<string, unknown> = { ...merged[ns] };
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) {
        delete nextNs[key];
      } else {
        nextNs[key] = entry;
      }
    }
    if (Object.keys(nextNs).length > 0) {
      merged[ns] = nextNs;
    } else {
      delete merged[ns];
    }
  }
  return merged;
}

function normalizeAnthropicReasoningMetadata(
  value: unknown,
): { anthropic: { signature?: string; redactedData?: string } } | undefined {
  if (!isJsonObject(value as JsonValue | undefined)) {
    return undefined;
  }
  const metadata = value as JsonObject;
  const anthropic = metadata.anthropic;
  if (!isJsonObject(anthropic as JsonValue | undefined)) {
    return undefined;
  }
  const anthropicObj = anthropic as JsonObject;
  const out: { signature?: string; redactedData?: string } = {};
  if (typeof anthropicObj.signature === "string" && anthropicObj.signature.length > 0) {
    out.signature = anthropicObj.signature;
  }
  if (typeof anthropicObj.redactedData === "string" && anthropicObj.redactedData.length > 0) {
    out.redactedData = anthropicObj.redactedData;
  }
  if (out.signature === undefined && out.redactedData === undefined) {
    return undefined;
  }
  return { anthropic: out };
}

function extractMessagesProviderState(input: {
  response: unknown;
  providerMetadata: unknown;
  reasoning?: unknown;
}): JsonObject | undefined {
  if (!Array.isArray(input.reasoning)) {
    return undefined;
  }
  const reasoningParts: JsonValue[] = [];
  for (const rawPart of input.reasoning) {
    if (!isJsonObject(rawPart) || rawPart.type !== "reasoning") {
      continue;
    }
    const text = typeof rawPart.text === "string" ? rawPart.text : "";
    const providerOptions = normalizeAnthropicReasoningMetadata(
      rawPart.providerMetadata ?? rawPart.providerOptions,
    );
    if (text.length === 0 && providerOptions === undefined) {
      continue;
    }
    reasoningParts.push({
      type: "reasoning",
      text,
      ...(providerOptions !== undefined ? { providerOptions } : {}),
    });
  }
  return reasoningParts.length > 0 ? { reasoningParts } : undefined;
}

function extractStoredAnthropicReasoningParts(
  data: JsonObject,
): AiSdkAssistantReasoningPart[] | undefined {
  const stored = data.reasoningParts;
  if (!Array.isArray(stored) || stored.length === 0) {
    return undefined;
  }
  const parts: AiSdkAssistantReasoningPart[] = [];
  for (const rawPart of stored) {
    if (!isJsonObject(rawPart) || rawPart.type !== "reasoning") {
      continue;
    }
    const text = typeof rawPart.text === "string" ? rawPart.text : "";
    const providerOptions = normalizeAnthropicReasoningMetadata(
      rawPart.providerOptions ?? rawPart.providerMetadata,
    );
    if (text.length === 0 && providerOptions === undefined) {
      continue;
    }
    parts.push({
      type: "reasoning",
      text,
      ...(providerOptions !== undefined ? { providerOptions } : {}),
    });
  }
  return parts.length > 0 ? parts : undefined;
}

function readThinkingFromKnowledgeBranch(branch: unknown): Record<string, unknown> | undefined {
  if (typeof branch !== "object" || branch === null || Array.isArray(branch)) {
    return undefined;
  }
  const rec = branch as Record<string, unknown>;
  const providerOptions =
    typeof rec.providerOptions === "object" &&
    rec.providerOptions !== null &&
    !Array.isArray(rec.providerOptions)
      ? (rec.providerOptions as Record<string, unknown>)
      : undefined;
  if (providerOptions) {
    const anthropic = providerOptions.anthropic;
    if (
      typeof anthropic === "object" &&
      anthropic !== null &&
      !Array.isArray(anthropic) &&
      typeof (anthropic as Record<string, unknown>).thinking === "object" &&
      (anthropic as Record<string, unknown>).thinking !== null
    ) {
      return {
        ...((anthropic as Record<string, unknown>).thinking as Record<string, unknown>),
      };
    }
    for (const nsVal of Object.values(providerOptions)) {
      if (
        typeof nsVal === "object" &&
        nsVal !== null &&
        !Array.isArray(nsVal) &&
        typeof (nsVal as Record<string, unknown>).thinking === "object" &&
        (nsVal as Record<string, unknown>).thinking !== null
      ) {
        return {
          ...((nsVal as Record<string, unknown>).thinking as Record<string, unknown>),
        };
      }
    }
  }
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
    const rawThinking = body.thinking as Record<string, unknown>;
    const normalized: Record<string, unknown> = { ...rawThinking };
    if (typeof normalized.budget_tokens === "number" && normalized.budgetTokens === undefined) {
      normalized.budgetTokens = normalized.budget_tokens;
      delete normalized.budget_tokens;
    }
    return normalized;
  }
  return undefined;
}

function clampBudgetedThinking(
  thinking: Record<string, unknown>,
  overrideBudget: number | undefined,
  maxOutputTokens: number | undefined,
): Record<string, unknown> | undefined {
  if (thinking.type !== "enabled") {
    return thinking;
  }
  let budget =
    overrideBudget ??
    (typeof thinking.budgetTokens === "number"
      ? thinking.budgetTokens
      : DEFAULT_THINKING_BUDGET_TOKENS);
  if (maxOutputTokens !== undefined) {
    if (maxOutputTokens <= 1) {
      return undefined;
    }
    if (budget >= maxOutputTokens) {
      budget = maxOutputTokens - 1;
    }
  }
  return {
    ...thinking,
    budgetTokens: budget,
  };
}

/**
 * Resolves the `anthropic.thinking` wire configuration for a Messages request using bundled model
 * knowledge (adaptive vs budgeted vs `between_tools` vs `disabled`/omitted) and clamps budgeted
 * thinking strictly below `request.maxOutputTokens` when set.
 */
export function resolveMessagesThinkingOption(
  request: ProviderTurnRequest,
  options?: Pick<MessagesPresetOptions, "thinkingBudgetTokens" | "buildThinkingOptions">,
): Record<string, unknown> | undefined {
  if (options?.buildThinkingOptions) {
    return options.buildThinkingOptions(request);
  }

  const knowledge = lookupModelKnowledge(request.model.name);
  const thinkingSwitch =
    typeof knowledge?.thinkingSwitch === "object" && knowledge.thinkingSwitch !== null
      ? (knowledge.thinkingSwitch as Record<string, unknown>)
      : undefined;
  const thinkingCapabilities =
    typeof knowledge?.thinkingCapabilities === "object" && knowledge.thinkingCapabilities !== null
      ? (knowledge.thinkingCapabilities as Record<string, unknown>)
      : undefined;
  const types =
    typeof thinkingCapabilities?.types === "object" && thinkingCapabilities.types !== null
      ? (thinkingCapabilities.types as Record<string, unknown>)
      : undefined;

  const resolveOffThinking = (): Record<string, unknown> | undefined => {
    if (thinkingSwitch?.off === "omit") {
      return undefined;
    }
    const branchThinking = readThinkingFromKnowledgeBranch(thinkingSwitch?.off);
    if (branchThinking) {
      return branchThinking;
    }
    if (types?.disabled === false) {
      if (types?.betweenTools === true) {
        return { type: "between_tools" };
      }
      return undefined;
    }
    return { type: "disabled" };
  };

  if (request.purpose === "code-completion") {
    return resolveOffThinking();
  }

  if (request.knobs.thinking === true) {
    const branchThinking = readThinkingFromKnowledgeBranch(thinkingSwitch?.on);
    if (branchThinking) {
      return clampBudgetedThinking(
        branchThinking,
        options?.thinkingBudgetTokens,
        request.maxOutputTokens,
      );
    }
    if (types?.adaptive === true && types?.enabled === false) {
      return { type: "adaptive" };
    }
    return clampBudgetedThinking(
      {
        type: "enabled",
        budgetTokens: options?.thinkingBudgetTokens ?? DEFAULT_THINKING_BUDGET_TOKENS,
      },
      options?.thinkingBudgetTokens,
      request.maxOutputTokens,
    );
  }

  if (request.knobs.thinking === false) {
    return resolveOffThinking();
  }

  return undefined;
}

/** Creates opt-in Messages `chat` and `jsonSchema` capabilities over the provider contract. */
export function createMessagesPreset(
  ctx: ProviderInstanceContext,
  options: MessagesPresetOptions = {},
): {
  chat: ProviderChatCapability;
  jsonSchema: ProviderJsonSchemaCapability;
} {
  const effectiveFetch = options.fetch ?? ctx.fetch;
  const usePromptCaching = options.promptCaching ?? true;

  const resolveModel = async (modelName: string): Promise<LanguageModel> => {
    const apiKey = await resolveApiKey(options.apiKey);
    if (options.createModel) {
      return options.createModel({ modelName, apiKey, fetch: effectiveFetch });
    }
    const client = createAnthropic({
      ...(options.baseUrl ? { baseURL: options.baseUrl } : {}),
      ...(apiKey !== undefined ? { apiKey } : {}),
      ...(options.headers ? { headers: options.headers } : {}),
      fetch: effectiveFetch,
    });
    return client(modelName);
  };

  const resolveProviderOptions = (
    request: ProviderTurnRequest,
  ): Record<string, Record<string, unknown>> => {
    const anthropicOpts: Record<string, unknown> = {};
    const thinking = resolveMessagesThinkingOption(request, options);
    if (thinking !== undefined) {
      anthropicOpts.thinking = thinking;
    }

    if (request.purpose !== "code-completion" && request.knobs.effort !== undefined) {
      anthropicOpts.effort = request.knobs.effort;
    }

    if (request.knobs.serviceTier === "fast") {
      anthropicOpts.speed = "fast";
    } else if (
      request.knobs.serviceTier === "auto" ||
      request.knobs.serviceTier === "standard_only"
    ) {
      anthropicOpts.serviceTier = request.knobs.serviceTier;
    }

    if (options.toolStreaming !== undefined) {
      anthropicOpts.toolStreaming = options.toolStreaming;
    }

    return mergeProviderOptions(
      Object.keys(anthropicOpts).length > 0 ? { anthropic: anthropicOpts } : {},
      options.buildProviderOptions?.(request),
    );
  };

  const chat: ProviderChatCapability = {
    async *streamTurn(request) {
      const model = await resolveModel(request.model.name);
      const headers = {
        ...options.headers,
        ...options.buildHeaders?.(request),
      };

      const rawMessages = await providerMessagesToAiSdkMessages({
        system: request.system,
        messages: request.messages,
        assets: ctx.assets,
        replayForeignReasoning: false,
        resolveAssistantReasoningParts: (message: ProviderAssistantMessage) => {
          if (
            !message.providerState ||
            message.providerState.producer.instanceId !== ctx.instanceId ||
            message.providerState.producer.model !== request.model.name
          ) {
            return undefined;
          }
          return extractStoredAnthropicReasoningParts(message.providerState.data);
        },
      });

      const shouldCache = usePromptCaching && request.purpose !== "code-completion";
      const messages = shouldCache ? applyAnthropicPromptCacheMarkers(rawMessages) : rawMessages;

      const providerOptions = resolveProviderOptions(request);
      const extraTools = options.buildExtraTools?.(request);

      yield* streamAiSdkTurn({
        ctx,
        request,
        model,
        messages,
        ...(extraTools ? { extraTools } : {}),
        ...(shouldCache
          ? {
              lastToolProviderOptions: {
                anthropic: { cacheControl: ANTHROPIC_EPHEMERAL_CACHE_CONTROL },
              },
            }
          : {}),
        ...(Object.keys(providerOptions).length > 0 ? { providerOptions } : {}),
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(options.nonRetryableCodes ? { nonRetryableCodes: options.nonRetryableCodes } : {}),
        isProviderBuiltinToolName:
          options.isProviderBuiltinToolName ??
          ((name) => name === "web_search" || name.startsWith("web_search_")),
        ...(options.providerBuiltinToolLabel
          ? { providerBuiltinToolLabel: options.providerBuiltinToolLabel }
          : {}),
        extractProviderState: extractMessagesProviderState,
      });
    },
  };

  const jsonSchema: ProviderJsonSchemaCapability = {
    async generate(request) {
      const model = await resolveModel(request.model.name);
      const headers = {
        ...options.headers,
        ...options.buildHeaders?.(request),
      };
      const providerOptions = resolveProviderOptions(jsonSchemaRequestAsTurnRequest(request));
      return generateAiSdkJsonSchema({
        ctx,
        request,
        model,
        ...(Object.keys(providerOptions).length > 0 ? { providerOptions } : {}),
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(options.nonRetryableCodes ? { nonRetryableCodes: options.nonRetryableCodes } : {}),
      });
    },
  };

  return { chat, jsonSchema };
}
