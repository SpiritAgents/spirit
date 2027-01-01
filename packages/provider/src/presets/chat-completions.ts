import { isToolPrefixFork } from "../contract.js";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel, ToolSet } from "ai";

import type {
  ProviderChatCapability,
  ProviderInstanceContext,
  ProviderJsonSchemaCapability,
  ProviderJsonSchemaRequest,
  ProviderTurnRequest,
} from "../contract.js";
import type { JsonObject } from "../types.js";
import { normalizePromptCacheKey } from "./shared/prompt-cache.js";
import {
  generateAiSdkJsonSchema,
  serializePresetHeadersKey,
  streamAiSdkTurn,
} from "./shared/stream-bridge.js";

export interface ChatCompletionsPresetOptions {
  baseUrl: string;
  name?: string;
  apiKey?: string | (() => Promise<string | undefined>);
  headers?: Record<string, string>;
  fetch?: typeof globalThis.fetch;
  /** Enables JSON Schema `response_format` in `@ai-sdk/openai-compatible` (default: true). */
  supportsStructuredOutputs?: boolean;
  /** Opts into forwarding snake_case `prompt_cache_key` in top-level Chat Completions JSON bodies (default: false). */
  includePromptCacheKey?: boolean;
  /** Opts into forwarding snake_case `service_tier` in top-level Chat Completions JSON bodies (default: false). */
  includeServiceTier?: boolean;
  /** Optional custom AI SDK model factory for extensions using a dedicated `@ai-sdk/*` package. */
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
  /** Optional extra tools (e.g. in-band tools) merged alongside host tools. */
  buildExtraTools?: (request: ProviderTurnRequest) => ToolSet | undefined;
  extractProviderState?: (input: {
    response: unknown;
    providerMetadata: unknown;
    reasoning?: unknown;
  }) => JsonObject | undefined;
  nonRetryableCodes?: ReadonlySet<string>;
  includeUsage?: boolean;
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

function defaultChatProviderOptions(
  providerName: string,
  request: ProviderTurnRequest,
  options: Pick<ChatCompletionsPresetOptions, "includePromptCacheKey" | "includeServiceTier">,
): Record<string, Record<string, unknown>> | undefined {
  const opts: Record<string, unknown> = {};

  if (request.knobs.effort !== undefined) {
    opts.reasoningEffort = request.knobs.effort;
  }

  if (options.includeServiceTier === true && request.knobs.serviceTier !== undefined) {
    opts.service_tier = request.knobs.serviceTier;
  }

  if (options.includePromptCacheKey === true) {
    const cacheKey = normalizePromptCacheKey(request.promptCacheKey);
    if (cacheKey !== undefined) {
      opts.prompt_cache_key = cacheKey;
    }
  }

  return Object.keys(opts).length > 0 ? { [providerName]: opts } : undefined;
}

function mergeProviderOptions(
  base: Record<string, Record<string, unknown>> | undefined,
  extra: Record<string, Record<string, unknown>> | undefined,
): Record<string, Record<string, unknown>> | undefined {
  if (!base && !extra) return undefined;
  const merged: Record<string, Record<string, unknown>> = {};
  for (const [ns, value] of Object.entries(base ?? {})) {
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
  return Object.keys(merged).length > 0 ? merged : undefined;
}

export function createChatCompletionsPreset(
  ctx: ProviderInstanceContext,
  options: ChatCompletionsPresetOptions,
): {
  chat: ProviderChatCapability;
  jsonSchema: ProviderJsonSchemaCapability;
} {
  const providerName = options.name ?? "openai-compatible";
  const effectiveFetch = options.fetch ?? ctx.fetch;
  let cachedClient:
    | {
        baseUrl: string;
        apiKey: string | undefined;
        fetch: typeof globalThis.fetch;
        headersKey: string;
        includeUsage: boolean;
        supportsStructuredOutputs: boolean;
        client: ReturnType<typeof createOpenAICompatible>;
      }
    | undefined;

  const resolveModel = async (modelName: string): Promise<LanguageModel> => {
    const apiKey = await resolveApiKey(options.apiKey);
    if (options.createModel) {
      return options.createModel({ modelName, apiKey, fetch: effectiveFetch });
    }
    const headersKey = serializePresetHeadersKey(options.headers);
    const includeUsage = options.includeUsage ?? true;
    const supportsStructuredOutputs = options.supportsStructuredOutputs ?? true;
    if (
      !cachedClient ||
      cachedClient.baseUrl !== options.baseUrl ||
      cachedClient.apiKey !== apiKey ||
      cachedClient.fetch !== effectiveFetch ||
      cachedClient.headersKey !== headersKey ||
      cachedClient.includeUsage !== includeUsage ||
      cachedClient.supportsStructuredOutputs !== supportsStructuredOutputs
    ) {
      cachedClient = {
        baseUrl: options.baseUrl,
        apiKey,
        fetch: effectiveFetch,
        headersKey,
        includeUsage,
        supportsStructuredOutputs,
        client: createOpenAICompatible({
          name: providerName,
          baseURL: options.baseUrl,
          ...(apiKey !== undefined ? { apiKey } : {}),
          ...(options.headers ? { headers: { ...options.headers } } : {}),
          includeUsage,
          supportsStructuredOutputs,
          fetch: effectiveFetch,
        }),
      };
    }
    return cachedClient.client.chatModel(modelName);
  };

  const resolveProviderOptions = (
    request: ProviderTurnRequest,
  ): Record<string, Record<string, unknown>> | undefined =>
    mergeProviderOptions(
      defaultChatProviderOptions(providerName, request, options),
      options.buildProviderOptions?.(request),
    );

  const chat: ProviderChatCapability = {
    async *streamTurn(request) {
      const model = await resolveModel(request.model.name);
      const headers = {
        ...options.headers,
        ...options.buildHeaders?.(request),
      };
      const providerOptions = resolveProviderOptions(request);
      const extraTools = options.buildExtraTools?.(request);

      yield* streamAiSdkTurn({
        ...(isToolPrefixFork(request.purpose) ? { toolChoice: "none" } : {}),
        ctx,
        request,
        model,
        ...(extraTools ? { extraTools } : {}),
        ...(providerOptions ? { providerOptions } : {}),
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(options.nonRetryableCodes ? { nonRetryableCodes: options.nonRetryableCodes } : {}),
        ...(options.extractProviderState
          ? { extractProviderState: options.extractProviderState }
          : {}),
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
        ...(providerOptions ? { providerOptions } : {}),
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(options.nonRetryableCodes ? { nonRetryableCodes: options.nonRetryableCodes } : {}),
      });
    },
  };

  return { chat, jsonSchema };
}
