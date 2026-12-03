import { createBaseten } from "@ai-sdk/baseten";

import {
  classifyHttpStatus,
  ProviderContractError,
  type EffortToken,
  type JsonObject,
  type ModelCapability,
  type ModelProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

import { DEFAULT_BASETEN_BASE_URL, migrateLegacyBasetenConfig } from "./migrate.js";

export const BASETEN_PROVIDER_ID = "baseten";

export interface BasetenProviderConfig {
  baseUrl: string;
}

export function readBasetenProviderConfig(config: JsonObject): BasetenProviderConfig {
  const rawBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  return {
    baseUrl: (rawBaseUrl || DEFAULT_BASETEN_BASE_URL).replace(/\/+$/u, ""),
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readOptionalString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readPositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : undefined;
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
  const features = new Set<string>();
  if (!Array.isArray(value)) {
    return features;
  }
  for (const item of value) {
    const text = readOptionalString(item)?.toLowerCase();
    if (text) {
      features.add(text);
    }
  }
  return features;
}

function isBasetenChatModel(record: Record<string, unknown>): boolean {
  const object = readOptionalString(record.object)?.toLowerCase();
  if (object && object !== "model") {
    return false;
  }
  const type = readOptionalString(record.type)?.toLowerCase();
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
    const id = readOptionalString(record.id);
    if (!id || byId.has(id)) {
      continue;
    }

    const displayName = readOptionalString(record.name);
    const description = readOptionalString(record.description);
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

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Baseten API key is not configured.",
      });
    }
    return key;
  };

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
    let response: Response;
    try {
      response = await ctx.fetch(`${baseUrl}/models`, {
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
          message: `Failed to reach Baseten models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `Baseten models request failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    }
    return response.json();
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
  migrateLegacyConfig(input) {
    return migrateLegacyBasetenConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [BASETEN_PROVIDER_ID]: basetenProvider,
    },
  };
}
