import { bindImageGeneration } from "@spiritagent/image-generate/provider";
import { bindVideoGeneration } from "@spiritagent/video-generate/provider";
import {
  isJsonObject,
  type JsonObject,
  type JsonValue,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import {
  fetchProviderJson,
  readBaseUrl,
  readNonEmptyString,
  requireCredential,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import {
  createArkVideoCapability,
  parseArkCatalogPayload,
} from "@spiritagent/provider-volcengine/ark";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";
import { createOpenAiImagesPreset } from "@spiritagent/provider-openai/images";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

export const BYTEPLUS_PROVIDER_ID = "byteplus";
export const DEFAULT_BYTEPLUS_BASE_URL = "https://ark.ap-southeast.bytepluses.com/api/v3";

export type BytePlusProtocol = "chat-completions" | "responses";

export { parseArkCatalogPayload };

export interface BytePlusProviderConfig {
  protocol: BytePlusProtocol;
  baseUrl: string;
}

export function readBytePlusProviderConfig(config: JsonObject): BytePlusProviderConfig {
  const protocol: BytePlusProtocol =
    config.protocol === "responses" ? "responses" : "chat-completions";
  const baseUrl = readBaseUrl(config, DEFAULT_BYTEPLUS_BASE_URL);
  return { protocol, baseUrl };
}

/**
 * Ark Responses requires replayed `input` items to carry a `status`; fill missing statuses with
 * `"completed"` while preserving existing ones.
 */
function createDefaultInputItemStatusFetch(
  baseFetch: typeof globalThis.fetch,
): typeof globalThis.fetch {
  return async (input, init) => {
    if (typeof init?.body !== "string") {
      return baseFetch(input, init);
    }
    try {
      const body = JSON.parse(init.body) as JsonValue;
      if (!isJsonObject(body) || !Array.isArray(body.input)) {
        return baseFetch(input, init);
      }
      const nextInput = body.input.map((item) => {
        if (!isJsonObject(item)) return item;
        if (readNonEmptyString(item.status) !== undefined) return item;
        return { ...item, status: "completed" };
      });
      return baseFetch(input, { ...init, body: JSON.stringify({ ...body, input: nextInput }) });
    } catch {
      return baseFetch(input, init);
    }
  };
}

function createBytePlusInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readBytePlusProviderConfig(ctx.config);

  const requireApiKey = (): Promise<string> =>
    requireCredential(ctx, "apiKey", "BytePlus API key is not configured.");

  const facets =
    parsed.protocol === "responses"
      ? createResponsesPreset(ctx, {
          baseUrl: parsed.baseUrl,
          apiKey: requireApiKey,
          storedState: false,
          fetch: createDefaultInputItemStatusFetch(ctx.fetch),
        })
      : createChatCompletionsPreset(ctx, {
          name: "byteplus",
          baseUrl: parsed.baseUrl,
          apiKey: requireApiKey,
          includeUsage: true,
        });

  const imageGeneration = createOpenAiImagesPreset(ctx, {
    baseUrl: parsed.baseUrl,
    apiKey: requireApiKey,
  });

  const videoGeneration = createArkVideoCapability(ctx, {
    baseUrl: parsed.baseUrl,
    requireApiKey,
  });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: `${parsed.baseUrl}/models`,
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
      label: "BytePlus models request",
    });
  }

  return {
    chat: facets.chat,
    jsonSchema: facets.jsonSchema,
    modelCapabilities: {
      imageGeneration: bindImageGeneration(imageGeneration),
      videoGeneration: bindVideoGeneration(videoGeneration),
    },
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseArkCatalogPayload(payload);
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

export const byteplusProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createBytePlusInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [BYTEPLUS_PROVIDER_ID]: byteplusProvider,
    },
  };
}
