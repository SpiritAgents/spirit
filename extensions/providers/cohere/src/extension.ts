import { createCohere } from "@ai-sdk/cohere";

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

import { DEFAULT_COHERE_BASE_URL, migrateLegacyCohereConfig } from "./migrate.js";

export const COHERE_PROVIDER_ID = "cohere";

const COHERE_MODELS_PAGE_SIZE = "1000";

export interface CohereProviderConfig {
  baseUrl: string;
}

export function readCohereProviderConfig(config: JsonObject): CohereProviderConfig {
  const rawBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  return {
    baseUrl: (rawBaseUrl || DEFAULT_COHERE_BASE_URL).replace(/\/+$/u, ""),
  };
}

/** Cohere serves model discovery on `/v1/models` rather than the Chat `/v2` base. */
export function cohereModelsListUrl(baseUrl: string, pageToken?: string): string {
  const parsed = new URL(baseUrl);
  const trimmedPath = parsed.pathname.replace(/\/+$/u, "");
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

function cohereHasChatEndpoint(endpoints: unknown): boolean {
  if (!Array.isArray(endpoints)) {
    return false;
  }
  return endpoints.some(
    (endpoint) => typeof endpoint === "string" && endpoint.trim().toLowerCase() === "chat",
  );
}

export function parseCohereCatalogPayload(payload: unknown): ModelProfile[] {
  const record = asRecord(payload);
  if (!record || !Array.isArray(record.models)) {
    return [];
  }

  const byId = new Map<string, ModelProfile>();
  for (const item of record.models) {
    const model = asRecord(item);
    if (!model) {
      continue;
    }
    if (model.is_deprecated === true || !cohereHasChatEndpoint(model.endpoints)) {
      continue;
    }
    const name = readOptionalString(model.name);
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

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Cohere API key is not configured.",
      });
    }
    return key;
  };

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
    const url = cohereModelsListUrl(baseUrl, pageToken);
    let response: Response;
    try {
      response = await ctx.fetch(url, {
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
          message: `Failed to reach Cohere models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `Cohere models request failed with HTTP ${response.status}.`,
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
          const next = readOptionalString(asRecord(payload)?.next_page_token);
          if (next && !seenTokens.has(next)) {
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
  migrateLegacyConfig(input) {
    return migrateLegacyCohereConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [COHERE_PROVIDER_ID]: cohereProvider,
    },
  };
}
