import { bindImageGeneration } from "@spiritagent/image-generate/provider";
import { bindVideoGeneration } from "@spiritagent/video-generate/provider";
import { createDeepInfra } from "@ai-sdk/deepinfra";

import {
  type JsonObject,
  type ModelCapability,
  type ModelProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readBaseUrl,
  readCatalogArrayOrField,
  readFiniteNumber,
  readNonEmptyString,
  readPositiveInteger,
  readStringArray,
  requireCredential,
  stripTrailingSlashes,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";
import { createOpenAiImagesPreset } from "@spiritagent/provider-openai/images";

import { createDeepInfraVideoCapability, type VideoPollTiming } from "./video.js";

export const DEEPINFRA_PROVIDER_ID = "deepinfra";
export const DEFAULT_DEEPINFRA_BASE_URL = "https://api.deepinfra.com/v1/openai";
export const DEEPINFRA_MODELS_LIST_URL = "https://api.deepinfra.com/models/list";

const DEEPINFRA_CHAT_TYPE = "text-generation";
const DEEPINFRA_IMAGE_TYPES = new Set(["text-to-image"]);
const DEEPINFRA_VIDEO_TYPES = new Set(["text-to-video", "world-model"]);

export interface DeepInfraProviderConfig {
  baseUrl: string;
}

export function readDeepInfraProviderConfig(config: JsonObject): DeepInfraProviderConfig {
  return { baseUrl: readBaseUrl(config, DEFAULT_DEEPINFRA_BASE_URL) };
}

/**
 * `@ai-sdk/deepinfra` expects the root without the trailing `/openai` suffix (the SDK language
 * model appends `/openai/...` itself).
 */
export function normalizeDeepInfraSdkBaseUrl(baseUrl: string): string {
  const trimmed = stripTrailingSlashes(baseUrl.trim());
  return trimmed.endsWith("/openai") ? trimmed.slice(0, -"/openai".length) : trimmed;
}

/** DeepInfra's catalog lives at `/models/list` off the site root rather than `/v1/openai`. */
export function deepInfraModelsListUrl(baseUrl: string): string {
  try {
    return new URL("/models/list", baseUrl).toString();
  } catch {
    return DEEPINFRA_MODELS_LIST_URL;
  }
}

function readPositiveNumber(value: unknown): number | undefined {
  const num = readFiniteNumber(value);
  return num !== undefined && num > 0 ? num : undefined;
}

function formatUsdAmount(value: number): string {
  return value.toFixed(12).replace(/\.?0+$/u, "");
}

function readCentsAsUsd(value: unknown): string | undefined {
  const cents = readPositiveNumber(value);
  return cents !== undefined ? formatUsdAmount(cents / 100) : undefined;
}

function readDeepInfraPricing(
  record: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const pricing = asRecord(record.pricing);
  if (!pricing) return undefined;

  const type = readNonEmptyString(pricing.type)?.toLowerCase();
  if (type === "tokens") {
    const inputPerTokenUsd = readCentsAsUsd(pricing.cents_per_input_token);
    const outputPerTokenUsd = readCentsAsUsd(pricing.cents_per_output_token);
    const inputCents = readPositiveNumber(pricing.cents_per_input_token);
    const cachedRate = readPositiveNumber(pricing.rate_per_input_token_cached);
    const cachedInputPerTokenUsd =
      inputCents !== undefined && cachedRate !== undefined
        ? formatUsdAmount((inputCents * cachedRate) / 100)
        : undefined;
    const out: Record<string, unknown> = {
      ...(inputPerTokenUsd ? { inputPerTokenUsd } : {}),
      ...(outputPerTokenUsd ? { outputPerTokenUsd } : {}),
      ...(cachedInputPerTokenUsd ? { cachedInputPerTokenUsd } : {}),
    };
    return Object.keys(out).length > 0 ? out : undefined;
  }

  if (type === "image_units") {
    const imagePerUnitUsd = readCentsAsUsd(pricing.cents_per_image_unit);
    return imagePerUnitUsd ? { imagePerUnitUsd } : undefined;
  }

  if (type === "output_length") {
    const costPerSecondUsd = readCentsAsUsd(pricing.cents_per_output_sec);
    return costPerSecondUsd
      ? { videoDurationPricing: [{ resolution: "default", costPerSecondUsd }] }
      : undefined;
  }

  return undefined;
}

export function parseDeepInfraCatalogPayload(payload: unknown): ModelProfile[] {
  const raw = readCatalogArrayOrField(payload, "data", "DeepInfra catalog response");

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    if (!record || record.deprecated) continue;

    const id = readNonEmptyString(record.model_name);
    if (!id || seen.has(id)) continue;

    const type = readNonEmptyString(record.type)?.toLowerCase();
    const isChat = type === DEEPINFRA_CHAT_TYPE;
    const isImage = type !== undefined && DEEPINFRA_IMAGE_TYPES.has(type);
    const isVideo = type !== undefined && DEEPINFRA_VIDEO_TYPES.has(type);
    if (!isChat && !isImage && !isVideo) continue;
    seen.add(id);

    const capabilities: ModelCapability[] = [];
    if (isChat) {
      capabilities.push("languageModel");
      const tags = new Set(readStringArray(record.tags, { lowercase: true }) ?? []);
      if (tags.has("multimodal")) capabilities.push("image");
      if (tags.has("input-video")) capabilities.push("video");
    }
    if (isImage) capabilities.push("imageGeneration");
    if (isVideo) capabilities.push("videoGeneration");

    const description = readNonEmptyString(record.description);
    const contextLength = readPositiveInteger(record.max_tokens);
    const pricing = readDeepInfraPricing(record);

    const known = isChat ? describeModelFromKnowledge(id, capabilities) : undefined;
    const mergedCapabilities = known
      ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
      : capabilities;

    profiles.push({
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      capabilities: mergedCapabilities,
      ...(description !== undefined ? { description } : {}),
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(pricing !== undefined ? { pricing } : {}),
    });
  }
  return profiles.sort((a, b) => a.name.localeCompare(b.name));
}

export function createDeepInfraInstance(
  ctx: ProviderInstanceContext,
  internalOptions?: { videoPollTiming?: VideoPollTiming },
): ProviderInstance {
  const parsed = readDeepInfraProviderConfig(ctx.config);
  const sdkBaseUrl = normalizeDeepInfraSdkBaseUrl(parsed.baseUrl);
  const catalogUrl = deepInfraModelsListUrl(parsed.baseUrl);

  const requireApiKey = () =>
    requireCredential(ctx, "apiKey", "DeepInfra API key is not configured.");

  const preset = createChatCompletionsPreset(ctx, {
    name: "deepinfra",
    baseUrl: parsed.baseUrl,
    apiKey: requireApiKey,
    createModel: ({ modelName, apiKey, fetch }) => {
      const client = createDeepInfra({
        baseURL: sdkBaseUrl,
        ...(apiKey !== undefined ? { apiKey } : {}),
        fetch,
      });
      return client(modelName);
    },
  });

  const imageGeneration = createOpenAiImagesPreset(ctx, {
    baseUrl: parsed.baseUrl,
    apiKey: requireApiKey,
  });

  const videoGeneration = createDeepInfraVideoCapability(ctx, {
    baseUrl: parsed.baseUrl,
    requireApiKey,
    ...(internalOptions?.videoPollTiming ? { pollTiming: internalOptions.videoPollTiming } : {}),
  });

  async function fetchCatalogPayload(signal: AbortSignal): Promise<unknown> {
    const optionalKey = readNonEmptyString(await ctx.credentials.get("apiKey"));
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: catalogUrl,
      ...(optionalKey ? { headers: { Authorization: `Bearer ${optionalKey}` } } : {}),
      signal,
      label: "DeepInfra models request",
    });
  }

  return {
    chat: preset.chat,
    jsonSchema: preset.jsonSchema,
    modelCapabilities: {
      imageGeneration: bindImageGeneration(imageGeneration),
      videoGeneration: bindVideoGeneration(videoGeneration),
    },
    catalog: {
      async list(signal) {
        const payload = await fetchCatalogPayload(signal);
        return parseDeepInfraCatalogPayload(payload);
      },
    },
    describeModel(name: string) {
      return describeModelFromKnowledge(name);
    },
    async testConnection(signal: AbortSignal): Promise<void> {
      await requireApiKey();
      await fetchCatalogPayload(signal);
    },
  };
}

export const deepinfraProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createDeepInfraInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [DEEPINFRA_PROVIDER_ID]: deepinfraProvider,
    },
  };
}
