import type {
  JsonObject,
  ModelCapability,
  ModelProfile,
  ModelPricingProfile,
  ProviderImplementation,
  ProviderInstance,
  ProviderInstanceContext,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readBaseUrl,
  readCatalogArrayField,
  readNonEmptyString,
  readPositiveInteger,
  requireCredential,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

export const NEBIUS_PROVIDER_ID = "nebius-token-factory";
export const DEFAULT_NEBIUS_BASE_URL = "https://api.tokenfactory.nebius.com/v1";

export type NebiusProtocol = "chat-completions" | "responses";

export function normalizeNebiusProtocol(value: unknown): NebiusProtocol {
  switch (value) {
    case "responses":
      return "responses";
    default:
      return "chat-completions";
  }
}

export interface NebiusProviderConfig {
  protocol: NebiusProtocol;
  baseUrl: string;
}

export function readNebiusProviderConfig(config: JsonObject): NebiusProviderConfig {
  const protocol = normalizeNebiusProtocol(config.protocol);
  return {
    protocol,
    baseUrl: readBaseUrl(config, DEFAULT_NEBIUS_BASE_URL),
  };
}

function readModalities(value: unknown): { inputs: Set<string>; outputs: Set<string> } | undefined {
  const modality = readNonEmptyString(value)?.toLowerCase();
  if (!modality) {
    return undefined;
  }
  const parts = modality.split("->");
  if (parts.length !== 2) {
    return undefined;
  }
  const readSide = (side: string | undefined): Set<string> =>
    new Set(
      (side ?? "")
        .split("+")
        .map((item) => item.trim())
        .filter(Boolean),
    );
  const inputs = readSide(parts[0]);
  const outputs = readSide(parts[1]);
  return inputs.size > 0 && outputs.size > 0 ? { inputs, outputs } : undefined;
}

function readNebiusPricing(record: Record<string, unknown>): ModelPricingProfile | undefined {
  const pricing = asRecord(record.pricing);
  if (!pricing) {
    return undefined;
  }
  const inputPerTokenUsd = readNonEmptyString(pricing.prompt);
  const outputPerTokenUsd = readNonEmptyString(pricing.completion);
  const cachedInputPerTokenUsd = readNonEmptyString(pricing.input_cache_read);
  const requestPerCallUsd = readNonEmptyString(pricing.request);
  const imagePerUnitUsd = readNonEmptyString(pricing.image);
  const costPerSecondUsd = readNonEmptyString(pricing.price_per_video_second);
  const pricePerMinuteUsd = readNonEmptyString(pricing.price_per_minute);
  const result: ModelPricingProfile = {
    ...(inputPerTokenUsd ? { inputPerTokenUsd } : {}),
    ...(outputPerTokenUsd ? { outputPerTokenUsd } : {}),
    ...(cachedInputPerTokenUsd ? { cachedInputPerTokenUsd } : {}),
    ...(requestPerCallUsd ? { requestPerCallUsd } : {}),
    ...(imagePerUnitUsd ? { imagePerUnitUsd } : {}),
    ...(costPerSecondUsd
      ? { videoDurationPricing: [{ resolution: "default", costPerSecondUsd }] }
      : {}),
    ...(pricePerMinuteUsd ? { pricePerMinuteUsd } : {}),
  };
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * Parses `GET /v1/models?verbose=true`. Only active text-generating language models are included;
 * pricing and feature strings are retained as facts without synthesizing reasoning or generation controls.
 */
export function parseNebiusCatalogPayload(payload: unknown): ModelProfile[] {
  const data = readCatalogArrayField(payload, "data", "Nebius Token Factory catalog response");

  const byId = new Map<string, ModelProfile>();
  for (const item of data) {
    const record = asRecord(item);
    const id = readNonEmptyString(record?.id);
    if (!record || !id || byId.has(id)) {
      continue;
    }
    const status = readNonEmptyString(record.status)?.toLowerCase();
    if (status !== undefined && status !== "active") {
      continue;
    }

    const architecture = asRecord(record.architecture);
    const modalities = readModalities(architecture?.modality);
    if (
      !modalities ||
      !modalities.inputs.has("text") ||
      modalities.outputs.size !== 1 ||
      !modalities.outputs.has("text")
    ) {
      continue;
    }

    const capabilities: ModelCapability[] = ["languageModel"];
    if (modalities.inputs.has("image")) {
      capabilities.push("image");
    }
    if (modalities.inputs.has("video")) {
      capabilities.push("video");
    }

    const displayName = readNonEmptyString(record.name);
    const description = readNonEmptyString(record.description);
    const contextLength = readPositiveInteger(record.context_length);
    const pricing = readNebiusPricing(record);

    byId.set(id, {
      name: id,
      capabilities,
      ...(displayName ? { displayName } : {}),
      ...(description ? { description } : {}),
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(pricing ? { pricing } : {}),
    });
  }

  return [...byId.values()];
}

function createNebiusInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const { protocol, baseUrl } = readNebiusProviderConfig(ctx.config);

  const requireApiKey = (): Promise<string> =>
    requireCredential(ctx, "apiKey", "Nebius Token Factory API key is not configured.");

  const facets =
    protocol === "responses"
      ? createResponsesPreset(ctx, {
          baseUrl,
          apiKey: requireApiKey,
          storedState: false,
        })
      : createChatCompletionsPreset(ctx, {
          name: "nebius-token-factory",
          baseUrl,
          apiKey: requireApiKey,
        });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: `${baseUrl}/models?verbose=true`,
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal,
      label: "Nebius Token Factory models request",
    });
  }

  return {
    chat: facets.chat,
    jsonSchema: facets.jsonSchema,
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseNebiusCatalogPayload(payload);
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

export const nebiusProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createNebiusInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [NEBIUS_PROVIDER_ID]: nebiusProvider,
    },
  };
}
