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
import { createArkVideoCapability, parseArkCatalogPayload } from "./ark.js";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";
import { createOpenAiImagesPreset } from "@spiritagent/provider-openai/images";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

export const VOLCENGINE_PROVIDER_ID = "volcengine";
export const DEFAULT_VOLCENGINE_BASE_URL = "https://ark.cn-beijing.volces.com/api/v3";

export type VolcengineProtocol = "chat-completions" | "responses";

export { parseArkCatalogPayload };

export interface VolcengineProviderConfig {
  protocol: VolcengineProtocol;
  baseUrl: string;
}

export function readVolcengineProviderConfig(config: JsonObject): VolcengineProviderConfig {
  const protocol: VolcengineProtocol =
    config.protocol === "responses" ? "responses" : "chat-completions";
  const baseUrl = readBaseUrl(config, DEFAULT_VOLCENGINE_BASE_URL);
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

function createVolcengineInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readVolcengineProviderConfig(ctx.config);

  const requireApiKey = (): Promise<string> =>
    requireCredential(ctx, "apiKey", "Volcengine Ark API key is not configured.");

  const facets =
    parsed.protocol === "responses"
      ? createResponsesPreset(ctx, {
          baseUrl: parsed.baseUrl,
          apiKey: requireApiKey,
          storedState: false,
          fetch: createDefaultInputItemStatusFetch(ctx.fetch),
        })
      : createChatCompletionsPreset(ctx, {
          name: "volcengine",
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
      label: "Volcengine models request",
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

export const volcengineProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createVolcengineInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [VOLCENGINE_PROVIDER_ID]: volcengineProvider,
    },
  };
}
