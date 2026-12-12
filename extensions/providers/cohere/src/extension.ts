import { createCohere } from "@ai-sdk/cohere";

import {
  ProviderContractError,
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
  requireCredential,
  stripTrailingSlashes,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

export const COHERE_PROVIDER_ID = "cohere";
export const DEFAULT_COHERE_BASE_URL = "https://api.cohere.com/v2";

const COHERE_MODELS_PAGE_SIZE = "1000";

export interface CohereProviderConfig {
  baseUrl: string;
}

export function readCohereProviderConfig(config: JsonObject): CohereProviderConfig {
  return {
    baseUrl: readBaseUrl(config, DEFAULT_COHERE_BASE_URL),
  };
}

/** Cohere serves model discovery on `/v1/models` rather than the Chat `/v2` base. */
export function cohereModelsListUrl(baseUrl: string, pageToken?: string): string {
  const parsed = new URL(baseUrl);
  const trimmedPath = stripTrailingSlashes(parsed.pathname);
  parsed.pathname = /\/v[12]$/u.test(trimmedPath)
    ? trimmedPath.replace(/\/v[12]$/u, "/v1/models")
    : `${trimmedPath}/v1/models`;
  parsed.search = "";
  parsed.searchParams.set("endpoint", "chat");
  parsed.searchParams.set("page_size", COHERE_MODELS_PAGE_SIZE);
  if (pageToken?.trim()) {
    parsed.searchParams.set("page_token", pageToken.trim());
  }
  return parsed.toString();
}

function cohereHasChatEndpoint(endpoints: unknown): boolean {
  if (!Array.isArray(endpoints)) {
    return false;
  }
  return endpoints.some(
    (endpoint) => typeof endpoint === "string" && endpoint.trim().toLowerCase() === "chat",
  );
}

export function parseCohereCatalogPayload(payload: unknown): ModelProfile[] {
  const models = readCatalogArrayField(payload, "models", "Cohere catalog response");

  const byId = new Map<string, ModelProfile>();
  for (const item of models) {
    const model = asRecord(item);
    if (!model) {
      continue;
    }
    if (model.is_deprecated === true || !cohereHasChatEndpoint(model.endpoints)) {
      continue;
    }
    const name = readNonEmptyString(model.name);
    if (!name || byId.has(name)) {
      continue;
    }

    const contextLength = readPositiveInteger(model.context_length);
    const capabilities: ModelCapability[] = ["languageModel", "image"];
    const known = describeModelFromKnowledge(name, capabilities);
    const mergedCapabilities = known
      ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
      : capabilities;

    byId.set(name, {
      ...(known ?? { name, capabilities: mergedCapabilities }),
      name,
      capabilities: mergedCapabilities,
      ...(contextLength !== undefined ? { contextLength } : {}),
    });
  }

  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function createCohereInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const { baseUrl } = readCohereProviderConfig(ctx.config);

  const requireApiKey = () => requireCredential(ctx, "apiKey", "Cohere API key is not configured.");

  const preset = createChatCompletionsPreset(ctx, {
    name: "cohere",
    baseUrl,
    apiKey: requireApiKey,
    createModel: ({ modelName, apiKey, fetch }) =>
      createCohere({
        baseURL: baseUrl,
        ...(apiKey !== undefined ? { apiKey } : {}),
        fetch,
      })(modelName),
  });

  async function fetchModelsPage(signal: AbortSignal, pageToken?: string): Promise<unknown> {
    const apiKey = await requireApiKey();
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: cohereModelsListUrl(baseUrl, pageToken),
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
      label: "Cohere models request",
    });
  }

  return {
    chat: preset.chat,
    jsonSchema: preset.jsonSchema,
    catalog: {
      async list(signal) {
        const merged = new Map<string, ModelProfile>();
        const seenTokens = new Set<string>();
        let pageToken: string | undefined;

        do {
          const payload = await fetchModelsPage(signal, pageToken);
          for (const profile of parseCohereCatalogPayload(payload)) {
            if (!merged.has(profile.name)) {
              merged.set(profile.name, profile);
            }
          }
          const next = readNonEmptyString(asRecord(payload)?.next_page_token);
          if (next) {
            if (seenTokens.has(next)) {
              throw new ProviderContractError({
                kind: "server",
                retryable: false,
                message: "Cohere model listing pagination token is repeated.",
              });
            }
            seenTokens.add(next);
            pageToken = next;
          } else {
            pageToken = undefined;
          }
        } while (pageToken);

        return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
      },
    },
    describeModel(name: string) {
      return describeModelFromKnowledge(name);
    },
    async testConnection(signal: AbortSignal): Promise<void> {
      await fetchModelsPage(signal);
    },
  };
}

export const cohereProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createCohereInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [COHERE_PROVIDER_ID]: cohereProvider,
    },
  };
}
