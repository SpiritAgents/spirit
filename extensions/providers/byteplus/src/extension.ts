import {
  classifyHttpStatus,
  isJsonObject,
  ProviderContractError,
  type JsonObject,
  type JsonValue,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";
import { createOpenAiImagesPreset } from "@spiritagent/provider/presets/openai-images";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import { parseArkCatalogPayload } from "./ark-catalog.js";
import { createArkVideoCapability } from "./ark-video.js";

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
  const rawBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  const baseUrl = (rawBaseUrl || DEFAULT_BYTEPLUS_BASE_URL).replace(/\/+$/u, "");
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
        if (typeof item.status === "string" && item.status.trim().length > 0) return item;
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

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "BytePlus API key is not configured.",
      });
    }
    return key;
  };

  const facets =
    parsed.protocol === "responses"
      ? createResponsesPreset(ctx, {
          baseUrl: parsed.baseUrl,
          apiKey: requireApiKey,
          storedState: true,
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
    let response: Response;
    try {
      response = await ctx.fetch(`${parsed.baseUrl}/models`, {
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
          message: `Failed to reach BytePlus models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `BytePlus models request failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    }
    return response.json();
  }

  return {
    chat: facets.chat,
    jsonSchema: facets.jsonSchema,
    imageGeneration,
    videoGeneration,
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
