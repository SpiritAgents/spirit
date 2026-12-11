import { createBaseten } from "@ai-sdk/baseten";

import {
  type EffortToken,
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
  readNonEmptyString,
  readPositiveInteger,
  readStringArray,
  requireCredential,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

export const BASETEN_PROVIDER_ID = "baseten";
export const DEFAULT_BASETEN_BASE_URL = "https://inference.baseten.co/v1";

export interface BasetenProviderConfig {
  baseUrl: string;
}

export function readBasetenProviderConfig(config: JsonObject): BasetenProviderConfig {
  return {
    baseUrl: readBaseUrl(config, DEFAULT_BASETEN_BASE_URL),
  };
}

function formatPerTokenUsd(value: number): string {
  return value.toFixed(12).replace(/\.?0+$/u, "");
}

function readBasetenPerTokenUsd(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) {
      return undefined;
    }
    const amount = Number(trimmed);
    if (!Number.isFinite(amount) || amount < 0) {
      return undefined;
    }
    const perToken = amount >= 1 ? amount / 1_000_000 : amount;
    if (perToken <= 0) {
      return undefined;
    }
    return amount < 1 ? trimmed : formatPerTokenUsd(perToken);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) {
      return undefined;
    }
    const perToken = value >= 1 ? value / 1_000_000 : value;
    if (perToken <= 0) {
      return undefined;
    }
    return formatPerTokenUsd(perToken);
  }
  return undefined;
}

function readBasetenPricing(record: Record<string, unknown>): Record<string, string> | undefined {
  const pricing = asRecord(record.pricing);
  if (!pricing) {
    return undefined;
  }
  const inputPerTokenUsd = readBasetenPerTokenUsd(pricing.prompt);
  const outputPerTokenUsd = readBasetenPerTokenUsd(pricing.completion);
  const cachedInputPerTokenUsd = readBasetenPerTokenUsd(pricing.input_cache_read);
  const result: Record<string, string> = {};
  if (inputPerTokenUsd) {
    result.inputPerTokenUsd = inputPerTokenUsd;
  }
  if (outputPerTokenUsd) {
    result.outputPerTokenUsd = outputPerTokenUsd;
  }
  if (cachedInputPerTokenUsd) {
    result.cachedInputPerTokenUsd = cachedInputPerTokenUsd;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function readBasetenSupportedFeatures(value: unknown): Set<string> {
  return new Set(readStringArray(value, { lowercase: true }) ?? []);
}

function isBasetenChatModel(record: Record<string, unknown>): boolean {
  const object = readNonEmptyString(record.object)?.toLowerCase();
  if (object && object !== "model") {
    return false;
  }
  const type = readNonEmptyString(record.type)?.toLowerCase();
  if (type && type !== "chat") {
    return false;
  }
  return true;
}

function basetenSupportedReasoningEfforts(
  modelId: string,
  features: ReadonlySet<string>,
): EffortToken[] | undefined {
  if (!features.has("reasoning") && !features.has("reasoning_effort")) {
    return undefined;
  }
  const normalizedId = modelId.trim().toLowerCase();
  const bareId = normalizedId.includes("/")
    ? normalizedId.slice(normalizedId.lastIndexOf("/") + 1)
    : normalizedId;
  if (/^kimi-k3(?:-|$)/u.test(bareId)) {
    return ["low", "high", "max"];
  }
  return ["low", "medium", "high"];
}

export function parseBasetenCatalogPayload(payload: unknown): ModelProfile[] {
  const raw = Array.isArray(payload)
    ? payload
    : Array.isArray(asRecord(payload)?.data)
      ? (asRecord(payload)?.data as unknown[])
      : [];

  const byId = new Map<string, ModelProfile>();
  for (const item of raw) {
    const record = asRecord(item);
    if (!record || !isBasetenChatModel(record)) {
      continue;
    }
    const id = readNonEmptyString(record.id);
    if (!id || byId.has(id)) {
      continue;
    }

    const displayName = readNonEmptyString(record.name);
    const description = readNonEmptyString(record.description);
    const contextLength = readPositiveInteger(record.context_length);
    const outputLimit = readPositiveInteger(record.max_completion_tokens);
    const features = readBasetenSupportedFeatures(record.supported_features);
    const pricing = readBasetenPricing(record);

    const capabilities: ModelCapability[] = ["languageModel", "image"];
    const known = describeModelFromKnowledge(id, capabilities);
    const mergedCapabilities = known
      ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
      : capabilities;

    const derivedEfforts = basetenSupportedReasoningEfforts(id, features);
    const effort = known?.effort ?? (derivedEfforts ? { values: derivedEfforts } : undefined);

    byId.set(id, {
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      capabilities: mergedCapabilities,
      ...(displayName ? { displayName } : {}),
      ...(description ? { description } : {}),
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(outputLimit !== undefined ? { outputLimit } : {}),
      ...(effort ? { effort } : {}),
      ...(pricing ? { pricing } : {}),
    });
  }

  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function createBasetenInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const { baseUrl } = readBasetenProviderConfig(ctx.config);

  const requireApiKey = () =>
    requireCredential(ctx, "apiKey", "Baseten API key is not configured.");

  const preset = createChatCompletionsPreset(ctx, {
    name: "baseten",
    baseUrl,
    apiKey: requireApiKey,
    createModel: ({ modelName, apiKey, fetch }) =>
      createBaseten({
        baseURL: baseUrl,
        ...(apiKey !== undefined ? { apiKey } : {}),
        fetch,
      })(modelName),
  });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: `${baseUrl}/models`,
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
      label: "Baseten models request",
    });
  }

  return {
    chat: preset.chat,
    jsonSchema: preset.jsonSchema,
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseBasetenCatalogPayload(payload);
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

export const basetenProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createBasetenInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [BASETEN_PROVIDER_ID]: basetenProvider,
    },
  };
}
