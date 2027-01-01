import { isToolPrefixFork } from "../contract.js";
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel, ToolSet } from "ai";

import type {
  ProviderChatCapability,
  ProviderInstanceContext,
  ProviderJsonSchemaCapability,
  ProviderJsonSchemaRequest,
  ProviderTurnRequest,
} from "../contract.js";
import type { JsonObject, ProviderMessage } from "../types.js";
import { isJsonObject } from "../types.js";
import { providerMessagesToAiSdkMessages } from "./shared/messages.js";
import { normalizePromptCacheKey } from "./shared/prompt-cache.js";
import {
  generateAiSdkJsonSchema,
  serializePresetHeadersKey,
  streamAiSdkTurn,
} from "./shared/stream-bridge.js";

/** Read-only prefix forks carry the agent tool prefix with selection disabled. */
export function includeResponsesToolDefinitions(purpose: ProviderTurnRequest["purpose"]): boolean {
  return purpose === "agent" || isToolPrefixFork(purpose);
}

export interface ResponsesPresetOptions {
  baseUrl?: string;
  apiKey?: string | (() => Promise<string | undefined>);
  headers?: Record<string, string>;
  fetch?: typeof globalThis.fetch;
  /** Optional per-request fetch wrapper shared across `chat.streamTurn` and `jsonSchema.generate`. */
  buildFetch?: (
    request: ProviderTurnRequest,
    baseFetch: typeof globalThis.fetch,
  ) => typeof globalThis.fetch;
  /** Enables incremental `previous_response_id` continuation strictly within the same instance and model. */
  storedState?: boolean;
  reasoningSummary?: "auto" | "concise" | "detailed";
  /**
   * Skips injecting default `openai.*` providerOptions (for non-OpenAI Responses adapters like
   * `@ai-sdk/gateway` or `@ai-sdk/xai` that supply their own providerOptions namespace).
   */
  skipDefaultOpenAiOptions?: boolean;
  /**
   * Explicitly overrides `openai.forceReasoning`. When omitted on non-bare-OpenAI model IDs,
   * `forceReasoning: true` is automatically applied whenever reasoning knobs/summary are active.
   */
  forceReasoning?: boolean;
  /** Optional custom AI SDK Responses model factory (e.g. `@ai-sdk/azure`, `@ai-sdk/xai`, `@ai-sdk/open-responses`). */
  createModel?: (input: {
    modelName: string;
    apiKey: string | undefined;
    fetch: typeof globalThis.fetch;
  }) => LanguageModel | Promise<LanguageModel>;
  buildHeaders?: (
    request: ProviderTurnRequest | ProviderJsonSchemaRequest,
  ) => Record<string, string> | undefined;
  /** Optional providerOptions builder shared across `chat.streamTurn` and `jsonSchema.generate`. */
  buildProviderOptions?: (
    request: ProviderTurnRequest,
  ) => Record<string, Record<string, unknown>> | undefined;
  buildExtraTools?: (request: ProviderTurnRequest) => ToolSet | undefined;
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

/** Matches bare OpenAI reasoning IDs recognized natively by `@ai-sdk/openai` (`o*`, `gpt-[5-9]*`). */
function isBareOpenAiReasoningModelId(modelName: string): boolean {
  if (/^o\d+(?:-|$)/.test(modelName)) {
    return true;
  }
  const gptMatch = /^gpt-(\d+)(?:\.\d+)?(?:-(.+))?$/.exec(modelName);
  if (!gptMatch) {
    return false;
  }
  const major = Number(gptMatch[1]);
  const suffix = gptMatch[2] ?? "";
  return major >= 5 && !suffix.includes("chat");
}

/** Scope continuation to the same instance and model to prevent cross-account state reuse. */
export function findScopedPreviousResponseAnchor(
  messages: readonly ProviderMessage[],
  instanceId: string,
  modelName: string,
): { responseId: string; anchorIndex: number } | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg || msg.role !== "assistant" || !msg.providerState) {
      continue;
    }
    const { producer, data } = msg.providerState;
    if (producer.instanceId !== instanceId || producer.model !== modelName) {
      continue;
    }
    const responseId = data.responseId;
    if (typeof responseId === "string" && responseId.trim().length > 0) {
      return { responseId: responseId.trim(), anchorIndex: i };
    }
  }
  return undefined;
}

function extractResponsesProviderState(input: {
  response: unknown;
  providerMetadata: unknown;
}): JsonObject | undefined {
  const data: JsonObject = {};

  if (typeof input.providerMetadata === "object" && input.providerMetadata !== null) {
    const meta = input.providerMetadata as Record<string, unknown>;
    const openaiMeta = isJsonObject(meta.openai) ? meta.openai : undefined;
    if (typeof openaiMeta?.responseId === "string" && openaiMeta.responseId.trim()) {
      data.responseId = openaiMeta.responseId.trim();
    }
  }

  if (
    data.responseId === undefined &&
    typeof input.response === "object" &&
    input.response !== null
  ) {
    const resp = input.response as Record<string, unknown>;
    if (typeof resp.id === "string" && resp.id.trim().startsWith("resp_")) {
      data.responseId = resp.id.trim();
    }
  }

  return Object.keys(data).length > 0 ? data : undefined;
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

export function createResponsesPreset(
  ctx: ProviderInstanceContext,
  options: ResponsesPresetOptions = {},
): {
  chat: ProviderChatCapability;
  jsonSchema: ProviderJsonSchemaCapability;
} {
  const effectiveFetch = options.fetch ?? ctx.fetch;
  let cachedClient:
    | {
        baseUrl: string | undefined;
        apiKey: string | undefined;
        fetch: typeof globalThis.fetch;
        headersKey: string;
        client: ReturnType<typeof createOpenAI>;
      }
    | undefined;

  const resolveModel = async (request: ProviderTurnRequest): Promise<LanguageModel> => {
    const apiKey = await resolveApiKey(options.apiKey);
    const requestFetch = options.buildFetch
      ? options.buildFetch(request, effectiveFetch)
      : effectiveFetch;
    if (options.createModel) {
      return options.createModel({
        modelName: request.model.name,
        apiKey,
        fetch: requestFetch,
      });
    }
    const headersKey = serializePresetHeadersKey(options.headers);
    if (
      !cachedClient ||
      cachedClient.baseUrl !== options.baseUrl ||
      cachedClient.apiKey !== apiKey ||
      cachedClient.fetch !== requestFetch ||
      cachedClient.headersKey !== headersKey
    ) {
      cachedClient = {
        baseUrl: options.baseUrl,
        apiKey,
        fetch: requestFetch,
        headersKey,
        client: createOpenAI({
          ...(options.baseUrl ? { baseURL: options.baseUrl } : {}),
          ...(apiKey !== undefined ? { apiKey } : {}),
          ...(options.headers ? { headers: { ...options.headers } } : {}),
          fetch: requestFetch,
        }),
      };
    }
    return cachedClient.client.responses(request.model.name);
  };

  const resolveProviderOptions = (
    request: ProviderTurnRequest,
    mode: { allowStoredState: boolean; previousResponseId?: string },
  ): Record<string, Record<string, unknown>> => {
    const base: Record<string, Record<string, unknown>> = {};

    if (!options.skipDefaultOpenAiOptions) {
      const openaiOpts: Record<string, unknown> = {
        store: mode.allowStoredState && options.storedState === true,
      };

      if (request.knobs.effort !== undefined) {
        openaiOpts.reasoningEffort = request.knobs.effort;
      }
      if (options.reasoningSummary !== undefined) {
        openaiOpts.reasoningSummary = options.reasoningSummary;
      }
      if (request.knobs.mode === "standard" || request.knobs.mode === "pro") {
        openaiOpts.reasoningMode = request.knobs.mode;
      }

      if (request.knobs.serviceTier !== undefined) {
        openaiOpts.serviceTier = request.knobs.serviceTier;
      }

      const cacheKey = normalizePromptCacheKey(request.promptCacheKey);
      if (cacheKey !== undefined) {
        openaiOpts.promptCacheKey = cacheKey;
      }

      if (mode.previousResponseId !== undefined) {
        openaiOpts.previousResponseId = mode.previousResponseId;
      }

      if (options.forceReasoning !== undefined) {
        openaiOpts.forceReasoning = options.forceReasoning;
      } else if (!isBareOpenAiReasoningModelId(request.model.name)) {
        const profileDeclaresReasoning =
          request.model.profile?.effort !== undefined ||
          request.model.profile?.thinking !== undefined ||
          request.model.profile?.modes !== undefined;
        if (
          openaiOpts.reasoningEffort !== undefined ||
          openaiOpts.reasoningMode !== undefined ||
          (openaiOpts.reasoningSummary !== undefined && profileDeclaresReasoning)
        ) {
          openaiOpts.forceReasoning = true;
        }
      }

      base.openai = openaiOpts;
    }

    return mergeProviderOptions(base, options.buildProviderOptions?.(request));
  };

  const chat: ProviderChatCapability = {
    async *streamTurn(request) {
      const model = await resolveModel(request);
      const headers = {
        ...options.headers,
        ...options.buildHeaders?.(request),
      };

      let messagesSlice = request.messages;
      let previousResponseId: string | undefined;
      if (!options.skipDefaultOpenAiOptions && options.storedState === true) {
        const anchor = findScopedPreviousResponseAnchor(
          request.messages,
          ctx.instanceId,
          request.model.name,
        );
        if (anchor && anchor.anchorIndex < request.messages.length - 1) {
          previousResponseId = anchor.responseId;
          messagesSlice = request.messages.slice(anchor.anchorIndex + 1);
        }
      }

      const aiMessages = await providerMessagesToAiSdkMessages({
        system: request.system,
        messages: messagesSlice,
        assets: ctx.assets,
      });

      const providerOptions = resolveProviderOptions(request, {
        allowStoredState: true,
        ...(previousResponseId !== undefined ? { previousResponseId } : {}),
      });
      const extraTools = options.buildExtraTools?.(request);

      yield* streamAiSdkTurn({
        ...(isToolPrefixFork(request.purpose) ? { toolChoice: "none" } : {}),
        ctx,
        request,
        model,
        messages: aiMessages,
        ...(extraTools ? { extraTools } : {}),
        ...(Object.keys(providerOptions).length > 0 ? { providerOptions } : {}),
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(options.nonRetryableCodes ? { nonRetryableCodes: options.nonRetryableCodes } : {}),
        extractProviderState: extractResponsesProviderState,
      });
    },
  };

  const jsonSchema: ProviderJsonSchemaCapability = {
    async generate(request) {
      const turnRequest = jsonSchemaRequestAsTurnRequest(request);
      const model = await resolveModel(turnRequest);
      const headers = {
        ...options.headers,
        ...options.buildHeaders?.(request),
      };
      const providerOptions = resolveProviderOptions(turnRequest, {
        allowStoredState: false,
      });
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
