import { createCerebras } from "@ai-sdk/cerebras";
import type { LanguageModel } from "ai";

import {
  classifyHttpStatus,
  ProviderContractError,
  type JsonObject,
  type ModelCapability,
  type ModelProfile,
  type ModelThinkingProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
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
  const rawBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  return {
    baseUrl: (rawBaseUrl || DEFAULT_CEREBRAS_BASE_URL).replace(/\/+$/u, ""),
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function optionalPositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function modelRecords(payload: unknown): Record<string, unknown>[] {
  const data = asRecord(payload)?.data;
  return Array.isArray(data)
    ? data.map(asRecord).filter((entry): entry is Record<string, unknown> => entry !== undefined)
    : [];
}

function cerebrasThinkingProfile(id: string): ModelThinkingProfile {
  // Cerebras documents gpt-oss-120b as always-on; qwen accepts reasoning_effort="none" to disable.
  return id === "gpt-oss-120b" ? { always: true } : { switchable: true };
}

export function cerebrasPublicModelsListUrl(baseUrl: string): string {
  const normalized = baseUrl.replace(/\/+$/u, "");
  const authenticatedUrl = new URL(`${normalized}/models`);
  authenticatedUrl.pathname = authenticatedUrl.pathname.replace(
    /(?:\/v1)?\/models$/u,
    "/public/v1/models",
  );
  return authenticatedUrl.toString();
}

export function parseCerebrasCatalogPayload(payload: unknown): ModelProfile[] {
  const byId = new Map<string, ModelProfile>();
  for (const record of modelRecords(payload)) {
    const id = optionalString(record.id);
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
  for (const record of modelRecords(payload)) {
    const id = optionalString(record.id);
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

    const displayName = optionalString(record.name);
    const description = optionalString(record.description);
    const contextLength = optionalPositiveInteger(limits?.max_context_length);
    const outputLimit = optionalPositiveInteger(limits?.max_completion_tokens);
    const inputPerTokenUsd = optionalString(pricingRecord?.prompt);
    const outputPerTokenUsd = optionalString(pricingRecord?.completion);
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

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Cerebras API key is not configured.",
      });
    }
    return key;
  };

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

  async function fetchJson(
    url: string,
    apiKey: string | undefined,
    signal: AbortSignal,
  ): Promise<unknown> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (apiKey !== undefined) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    let response: Response;
    try {
      response = await ctx.fetch(url, { method: "GET", headers, signal });
    } catch (error) {
      throw new ProviderContractError(
        {
          kind: signal.aborted ? "aborted" : "network",
          retryable: !signal.aborted,
          message: `Failed to reach Cerebras models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `Cerebras models request failed with HTTP ${response.status}.`,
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
        } catch {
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
