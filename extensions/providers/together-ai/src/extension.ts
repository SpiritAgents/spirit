import { createTogetherAI } from "@ai-sdk/togetherai";
import type { LanguageModel } from "ai";

import {
  classifyHttpStatus,
  ProviderContractError,
  type JsonObject,
  type ModelCapability,
  type ModelProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

import {
  createTogetherImageCapability,
  createTogetherVideoCapability,
  type VideoPollTiming,
} from "./media.js";
import { DEFAULT_TOGETHER_BASE_URL, migrateLegacyTogetherConfig } from "./migrate.js";

export const TOGETHER_AI_PROVIDER_ID = "together-ai";

const TOGETHER_LISTED_TYPES = new Set(["chat", "language", "image", "video"]);

export interface TogetherProviderConfig {
  baseUrl: string;
}

export function readTogetherProviderConfig(config: JsonObject): TogetherProviderConfig {
  const rawBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  const baseUrl = (rawBaseUrl || DEFAULT_TOGETHER_BASE_URL).replace(/\/+$/u, "");
  return { baseUrl };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readOptionalTrimmedString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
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
    const description = readOptionalTrimmedString(sub?.example_description);
    if (price !== undefined && description) {
      out[field] = { priceUsd: String(price), description };
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function parseTogetherCatalogPayload(payload: unknown): ModelProfile[] {
  const raw = Array.isArray(payload)
    ? payload
    : asRecord(payload) && Array.isArray((payload as { data?: unknown }).data)
      ? (payload as { data: unknown[] }).data
      : [];

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    if (!record) continue;

    const type = readOptionalTrimmedString(record.type)?.toLowerCase();
    if (!type || !TOGETHER_LISTED_TYPES.has(type)) continue;

    const id = readOptionalTrimmedString(record.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const capabilities: ModelCapability[] =
      type === "image"
        ? ["imageGeneration"]
        : type === "video"
          ? ["videoGeneration"]
          : ["languageModel", "image"];

    const displayName = readOptionalTrimmedString(record.display_name);
    const rawCtx = record.context_length;
    const contextLength =
      typeof rawCtx === "number" && Number.isFinite(rawCtx) && rawCtx > 0
        ? Math.floor(rawCtx)
        : undefined;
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

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Together AI API key is not configured.",
      });
    }
    return key;
  };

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
      return client(modelName) as unknown as LanguageModel;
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
          message: `Failed to reach Together AI models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `Together AI models request failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    }
    return response.json();
  }

  return {
    chat: preset.chat,
    jsonSchema: preset.jsonSchema,
    imageGeneration,
    videoGeneration,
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
  migrateLegacyConfig(input) {
    return migrateLegacyTogetherConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [TOGETHER_AI_PROVIDER_ID]: togetherAiProvider,
    },
  };
}
