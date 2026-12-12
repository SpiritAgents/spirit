import {
  normalizeEffortToken,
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
  readCatalogArrayField,
  readNonEmptyString,
  readPositiveInteger,
  readStringArray,
  requireCredential,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

export const MODAL_PROVIDER_ID = "modal";
export const DEFAULT_MODAL_BASE_URL = "https://inference.us-west.modal.direct/v1";

export interface ModalProviderConfig {
  baseUrl: string;
}

export function readModalProviderConfig(config: JsonObject): ModalProviderConfig {
  return {
    baseUrl: readBaseUrl(config, DEFAULT_MODAL_BASE_URL),
  };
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
  const data = readCatalogArrayField(payload, "data", "Modal catalog response");

  const byId = new Map<string, ModelProfile>();
  for (const item of data) {
    const raw = asRecord(item);
    const id = readNonEmptyString(raw?.id);
    if (!raw || !id || byId.has(id)) {
      continue;
    }

    const baseModelId = readNonEmptyString(raw.base_model_id);
    const displayName = readNonEmptyString(raw.name);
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

  const requireApiKey = (): Promise<string> =>
    requireCredential(ctx, "apiKey", "Modal API key is not configured.");

  const facets = createChatCompletionsPreset(ctx, {
    name: "modal",
    baseUrl,
    apiKey: requireApiKey,
  });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: `${baseUrl}/models`,
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal,
      label: "Modal models request",
    });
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
