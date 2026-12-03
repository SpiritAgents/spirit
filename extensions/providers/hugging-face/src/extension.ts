import { createHuggingFace } from "@ai-sdk/huggingface";

import {
  ProviderContractError,
  type JsonObject,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import {
  DEFAULT_HUGGING_FACE_HUB_BASE_URL,
  fetchHuggingFaceRouterModelsPayload,
  listHuggingFaceCatalog,
  parseHuggingFaceRouterCatalogPayload,
} from "./catalog.js";
import { DEFAULT_HUGGING_FACE_BASE_URL, migrateLegacyHuggingFaceConfig } from "./migrate.js";
import { createHuggingFaceImageCapability, createHuggingFaceVideoCapability } from "./media.js";

export const HUGGING_FACE_PROVIDER_ID = "hugging-face";

export { parseHuggingFaceRouterCatalogPayload };

export interface HuggingFaceProviderConfig {
  baseUrl: string;
  hubBaseUrl?: string;
  inferenceProvider?: string;
}

export function readHuggingFaceProviderConfig(config: JsonObject): HuggingFaceProviderConfig {
  const rawBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  const baseUrl = (rawBaseUrl || DEFAULT_HUGGING_FACE_BASE_URL).replace(/\/+$/u, "");
  const explicitHub =
    typeof config.hubBaseUrl === "string" && config.hubBaseUrl.trim().length > 0
      ? config.hubBaseUrl.trim().replace(/\/+$/u, "")
      : undefined;
  const hubBaseUrl =
    explicitHub ??
    (baseUrl === DEFAULT_HUGGING_FACE_BASE_URL ? DEFAULT_HUGGING_FACE_HUB_BASE_URL : undefined);
  const inferenceProvider =
    typeof config.inferenceProvider === "string" && config.inferenceProvider.trim().length > 0
      ? config.inferenceProvider.trim()
      : undefined;

  return {
    baseUrl,
    ...(hubBaseUrl ? { hubBaseUrl } : {}),
    ...(inferenceProvider ? { inferenceProvider } : {}),
  };
}

function createHuggingFaceInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readHuggingFaceProviderConfig(ctx.config);

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Hugging Face access token is not configured.",
      });
    }
    return key;
  };

  const responses = createResponsesPreset(ctx, {
    baseUrl: parsed.baseUrl,
    apiKey: requireApiKey,
    storedState: false,
    reasoningSummary: "auto",
    createModel: ({ modelName, apiKey, fetch }) => {
      const client = createHuggingFace({
        baseURL: parsed.baseUrl,
        ...(apiKey !== undefined ? { apiKey } : {}),
        fetch,
      });
      return client.responses(modelName);
    },
    buildProviderOptions: (request) => {
      if (request.purpose === "code-completion" || request.knobs.effort === undefined) {
        return undefined;
      }
      return {
        huggingface: {
          reasoningEffort: request.knobs.effort,
        },
      };
    },
  });

  const imageGeneration = createHuggingFaceImageCapability(ctx, {
    requireApiKey,
    ...(parsed.inferenceProvider ? { inferenceProvider: parsed.inferenceProvider } : {}),
  });

  const videoGeneration = createHuggingFaceVideoCapability(ctx, {
    requireApiKey,
    ...(parsed.inferenceProvider ? { inferenceProvider: parsed.inferenceProvider } : {}),
  });

  return {
    chat: responses.chat,
    jsonSchema: responses.jsonSchema,
    imageGeneration,
    videoGeneration,
    catalog: {
      async list(signal) {
        const apiKey = await requireApiKey();
        return listHuggingFaceCatalog({
          baseUrl: parsed.baseUrl,
          ...(parsed.hubBaseUrl ? { hubBaseUrl: parsed.hubBaseUrl } : {}),
          apiKey,
          fetch: ctx.fetch,
          signal,
        });
      },
    },
    describeModel(name: string) {
      return describeModelFromKnowledge(name);
    },
    async testConnection(signal: AbortSignal): Promise<void> {
      const apiKey = await requireApiKey();
      await fetchHuggingFaceRouterModelsPayload({
        baseUrl: parsed.baseUrl,
        apiKey,
        fetch: ctx.fetch,
        signal,
      });
    },
  };
}

export const huggingFaceProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createHuggingFaceInstance(ctx);
  },
  migrateLegacyConfig(input) {
    return migrateLegacyHuggingFaceConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [HUGGING_FACE_PROVIDER_ID]: huggingFaceProvider,
    },
  };
}
