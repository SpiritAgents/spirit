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
import { createMessagesPreset } from "@spiritagent/provider/presets/messages";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import {
  DEFAULT_XIAOMI_ANTHROPIC_BASE_URL,
  DEFAULT_XIAOMI_OPENAI_BASE_URL,
  defaultXiaomiBaseUrl,
  migrateLegacyXiaomiConfig,
  type XiaomiProtocol,
} from "./migrate.js";

export const XIAOMI_PROVIDER_ID = "xiaomi";

/** Xiaomi MiMo upstream `/models` returns no modality fields; multimodal models use a maintained allowlist. */
const XIAOMI_MULTIMODAL_MODEL_IDS = new Set(["mimo-v2.5", "mimo-v2-omni"]);

export interface XiaomiProviderConfig {
  protocol: XiaomiProtocol;
  baseUrl: string;
}

export function readXiaomiProviderConfig(config: JsonObject): XiaomiProviderConfig {
  const rawProtocol = config.protocol;
  const protocol: XiaomiProtocol =
    rawProtocol === "messages" ||
    rawProtocol === "responses" ||
    rawProtocol === "chat-completions"
      ? rawProtocol
      : "chat-completions";
  const rawBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  const baseUrl = (rawBaseUrl || defaultXiaomiBaseUrl(protocol)).replace(/\/+$/u, "");
  return { protocol, baseUrl };
}

function resolveXiaomiListingBaseUrl(baseUrl: string): string {
  if (baseUrl === DEFAULT_XIAOMI_ANTHROPIC_BASE_URL) {
    return DEFAULT_XIAOMI_OPENAI_BASE_URL;
  }
  return baseUrl;
}

export function parseXiaomiCatalogPayload(payload: unknown): ModelProfile[] {
  if (typeof payload !== "object" || payload === null) {
    return [];
  }
  const raw = (payload as { data?: unknown }).data;
  if (!Array.isArray(raw)) {
    return [];
  }

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const rawId = (item as { id?: unknown }).id;
    if (typeof rawId !== "string") {
      continue;
    }
    const id = rawId.trim();
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);

    const capabilities: ModelCapability[] = ["languageModel"];
    if (XIAOMI_MULTIMODAL_MODEL_IDS.has(id)) {
      capabilities.push("image", "video");
    }

    const known = describeModelFromKnowledge(id, capabilities);
    const mergedCapabilities = known
      ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
      : capabilities;

    profiles.push({
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      capabilities: mergedCapabilities,
    });
  }

  return profiles;
}

function createXiaomiInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readXiaomiProviderConfig(ctx.config);
  const listingBaseUrl = resolveXiaomiListingBaseUrl(parsed.baseUrl);

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Xiaomi MiMo API key is not configured.",
      });
    }
    return key;
  };

  const facets =
    parsed.protocol === "messages"
      ? createMessagesPreset(ctx, {
          baseUrl: parsed.baseUrl,
          apiKey: requireApiKey,
        })
      : parsed.protocol === "responses"
        ? createResponsesPreset(ctx, {
            baseUrl: parsed.baseUrl,
            apiKey: requireApiKey,
            storedState: false,
            reasoningSummary: "auto",
          })
        : createChatCompletionsPreset(ctx, {
            name: "xiaomi",
            baseUrl: parsed.baseUrl,
            apiKey: requireApiKey,
            includeUsage: true,
          });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    let response: Response;
    try {
      response = await ctx.fetch(`${listingBaseUrl}/models`, {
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
          message: `Failed to reach Xiaomi models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `Xiaomi models request failed with HTTP ${response.status}.`,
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
        return parseXiaomiCatalogPayload(payload);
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

export const xiaomiProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createXiaomiInstance(ctx);
  },
  migrateLegacyConfig(input) {
    return migrateLegacyXiaomiConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [XIAOMI_PROVIDER_ID]: xiaomiProvider,
    },
  };
}
