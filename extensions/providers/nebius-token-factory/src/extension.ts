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

const COMMON_PRICING_FIELDS = new Set(["prompt", "completion", "input_cache_read", "request"]);

export interface NebiusProviderConfig {
  protocol: NebiusProtocol;
  baseUrl: string;
}

export function readNebiusProviderConfig(config: JsonObject): NebiusProviderConfig {
  const protocol = normalizeNebiusProtocol(config.protocol);
  const rawBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  return {
    protocol,
    baseUrl: (rawBaseUrl || DEFAULT_NEBIUS_BASE_URL).replace(/\/+$/u, ""),
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readString(value: unknown): string | undefined {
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

function readModalities(value: unknown): { inputs: Set<string>; outputs: Set<string> } | undefined {
  const modality = readString(value)?.toLowerCase();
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

function readNebiusPricing(record: Record<string, unknown>): Record<string, unknown> | undefined {
  const pricing = asRecord(record.pricing);
  if (!pricing) {
    return undefined;
  }
  const additionalPricing: Record<string, string> = {};
  for (const [key, value] of Object.entries(pricing)) {
    const price = readString(value);
    if (!COMMON_PRICING_FIELDS.has(key) && price) {
      additionalPricing[key] = price;
    }
  }
  const inputPerTokenUsd = readString(pricing.prompt);
  const outputPerTokenUsd = readString(pricing.completion);
  const cachedInputPerTokenUsd = readString(pricing.input_cache_read);
  const requestPerCallUsd = readString(pricing.request);
  const result: Record<string, unknown> = {
    ...(inputPerTokenUsd ? { inputPerTokenUsd } : {}),
    ...(outputPerTokenUsd ? { outputPerTokenUsd } : {}),
    ...(cachedInputPerTokenUsd ? { cachedInputPerTokenUsd } : {}),
    ...(requestPerCallUsd ? { requestPerCallUsd } : {}),
    ...(Object.keys(additionalPricing).length > 0 ? { additionalPricing } : {}),
  };
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * Parses `GET /v1/models?verbose=true`. Only active text-generating language models are included;
 * pricing and feature strings are retained as facts without synthesizing reasoning or generation controls.
 */
export function parseNebiusCatalogPayload(payload: unknown): ModelProfile[] {
  const data = asRecord(payload)?.data;
  if (!Array.isArray(data)) {
    return [];
  }

  const byId = new Map<string, ModelProfile>();
  for (const item of data) {
    const record = asRecord(item);
    const id = readString(record?.id);
    if (!record || !id || byId.has(id)) {
      continue;
    }
    const status = readString(record.status)?.toLowerCase();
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

    const displayName = readString(record.name);
    const description = readString(record.description);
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

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Nebius Token Factory API key is not configured.",
      });
    }
    return key;
  };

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
    let response: Response;
    try {
      response = await ctx.fetch(`${baseUrl}/models?verbose=true`, {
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
          message: `Failed to reach Nebius Token Factory models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message:
          body.trim() || `Nebius Token Factory models request failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    }
    return response.json();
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
