import { bindImageGeneration } from "@spiritagent/image-generate/provider";
import { bindVideoGeneration } from "@spiritagent/video-generate/provider";
import { createHuggingFace } from "@ai-sdk/huggingface";

import {
  type JsonObject,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import {
  readBaseUrl,
  readNonEmptyString,
  requireCredential,
  stripTrailingSlashes,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import {
  DEFAULT_HUGGING_FACE_HUB_BASE_URL,
  fetchHuggingFaceRouterModelsPayload,
  listHuggingFaceCatalog,
} from "./catalog.js";
import { createHuggingFaceImageCapability, createHuggingFaceVideoCapability } from "./media.js";

export const HUGGING_FACE_PROVIDER_ID = "hugging-face";
export const DEFAULT_HUGGING_FACE_BASE_URL = "https://router.huggingface.co/v1";

export interface HuggingFaceProviderConfig {
  baseUrl: string;
  hubBaseUrl?: string;
  inferenceProvider?: string;
}

export function readHuggingFaceProviderConfig(config: JsonObject): HuggingFaceProviderConfig {
  const baseUrl = readBaseUrl(config, DEFAULT_HUGGING_FACE_BASE_URL);
  const rawHub = readNonEmptyString(config.hubBaseUrl);
  const explicitHub = rawHub ? stripTrailingSlashes(rawHub) : undefined;
  const hubBaseUrl =
    explicitHub ??
    (baseUrl === DEFAULT_HUGGING_FACE_BASE_URL ? DEFAULT_HUGGING_FACE_HUB_BASE_URL : undefined);
  const inferenceProvider = readNonEmptyString(config.inferenceProvider);

  return {
    baseUrl,
    ...(hubBaseUrl ? { hubBaseUrl } : {}),
    ...(inferenceProvider ? { inferenceProvider } : {}),
  };
}

function createHuggingFaceInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readHuggingFaceProviderConfig(ctx.config);

  const requireApiKey = () =>
    requireCredential(ctx, "apiKey", "Hugging Face access token is not configured.");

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
      if (request.knobs.effort === undefined) {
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
    modelCapabilities: {
      imageGeneration: bindImageGeneration(imageGeneration),
      videoGeneration: bindVideoGeneration(videoGeneration),
    },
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
};

export function activate() {
  return {
    providers: {
      [HUGGING_FACE_PROVIDER_ID]: huggingFaceProvider,
    },
  };
}
