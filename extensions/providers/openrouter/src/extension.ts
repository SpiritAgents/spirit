import {
  classifyHttpStatus,
  isJsonObject,
  normalizeEffortToken,
  ProviderContractError,
  type EffortToken,
  type JsonObject,
  type JsonValue,
  type ModelCapability,
  type ModelPricingProfile,
  type ModelProfile,
  type ModelServiceTierProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createMessagesPreset } from "@spiritagent/provider/presets/messages";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import {
  buildOpenRouterAnthropicReasoningBody,
  createOpenRouterAnthropicReasoningFetch,
} from "./reasoning.js";
import { createOpenRouterVideoCapability, type VideoPollTiming } from "./video.js";

export const DEFAULT_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export type OpenRouterProtocol = "chat-completions" | "responses" | "messages";

export function normalizeOpenRouterProtocol(protocol: string | undefined): OpenRouterProtocol {
  switch (protocol) {
    case "responses":
      return "responses";
    case "messages":
      return "messages";
    default:
      return "chat-completions";
  }
}

export const OPENROUTER_PROVIDER_ID = "openrouter";

export interface OpenRouterProviderConfig {
  protocol: OpenRouterProtocol;
  baseUrl: string;
}

export function readOpenRouterProviderConfig(config: JsonObject): OpenRouterProviderConfig {
  const protocol = normalizeOpenRouterProtocol(
    typeof config.protocol === "string" ? config.protocol : undefined,
  );
  const rawBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  const baseUrl = (rawBaseUrl || DEFAULT_OPENROUTER_BASE_URL).replace(/\/+$/u, "");
  return { protocol, baseUrl };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readOptionalTrimmedString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function readPositiveInteger(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.floor(value);
}

function readStringModalities(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim().toLowerCase());
}

function readOpenRouterOutputModalities(record: Record<string, unknown>): string[] {
  const arch = asRecord(record.architecture);
  const fromArch = readStringModalities(arch?.output_modalities);
  return fromArch.length > 0 ? fromArch : readStringModalities(record.output_modalities);
}

function readOpenRouterInputModalities(record: Record<string, unknown>): string[] {
  const arch = asRecord(record.architecture);
  const fromArch = readStringModalities(arch?.input_modalities);
  return fromArch.length > 0 ? fromArch : readStringModalities(record.input_modalities);
}

function readOpenRouterSupportedEfforts(
  record: Record<string, unknown>,
): EffortToken[] | undefined {
  const reasoning = asRecord(record.reasoning);
  if (!reasoning || !Array.isArray(reasoning.supported_efforts)) {
    return undefined;
  }
  const efforts: EffortToken[] = [];
  for (const item of reasoning.supported_efforts) {
    const token = normalizeEffortToken(item);
    if (token && !efforts.includes(token)) {
      efforts.push(token);
    }
  }
  return efforts;
}

function readCanonicalSlugAuthor(value: unknown): string | undefined {
  const slug = readOptionalTrimmedString(value);
  if (!slug) return undefined;
  const slashIndex = slug.indexOf("/");
  return slashIndex > 0 ? slug.slice(0, slashIndex).toLowerCase() : undefined;
}

function openRouterServiceTiersForModel(
  canonicalAuthor: string | undefined,
  modelId: string,
  knownTiers: readonly ModelServiceTierProfile[] | undefined,
): ModelServiceTierProfile[] | undefined {
  const prefix = modelId.includes("/") ? modelId.slice(0, modelId.indexOf("/")).toLowerCase() : "";
  const upstream = canonicalAuthor ?? prefix;
  switch (upstream) {
    case "openai":
      return knownTiers && knownTiers.length > 0
        ? [...knownTiers]
        : [{ id: "default" }, { id: "flex" }, { id: "fast" }];
    case "google":
      return [{ id: "default" }, { id: "flex" }, { id: "priority" }];
    case "anthropic":
    case "x-ai":
    case "xai":
      return [{ id: "default" }, { id: "priority" }];
    default:
      return undefined;
  }
}

function readOpenRouterPricing(record: Record<string, unknown>): ModelPricingProfile | undefined {
  const pricing = asRecord(record.pricing);
  if (!pricing) {
    return undefined;
  }
  const inputPerTokenUsd = readOptionalTrimmedString(pricing.prompt);
  const outputPerTokenUsd = readOptionalTrimmedString(pricing.completion);
  const cachedInputPerTokenUsd = readOptionalTrimmedString(pricing.input_cache_read);
  const imagePerUnitUsd = readOptionalTrimmedString(pricing.image);
  const requestPerCallUsd = readOptionalTrimmedString(pricing.request);
  if (
    !inputPerTokenUsd &&
    !outputPerTokenUsd &&
    !cachedInputPerTokenUsd &&
    !imagePerUnitUsd &&
    !requestPerCallUsd
  ) {
    return undefined;
  }
  return {
    ...(inputPerTokenUsd ? { inputPerTokenUsd } : {}),
    ...(outputPerTokenUsd ? { outputPerTokenUsd } : {}),
    ...(cachedInputPerTokenUsd ? { cachedInputPerTokenUsd } : {}),
    ...(imagePerUnitUsd ? { imagePerUnitUsd } : {}),
    ...(requestPerCallUsd ? { requestPerCallUsd } : {}),
  };
}

export function parseOpenRouterCatalogPayload(payload: unknown): ModelProfile[] {
  if (typeof payload !== "object" || payload === null) {
    return [];
  }
  const raw = (payload as { data?: unknown }).data;
  if (!Array.isArray(raw)) {
    return [];
  }

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    const id = readOptionalTrimmedString(record?.id);
    if (!id || seen.has(id) || !record) {
      continue;
    }

    const outputModalities = readOpenRouterOutputModalities(record);
    let isImageOnly = false;
    if (outputModalities.length > 0) {
      const hasText = outputModalities.includes("text");
      const hasImage = outputModalities.includes("image");
      if (!hasText && !hasImage) {
        continue;
      }
      if (hasImage && !hasText) {
        isImageOnly = true;
      }
    }
    seen.add(id);

    const capabilities: ModelCapability[] = isImageOnly ? ["imageGeneration"] : ["languageModel"];
    if (!isImageOnly) {
      const inputModalities = readOpenRouterInputModalities(record);
      if (inputModalities.includes("image")) capabilities.push("image");
      if (inputModalities.includes("audio")) capabilities.push("audio");
      if (inputModalities.includes("video")) capabilities.push("video");
    }

    const displayName = readOptionalTrimmedString(record.name);
    const description = readOptionalTrimmedString(record.description);
    const contextLength = readPositiveInteger(record, "context_length");
    const pricing = readOpenRouterPricing(record);
    const known = describeModelFromKnowledge(id, capabilities);
    const mergedCapabilities =
      isImageOnly || !known
        ? capabilities
        : [...new Set<ModelCapability>([...known.capabilities, ...capabilities])];

    const apiEfforts = readOpenRouterSupportedEfforts(record);
    const effort = known?.effort
      ? known.effort
      : apiEfforts && apiEfforts.length > 0
        ? { values: apiEfforts }
        : undefined;

    const canonicalAuthor = readCanonicalSlugAuthor(record.canonical_slug);
    const serviceTiers = isImageOnly
      ? undefined
      : openRouterServiceTiersForModel(canonicalAuthor, id, known?.serviceTiers);

    const profile: ModelProfile = {
      ...(known && !isImageOnly ? known : { name: id, capabilities: mergedCapabilities }),
      name: id,
      capabilities: mergedCapabilities,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(effort !== undefined ? { effort } : {}),
      ...(pricing !== undefined ? { pricing } : {}),
      ...(serviceTiers !== undefined ? { serviceTiers } : {}),
    };
    if (!isImageOnly && serviceTiers === undefined) {
      delete profile.serviceTiers;
    }
    profiles.push(profile);
  }
  return profiles;
}

function createOpenRouterServiceTierFetch(
  serviceTier: string,
  baseFetch: typeof globalThis.fetch,
): typeof globalThis.fetch {
  return async (input, init) => {
    if (typeof init?.body !== "string") {
      return baseFetch(input, init);
    }
    let parsed: JsonValue;
    try {
      parsed = JSON.parse(init.body) as JsonValue;
    } catch {
      return baseFetch(input, init);
    }
    if (!isJsonObject(parsed)) {
      return baseFetch(input, init);
    }
    return baseFetch(input, {
      ...init,
      body: JSON.stringify({ ...parsed, service_tier: serviceTier }),
    });
  };
}

export function createOpenRouterInstance(
  ctx: ProviderInstanceContext,
  internalOptions?: { videoPollTiming?: VideoPollTiming },
): ProviderInstance {
  const parsed = readOpenRouterProviderConfig(ctx.config);

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "OpenRouter API key is not configured.",
      });
    }
    return key;
  };

  const makeFacets = (customFetch?: typeof globalThis.fetch) => {
    const fetchFn = customFetch ?? ctx.fetch;
    if (parsed.protocol === "messages") {
      return createMessagesPreset(ctx, {
        baseUrl: parsed.baseUrl,
        apiKey: requireApiKey,
        fetch: fetchFn,
        buildProviderOptions: () => ({
          anthropic: {
            serviceTier: undefined,
            speed: undefined,
          },
        }),
      });
    }
    if (parsed.protocol === "responses") {
      return createResponsesPreset(ctx, {
        baseUrl: parsed.baseUrl,
        apiKey: requireApiKey,
        storedState: false,
        reasoningSummary: "auto",
        fetch: fetchFn,
        buildProviderOptions: (request) => {
          if (request.purpose === "code-completion" || request.model.profile !== undefined) {
            return undefined;
          }
          const known = describeModelFromKnowledge(request.model.name);
          if (
            known?.effort !== undefined ||
            known?.thinking !== undefined ||
            known?.modes !== undefined
          ) {
            return { openai: { forceReasoning: true } };
          }
          return undefined;
        },
      });
    }
    return createChatCompletionsPreset(ctx, {
      name: "openrouter",
      baseUrl: parsed.baseUrl,
      apiKey: requireApiKey,
      includeServiceTier: true,
      includePromptCacheKey: true,
      fetch: fetchFn,
    });
  };

  const defaultFacets = makeFacets();
  const videoGeneration = createOpenRouterVideoCapability(ctx, {
    baseUrl: parsed.baseUrl,
    requireApiKey,
    ...(internalOptions?.videoPollTiming ? { pollTiming: internalOptions.videoPollTiming } : {}),
  });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    let response: Response;
    try {
      response = await ctx.fetch(`${parsed.baseUrl}/models`, {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        signal,
      });
    } catch (error) {
      throw new ProviderContractError(
        {
          kind: signal.aborted ? "aborted" : "network",
          retryable: !signal.aborted,
          message: `Failed to reach OpenRouter models endpoint: ${error instanceof Error ? error.message : String(error)}`,
        },
        { cause: error },
      );
    }

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      const { kind, retryable } = classifyHttpStatus(response.status);
      throw new ProviderContractError({
        kind,
        retryable,
        message: body.trim() || `OpenRouter models request failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    }
    return response.json();
  }

  return {
    chat: {
      async *streamTurn(request) {
        if (parsed.protocol === "messages") {
          const serviceTier = request.knobs.serviceTier;
          if (serviceTier !== undefined) {
            const turnFacets = makeFacets(createOpenRouterServiceTierFetch(serviceTier, ctx.fetch));
            yield* turnFacets.chat.streamTurn(request);
            return;
          }
        } else {
          const reasoning = buildOpenRouterAnthropicReasoningBody(request);
          if (reasoning !== undefined) {
            const turnFacets = makeFacets(
              createOpenRouterAnthropicReasoningFetch(reasoning, ctx.fetch),
            );
            yield* turnFacets.chat.streamTurn(request);
            return;
          }
        }
        yield* defaultFacets.chat.streamTurn(request);
      },
    },
    jsonSchema: {
      async generate(request) {
        if (parsed.protocol === "messages" && request.knobs?.serviceTier !== undefined) {
          const turnFacets = makeFacets(
            createOpenRouterServiceTierFetch(request.knobs.serviceTier, ctx.fetch),
          );
          return turnFacets.jsonSchema.generate(request);
        }
        return defaultFacets.jsonSchema.generate(request);
      },
    },
    videoGeneration,
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseOpenRouterCatalogPayload(payload);
      },
    },
    describeModel(name: string) {
      return describeModelFromKnowledge(name);
    },
    async testConnection(signal: AbortSignal): Promise<void> {
      await fetchModelsPayload(signal);
    },
  };
}

export const openrouterProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createOpenRouterInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [OPENROUTER_PROVIDER_ID]: openrouterProvider,
    },
  };
}
