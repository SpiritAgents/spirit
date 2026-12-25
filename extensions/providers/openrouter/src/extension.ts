import { bindImageGeneration } from "@spiritagent/image-generate/provider";
import { bindVideoGeneration } from "@spiritagent/video-generate/provider";
import {
  isJsonObject,
  normalizeEffortToken,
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
import {
  asRecord,
  fetchProviderJson,
  readBaseUrl,
  readCatalogArrayField,
  readNonEmptyString,
  readPositiveInteger,
  readStringArray,
  requireCredential,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createMessagesPreset } from "@spiritagent/provider/presets/messages";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import { createOpenRouterImageCapability } from "./image.js";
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
  const baseUrl = readBaseUrl(config, DEFAULT_OPENROUTER_BASE_URL);
  return { protocol, baseUrl };
}

function readOpenRouterOutputModalities(record: Record<string, unknown>): string[] {
  const arch = asRecord(record.architecture);
  const fromArch = readStringArray(arch?.output_modalities, { lowercase: true });
  return fromArch ?? readStringArray(record.output_modalities, { lowercase: true }) ?? [];
}

function readOpenRouterInputModalities(record: Record<string, unknown>): string[] {
  const arch = asRecord(record.architecture);
  const fromArch = readStringArray(arch?.input_modalities, { lowercase: true });
  return fromArch ?? readStringArray(record.input_modalities, { lowercase: true }) ?? [];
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
  const slug = readNonEmptyString(value);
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
  const inputPerTokenUsd = readNonEmptyString(pricing.prompt);
  const outputPerTokenUsd = readNonEmptyString(pricing.completion);
  const cachedInputPerTokenUsd = readNonEmptyString(pricing.input_cache_read);
  const imagePerUnitUsd = readNonEmptyString(pricing.image);
  const requestPerCallUsd = readNonEmptyString(pricing.request);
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
  const raw = readCatalogArrayField(payload, "data", "OpenRouter catalog response");

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    const id = readNonEmptyString(record?.id);
    if (!id || seen.has(id) || !record) {
      continue;
    }

    const outputModalities = readOpenRouterOutputModalities(record);
    const inputModalities = readOpenRouterInputModalities(record);
    const known = describeModelFromKnowledge(id);
    const capabilities: ModelCapability[] = [];
    // An explicit catalog declaration takes precedence over upstream knowledge.
    // An input modality alone never implies the corresponding output capability.
    const hasText =
      outputModalities.length > 0
        ? outputModalities.includes("text")
        : (known?.capabilities.includes("languageModel") ?? true);
    if (hasText && (!inputModalities.length || inputModalities.includes("text")))
      capabilities.push("languageModel");
    for (const [modality, capability] of [
      ["image", "imageGeneration"],
      ["video", "videoGeneration"],
    ] as const) {
      if (
        outputModalities.length
          ? outputModalities.includes(modality)
          : known?.capabilities.includes(capability)
      ) {
        capabilities.push(capability);
      }
    }
    if (!capabilities.length) continue;
    seen.add(id);
    for (const input of ["image", "audio", "video"] as const) {
      if (
        inputModalities.length
          ? inputModalities.includes(input)
          : known?.capabilities.includes(input)
      ) {
        capabilities.push(input);
      }
    }
    const chat = capabilities.includes("languageModel");

    const displayName = readNonEmptyString(record.name);
    const description = readNonEmptyString(record.description);
    const contextLength = readPositiveInteger(record.context_length);
    const outputLimit = readPositiveInteger(asRecord(record.top_provider)?.max_completion_tokens);
    const pricing = readOpenRouterPricing(record);

    const apiEfforts = readOpenRouterSupportedEfforts(record);
    const effort = known?.effort
      ? known.effort
      : apiEfforts && apiEfforts.length > 0
        ? { values: apiEfforts }
        : undefined;

    const canonicalAuthor = readCanonicalSlugAuthor(record.canonical_slug);
    const serviceTiers = chat
      ? openRouterServiceTiersForModel(canonicalAuthor, id, known?.serviceTiers)
      : undefined;

    const profile: ModelProfile = {
      ...(chat ? known : undefined),
      name: id,
      capabilities,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(outputLimit !== undefined ? { outputLimit } : {}),
      ...(chat && effort !== undefined ? { effort } : {}),
      ...(pricing !== undefined ? { pricing } : {}),
      ...(serviceTiers !== undefined ? { serviceTiers } : {}),
    };
    if (serviceTiers === undefined) {
      delete profile.serviceTiers;
    }
    profiles.push(profile);
  }
  return profiles;
}

const MAX_CACHED_OPENROUTER_FACETS = 16;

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
    parsed.service_tier = serviceTier;
    return baseFetch(input, {
      ...init,
      body: JSON.stringify(parsed),
    });
  };
}

export function createOpenRouterInstance(
  ctx: ProviderInstanceContext,
  internalOptions?: { videoPollTiming?: VideoPollTiming },
): ProviderInstance {
  const parsed = readOpenRouterProviderConfig(ctx.config);

  const requireApiKey = (): Promise<string> =>
    requireCredential(ctx, "apiKey", "OpenRouter API key is not configured.");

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
          if (request.model.profile !== undefined) {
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
  const cachedTurnFacets = new Map<string, ReturnType<typeof makeFacets>>();
  const getOrCreateTurnFacets = (
    cacheKey: string,
    buildCustomFetch: () => typeof globalThis.fetch,
  ): ReturnType<typeof makeFacets> => {
    const existing = cachedTurnFacets.get(cacheKey);
    if (existing) {
      cachedTurnFacets.delete(cacheKey);
      cachedTurnFacets.set(cacheKey, existing);
      return existing;
    }
    const created = makeFacets(buildCustomFetch());
    cachedTurnFacets.set(cacheKey, created);
    while (cachedTurnFacets.size > MAX_CACHED_OPENROUTER_FACETS) {
      const oldest = cachedTurnFacets.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      cachedTurnFacets.delete(oldest);
    }
    return created;
  };
  const imageGeneration = createOpenRouterImageCapability(ctx, {
    baseUrl: parsed.baseUrl,
    requireApiKey,
  });
  const videoGeneration = createOpenRouterVideoCapability(ctx, {
    baseUrl: parsed.baseUrl,
    requireApiKey,
    ...(internalOptions?.videoPollTiming ? { pollTiming: internalOptions.videoPollTiming } : {}),
  });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: `${parsed.baseUrl}/models`,
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal,
      label: "OpenRouter models request",
    });
  }

  return {
    chat: {
      async *streamTurn(request) {
        if (parsed.protocol === "messages") {
          const serviceTier = request.knobs.serviceTier;
          if (serviceTier !== undefined) {
            const turnFacets = getOrCreateTurnFacets(`tier\0${serviceTier}`, () =>
              createOpenRouterServiceTierFetch(serviceTier, ctx.fetch),
            );
            yield* turnFacets.chat.streamTurn(request);
            return;
          }
        } else {
          const reasoning = buildOpenRouterAnthropicReasoningBody(request);
          if (reasoning !== undefined) {
            const reasoningKey = `reasoning\0${reasoning === "omit" ? "omit" : JSON.stringify(reasoning)}`;
            const turnFacets = getOrCreateTurnFacets(reasoningKey, () =>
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
          const serviceTier = request.knobs.serviceTier;
          const turnFacets = getOrCreateTurnFacets(`tier\0${serviceTier}`, () =>
            createOpenRouterServiceTierFetch(serviceTier, ctx.fetch),
          );
          return turnFacets.jsonSchema.generate(request);
        }
        return defaultFacets.jsonSchema.generate(request);
      },
    },
    modelCapabilities: {
      imageGeneration: bindImageGeneration(imageGeneration),
      videoGeneration: bindVideoGeneration(videoGeneration),
    },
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
