import { bindImageGeneration } from "@spiritagent/image-generate/provider";
import { bindVideoGeneration } from "@spiritagent/video-generate/provider";
import { createTogetherAI } from "@ai-sdk/togetherai";

import type {
  JsonObject,
  ModelCapability,
  ModelProfile,
  ProviderImplementation,
  ProviderInstance,
  ProviderInstanceContext,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readBaseUrl,
  readCatalogArrayOrField,
  readNonEmptyString,
  readPositiveInteger,
  requireCredential,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

import {
  createTogetherImageCapability,
  createTogetherVideoCapability,
  type VideoPollTiming,
} from "./media.js";

export const TOGETHER_AI_PROVIDER_ID = "together-ai";
export const DEFAULT_TOGETHER_BASE_URL = "https://api.together.ai/v1";

const TOGETHER_LISTED_TYPES = new Set(["chat", "language", "image", "video"]);

export interface TogetherProviderConfig {
  baseUrl: string;
}

export function readTogetherProviderConfig(config: JsonObject): TogetherProviderConfig {
  return { baseUrl: readBaseUrl(config, DEFAULT_TOGETHER_BASE_URL) };
}

function readPositiveNumber(value: unknown): number | undefined {
  const amount =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim().length > 0
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(amount) && amount > 0 ? amount : undefined;
}

function readTogetherPricing(record: Record<string, unknown>): Record<string, unknown> | undefined {
  const pricing = asRecord(record.pricing);
  if (!pricing) return undefined;

  const out: Record<string, unknown> = {};
  const inputPerMillion = readPositiveNumber(pricing.input);
  const outputPerMillion = readPositiveNumber(pricing.output);
  if (inputPerMillion !== undefined) out.inputPerTokenUsd = String(inputPerMillion / 1_000_000);
  if (outputPerMillion !== undefined) out.outputPerTokenUsd = String(outputPerMillion / 1_000_000);

  const imagePixel = asRecord(pricing.image_pixel);
  const perMp = readPositiveNumber(imagePixel?.price_per_megapixel);
  if (perMp !== undefined) out.imagePerMegapixelUsd = String(perMp);

  for (const [key, field] of [
    ["image", "imageExamplePricing"],
    ["video", "videoExamplePricing"],
  ] as const) {
    const sub = asRecord(pricing[key]);
    const price = readPositiveNumber(sub?.example_price);
    const description = readNonEmptyString(sub?.example_description);
    if (price !== undefined && description) {
      out[field] = { priceUsd: String(price), description };
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function parseTogetherCatalogPayload(payload: unknown): ModelProfile[] {
  const raw = readCatalogArrayOrField(payload, "data", "Together AI catalog response");

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    if (!record) continue;

    const type = readNonEmptyString(record.type)?.toLowerCase();
    if (!type || !TOGETHER_LISTED_TYPES.has(type)) continue;

    const id = readNonEmptyString(record.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const capabilities: ModelCapability[] =
      type === "image"
        ? ["imageGeneration"]
        : type === "video"
          ? ["videoGeneration"]
          : ["languageModel", "image"];

    const displayName = readNonEmptyString(record.display_name);
    const contextLength = readPositiveInteger(record.context_length);
    const pricing = readTogetherPricing(record);

    const isMediaOnly = type === "image" || type === "video";
    const known = isMediaOnly ? undefined : describeModelFromKnowledge(id, capabilities);
    const mergedCapabilities = known
      ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
      : capabilities;

    profiles.push({
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      capabilities: mergedCapabilities,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(pricing !== undefined ? { pricing } : {}),
    });
  }
  return profiles.sort((a, b) => a.name.localeCompare(b.name));
}

export function createTogetherInstance(
  ctx: ProviderInstanceContext,
  internalOptions?: { videoPollTiming?: VideoPollTiming },
): ProviderInstance {
  const parsed = readTogetherProviderConfig(ctx.config);

  const requireApiKey = (): Promise<string> =>
    requireCredential(ctx, "apiKey", "Together AI API key is not configured.");

  const preset = createChatCompletionsPreset(ctx, {
    name: "togetherai",
    baseUrl: parsed.baseUrl,
    apiKey: requireApiKey,
    createModel: ({ modelName, apiKey, fetch }) => {
      const client = createTogetherAI({
        baseURL: parsed.baseUrl,
        ...(apiKey !== undefined ? { apiKey } : {}),
        fetch,
      });
      return client(modelName);
    },
  });

  const imageGeneration = createTogetherImageCapability(ctx, {
    baseUrl: parsed.baseUrl,
    requireApiKey,
  });

  const videoGeneration = createTogetherVideoCapability(ctx, {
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
      label: "Together AI models request",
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
        const payload = await fetchModelsPayload(signal);
        return parseTogetherCatalogPayload(payload);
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

export const togetherAiProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createTogetherInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [TOGETHER_AI_PROVIDER_ID]: togetherAiProvider,
    },
  };
}
