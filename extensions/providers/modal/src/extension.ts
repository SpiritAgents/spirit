import {
  classifyHttpStatus,
  normalizeEffortToken,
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

export const MODAL_PROVIDER_ID = "modal";
export const DEFAULT_MODAL_BASE_URL = "https://inference.us-west.modal.direct/v1";

export interface ModalProviderConfig {
  baseUrl: string;
}

export function readModalProviderConfig(config: JsonObject): ModalProviderConfig {
  const rawBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  return {
    baseUrl: (rawBaseUrl || DEFAULT_MODAL_BASE_URL).replace(/\/+$/u, ""),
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

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const text = readString(item);
    if (!text || seen.has(text)) {
      continue;
    }
    seen.add(text);
    result.push(text);
  }
  return result.length > 0 ? result : undefined;
}

function readModalReasoningEfforts(value: unknown): EffortToken[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const efforts: EffortToken[] = [];
  const seen = new Set<EffortToken>();
  for (const item of value) {
    const option = asRecord(item);
    if (option?.type !== "effort" || !Array.isArray(option.values)) {
      continue;
    }
    for (const raw of readStringArray(option.values) ?? []) {
      const token = normalizeEffortToken(raw);
      if (token && !seen.has(token)) {
        seen.add(token);
        efforts.push(token);
      }
    }
  }
  return efforts.length > 0 ? efforts : undefined;
}

/**
 * Modal Shared Endpoint models use their deployment hostname as the inference id. The library
 * `base_model_id` is used only as a fallback knowledge lookup and never replaces `name`.
 */
export function parseModalCatalogPayload(payload: unknown): ModelProfile[] {
  const data = asRecord(payload)?.data;
  if (!Array.isArray(data)) {
    return [];
  }

  const byId = new Map<string, ModelProfile>();
  for (const item of data) {
    const raw = asRecord(item);
    const id = readString(raw?.id);
    if (!raw || !id || byId.has(id)) {
      continue;
    }

    const baseModelId = readString(raw.base_model_id);
    const displayName = readString(raw.name);
    const contextLength = readPositiveInteger(raw.context_length);
    const outputLimit = readPositiveInteger(raw.max_output_length);
    const inputModalities = readStringArray(raw.input_modalities);
    const reasoningEfforts = readModalReasoningEfforts(raw.reasoning_options);

    const capabilities: ModelCapability[] = ["languageModel"];
    if (inputModalities?.includes("image")) {
      capabilities.push("image");
    }
    if (inputModalities?.includes("video")) {
      capabilities.push("video");
    }

    const known =
      describeModelFromKnowledge(id, capabilities) ??
      (baseModelId ? describeModelFromKnowledge(baseModelId, capabilities) : undefined);

    const mergedCapabilities =
      inputModalities !== undefined
        ? capabilities
        : known
          ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
          : capabilities;

    const effort = reasoningEfforts ? { values: reasoningEfforts } : known?.effort;

    byId.set(id, {
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      capabilities: mergedCapabilities,
      ...(displayName ? { displayName } : {}),
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(outputLimit !== undefined ? { outputLimit } : {}),
      ...(effort ? { effort } : {}),
    });
  }

  return [...byId.values()];
}

function createModalInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const { baseUrl } = readModalProviderConfig(ctx.config);

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Modal API key is not configured.",
      });
    }
    return key;
  };

  const facets = createChatCompletionsPreset(ctx, {
    name: "modal",
    baseUrl,
    apiKey: requireApiKey,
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
          message: `Failed to reach Modal models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `Modal models request failed with HTTP ${response.status}.`,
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
        return parseModalCatalogPayload(payload);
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

export const modalProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createModalInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [MODAL_PROVIDER_ID]: modalProvider,
    },
  };
}
