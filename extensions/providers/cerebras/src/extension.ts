import { createCerebras } from "@ai-sdk/cerebras";
import type { LanguageModel } from "ai";

import {
  type JsonObject,
  type ModelCapability,
  type ModelProfile,
  type ModelThinkingProfile,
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

export const CEREBRAS_PROVIDER_ID = "cerebras";
export const DEFAULT_CEREBRAS_BASE_URL = "https://api.cerebras.ai/v1";

export const CEREBRAS_SHARED_MODEL_IDS = ["gpt-oss-120b", "qwen-3.8-27b"] as const;

const SHARED_MODEL_IDS: ReadonlySet<string> = new Set(CEREBRAS_SHARED_MODEL_IDS);

export interface CerebrasProviderConfig {
  baseUrl: string;
}

export function readCerebrasProviderConfig(config: JsonObject): CerebrasProviderConfig {
  return {
    baseUrl: readBaseUrl(config, DEFAULT_CEREBRAS_BASE_URL),
  };
}

function modelRecords(payload: unknown, label: string): Record<string, unknown>[] {
  const data = readCatalogArrayField(payload, "data", label);
  return data
    .map(asRecord)
    .filter((entry): entry is Record<string, unknown> => entry !== undefined);
}

function cerebrasThinkingProfile(id: string): ModelThinkingProfile {
  // Cerebras documents gpt-oss-120b as always-on; qwen accepts reasoning_effort="none" to disable.
  return id === "gpt-oss-120b" ? { always: true } : { switchable: true };
}

export function cerebrasPublicModelsListUrl(baseUrl: string): string {
  const normalized = stripTrailingSlashes(baseUrl);
  const authenticatedUrl = new URL(`${normalized}/models`);
  authenticatedUrl.pathname = authenticatedUrl.pathname.replace(
    /(?:\/v1)?\/models$/u,
    "/public/v1/models",
  );
  return authenticatedUrl.toString();
}

export function parseCerebrasCatalogPayload(payload: unknown): ModelProfile[] {
  const byId = new Map<string, ModelProfile>();
  for (const record of modelRecords(payload, "Cerebras catalog response")) {
    const id = readNonEmptyString(record.id);
    if (!id || !SHARED_MODEL_IDS.has(id) || byId.has(id)) {
      continue;
    }
    const known = describeModelFromKnowledge(id, ["languageModel"]);
    byId.set(id, {
      ...(known ?? { name: id, capabilities: ["languageModel"] }),
      name: id,
      thinking: cerebrasThinkingProfile(id),
    });
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function parseCerebrasPublicCatalogPayload(payload: unknown): Map<string, ModelProfile> {
  const byId = new Map<string, ModelProfile>();
  for (const record of modelRecords(payload, "Cerebras public catalog response")) {
    const id = readNonEmptyString(record.id);
    if (!id || !SHARED_MODEL_IDS.has(id) || byId.has(id)) {
      continue;
    }
    const capabilitiesRecord = asRecord(record.capabilities);
    const limits = asRecord(record.limits);
    const pricingRecord = asRecord(record.pricing);

    const capabilities: ModelCapability[] = ["languageModel"];
    if (capabilitiesRecord?.vision === true) {
      capabilities.push("image");
    }

    const displayName = readNonEmptyString(record.name);
    const description = readNonEmptyString(record.description);
    const contextLength = readPositiveInteger(limits?.max_context_length);
    const outputLimit = readPositiveInteger(limits?.max_completion_tokens);
    const inputPerTokenUsd = readNonEmptyString(pricingRecord?.prompt);
    const outputPerTokenUsd = readNonEmptyString(pricingRecord?.completion);
    const pricing =
      inputPerTokenUsd !== undefined || outputPerTokenUsd !== undefined
        ? {
            ...(inputPerTokenUsd !== undefined ? { inputPerTokenUsd } : {}),
            ...(outputPerTokenUsd !== undefined ? { outputPerTokenUsd } : {}),
          }
        : undefined;

    const known = describeModelFromKnowledge(id, capabilities);
    const mergedCapabilities =
      capabilitiesRecord?.vision === false
        ? ["languageModel" as const]
        : known
          ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
          : capabilities;

    byId.set(id, {
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      capabilities: mergedCapabilities,
      thinking: cerebrasThinkingProfile(id),
      ...(displayName ? { displayName } : {}),
      ...(description ? { description } : {}),
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(outputLimit !== undefined ? { outputLimit } : {}),
      ...(pricing ? { pricing } : {}),
    });
  }
  return byId;
}

export function mergeCerebrasCatalogProfiles(
  authenticated: readonly ModelProfile[],
  publicById: ReadonlyMap<string, ModelProfile>,
): ModelProfile[] {
  return authenticated
    .map((entry) => {
      const rich = publicById.get(entry.name);
      return rich ? { ...entry, ...rich, name: entry.name } : entry;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function createCerebrasInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const { baseUrl } = readCerebrasProviderConfig(ctx.config);

  const requireApiKey = () =>
    requireCredential(ctx, "apiKey", "Cerebras API key is not configured.");

  const preset = createChatCompletionsPreset(ctx, {
    name: "cerebras",
    baseUrl,
    apiKey: requireApiKey,
    createModel: ({ modelName, apiKey, fetch }) =>
      // @ai-sdk/cerebras@3.0.85 bundles a newer @ai-sdk/provider LanguageModelV4 finishReason union ("interrupted") than ai@7.0.137.
      createCerebras({
        baseURL: baseUrl,
        ...(apiKey !== undefined ? { apiKey } : {}),
        fetch,
      })(modelName) as unknown as LanguageModel,
    buildProviderOptions: (request) => {
      const thinking = request.model.profile?.thinking;
      const isAlwaysOnThinking =
        request.model.name === "gpt-oss-120b" ||
        (thinking !== undefined && "always" in thinking && thinking.always === true);
      const supportsSwitchOff =
        !isAlwaysOnThinking &&
        (request.model.profile?.effort?.values?.includes("none") === true ||
          (thinking !== undefined && "switchable" in thinking && thinking.switchable === true) ||
          request.model.name.startsWith("qwen-"));

      if (request.purpose === "code-completion") {
        return {
          cerebras: {
            reasoningEffort: supportsSwitchOff ? "none" : undefined,
          },
        };
      }
      if (request.knobs.thinking === false) {
        return {
          cerebras: {
            reasoningEffort: supportsSwitchOff ? "none" : undefined,
          },
        };
      }
      return undefined;
    },
  });

  function fetchJson(
    url: string,
    apiKey: string | undefined,
    signal: AbortSignal,
  ): Promise<unknown> {
    return fetchProviderJson({
      fetch: ctx.fetch,
      url,
      ...(apiKey !== undefined ? { headers: { Authorization: `Bearer ${apiKey}` } } : {}),
      signal,
      label: "Cerebras models request",
    });
  }

  return {
    chat: preset.chat,
    jsonSchema: preset.jsonSchema,
    catalog: {
      async list(signal) {
        const apiKey = await requireApiKey();
        // Authenticated Shared inventory is authoritative; never fall back to public catalog on auth failure.
        const authPayload = await fetchJson(`${baseUrl}/models`, apiKey, signal);
        const authenticated = parseCerebrasCatalogPayload(authPayload);
        if (authenticated.length === 0) {
          return [];
        }

        let publicById = new Map<string, ModelProfile>();
        try {
          const publicPayload = await fetchJson(
            cerebrasPublicModelsListUrl(baseUrl),
            undefined,
            signal,
          );
          publicById = parseCerebrasPublicCatalogPayload(publicPayload);
        } catch (error) {
          if (signal.aborted) {
            throw error;
          }
          // Public catalog enrichment is additive; outages must not fail valid Shared access.
        }
        return mergeCerebrasCatalogProfiles(authenticated, publicById);
      },
    },
    describeModel(name: string) {
      return describeModelFromKnowledge(name);
    },
    async testConnection(signal: AbortSignal): Promise<void> {
      const apiKey = await requireApiKey();
      await fetchJson(`${baseUrl}/models`, apiKey, signal);
    },
  };
}

export const cerebrasProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createCerebrasInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [CEREBRAS_PROVIDER_ID]: cerebrasProvider,
    },
  };
}
