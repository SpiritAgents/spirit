import {
  isJsonObject,
  ProviderContractError,
  type JsonObject,
  type JsonValue,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createMessagesPreset } from "@spiritagent/provider/presets/messages";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

import { fetchMeituanJson, listMeituanCatalog, parseMeituanModelDetailPayload } from "./catalog.js";
import {
  DEFAULT_MEITUAN_ANTHROPIC_BASE_URL,
  DEFAULT_MEITUAN_OPENAI_BASE_URL,
  defaultMeituanBaseUrl,
  migrateLegacyMeituanConfig,
  type MeituanProtocol,
} from "./migrate.js";

export const MEITUAN_PROVIDER_ID = "meituan";

export { parseMeituanModelDetailPayload };

export interface MeituanProviderConfig {
  protocol: MeituanProtocol;
  baseUrl: string;
}

export function readMeituanProviderConfig(config: JsonObject): MeituanProviderConfig {
  const protocol: MeituanProtocol = config.protocol === "messages" ? "anthropic" : "chat-completions";
  const rawBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  const baseUrl = (rawBaseUrl || defaultMeituanBaseUrl(protocol)).replace(/\/+$/u, "");
  return { protocol, baseUrl };
}

function resolveMeituanListingBaseUrl(baseUrl: string): string {
  if (baseUrl === DEFAULT_MEITUAN_ANTHROPIC_BASE_URL) {
    return DEFAULT_MEITUAN_OPENAI_BASE_URL;
  }
  return baseUrl;
}

function wrapThinkingBodyFetch(
  baseFetch: typeof globalThis.fetch,
  thinkingType: "enabled" | "disabled",
): typeof globalThis.fetch {
  return async (input, init) => {
    if (typeof init?.body !== "string") {
      return baseFetch(input, init);
    }
    try {
      const parsed = JSON.parse(init.body) as JsonValue;
      if (!isJsonObject(parsed)) {
        return baseFetch(input, init);
      }
      const patched: JsonObject = {
        ...parsed,
        thinking: { type: thinkingType },
      };
      return baseFetch(input, { ...init, body: JSON.stringify(patched) });
    } catch {
      return baseFetch(input, init);
    }
  };
}

function createMeituanInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readMeituanProviderConfig(ctx.config);
  const listingBaseUrl = resolveMeituanListingBaseUrl(parsed.baseUrl);

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Meituan LongCat API key is not configured.",
      });
    }
    return key;
  };

  const baseAnthropicPreset =
    parsed.protocol === "messages"
      ? createMessagesPreset(ctx, {
          baseUrl: parsed.baseUrl,
          apiKey: requireApiKey,
        })
      : undefined;

  const baseChatPreset =
    parsed.protocol === "chat-completions"
      ? createChatCompletionsPreset(ctx, {
          name: "meituan",
          baseUrl: parsed.baseUrl,
          apiKey: requireApiKey,
          includeUsage: true,
        })
      : undefined;

  return {
    chat: {
      async *streamTurn(request) {
        if (baseAnthropicPreset) {
          yield* baseAnthropicPreset.chat.streamTurn(request);
          return;
        }
        const thinkingType: "enabled" | "disabled" | undefined =
          request.purpose === "code-completion"
            ? "disabled"
            : request.knobs.thinking === true
              ? "enabled"
              : request.knobs.thinking === false
                ? "disabled"
                : undefined;

        if (!thinkingType) {
          yield* baseChatPreset!.chat.streamTurn(request);
          return;
        }

        const thinkingPreset = createChatCompletionsPreset(ctx, {
          name: "meituan",
          baseUrl: parsed.baseUrl,
          apiKey: requireApiKey,
          includeUsage: true,
          fetch: wrapThinkingBodyFetch(ctx.fetch, thinkingType),
        });
        yield* thinkingPreset.chat.streamTurn(request);
      },
    },
    jsonSchema: baseAnthropicPreset ? baseAnthropicPreset.jsonSchema : baseChatPreset!.jsonSchema,
    catalog: {
      async list(signal) {
        const apiKey = await requireApiKey();
        return listMeituanCatalog({
          listingBaseUrl,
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
      await fetchMeituanJson({
        url: `${listingBaseUrl}/models`,
        apiKey,
        fetch: ctx.fetch,
        signal,
      });
    },
  };
}

export const meituanProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createMeituanInstance(ctx);
  },
  migrateLegacyConfig(input) {
    return migrateLegacyMeituanConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [MEITUAN_PROVIDER_ID]: meituanProvider,
    },
  };
}
