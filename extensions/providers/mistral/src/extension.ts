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
  readCatalogArrayField,
  readNonEmptyString,
  readPositiveInteger,
  requireCredential,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

export const MISTRAL_PROVIDER_ID = "mistral";
export const DEFAULT_MISTRAL_BASE_URL = "https://api.mistral.ai/v1";

export interface MistralProviderConfig {
  baseUrl: string;
}

export function readMistralProviderConfig(config: JsonObject): MistralProviderConfig {
  return {
    baseUrl: readBaseUrl(config, DEFAULT_MISTRAL_BASE_URL),
  };
}

export function parseMistralCatalogPayload(payload: unknown): ModelProfile[] {
  const data = readCatalogArrayField(payload, "data", "Mistral catalog response");

  const byId = new Map<string, ModelProfile>();
  for (const item of data) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const id = readNonEmptyString(record.id);
    if (!id || byId.has(id)) {
      continue;
    }
    const caps = asRecord(record.capabilities);
    if (!caps || caps.completion_chat !== true) {
      continue;
    }

    const displayName = readNonEmptyString(record.name);
    const description = readNonEmptyString(record.description);
    const contextLength = readPositiveInteger(record.max_context_length);
    const capabilities: ModelCapability[] = ["languageModel"];
    if (caps.vision === true) {
      capabilities.push("image");
    }

    const known = describeModelFromKnowledge(id, capabilities);
    const mergedCapabilities = known
      ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
      : capabilities;

    byId.set(id, {
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      capabilities: mergedCapabilities,
      ...(displayName ? { displayName } : {}),
      ...(description ? { description } : {}),
      ...(contextLength !== undefined ? { contextLength } : {}),
    });
  }

  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function createMistralInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const { baseUrl } = readMistralProviderConfig(ctx.config);

  const requireApiKey = (): Promise<string> =>
    requireCredential(ctx, "apiKey", "Mistral API key is not configured.");

  const preset = createChatCompletionsPreset(ctx, {
    name: "mistral",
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
      label: "Mistral models request",
    });
  }

  return {
    chat: preset.chat,
    jsonSchema: preset.jsonSchema,
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseMistralCatalogPayload(payload);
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

export const mistralProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createMistralInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [MISTRAL_PROVIDER_ID]: mistralProvider,
    },
  };
}
