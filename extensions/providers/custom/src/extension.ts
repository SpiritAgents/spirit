import { bindImageGeneration } from "@spiritagent/image-generate/provider";
import { createOpenAiImagesPreset } from "@spiritagent/provider-openai/images";
import { bindVideoGeneration } from "@spiritagent/video-generate/provider";
import {
  ProviderContractError,
  type JsonObject,
  type ProviderModelSuggestion,
  type ModelListingMetadata,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { asRecord, readNonEmptyString, stripTrailingSlashes } from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createMessagesPreset } from "@spiritagent/provider/presets/messages";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import { createVideoGeneration } from "./video.js";

export const CUSTOM_PROVIDER_ID = "custom";
export type CustomProtocol = "chat-completions" | "responses" | "messages";
const ANTHROPIC_API_VERSION = "2023-06-01";
const MODEL_DISCOVERY_TIMEOUT_MS = 5_000;

export interface CustomProviderConfig {
  protocol: CustomProtocol;
  baseUrl: string;
  headers?: Record<string, string>;
}

export function parseCustomHeadersJson(raw: unknown): Record<string, string> | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw !== "string") {
    throw new ProviderContractError({
      kind: "invalid-request",
      retryable: false,
      message: "Custom headers must be a JSON string.",
    });
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    throw new ProviderContractError(
      {
        kind: "invalid-request",
        retryable: false,
        message: "Custom headers must be valid JSON.",
      },
      { cause: error },
    );
  }
  const record = asRecord(parsed);
  if (!record) {
    throw new ProviderContractError({
      kind: "invalid-request",
      retryable: false,
      message: "Custom headers JSON must be an object mapping header names to strings.",
    });
  }
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(record)) {
    if (typeof value !== "string") {
      throw new ProviderContractError({
        kind: "invalid-request",
        retryable: false,
        message: `Custom header "${key}" must have a string value.`,
      });
    }
    const name = key.trim();
    if (name.length > 0) {
      headers[name] = value;
    }
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

export function readCustomProviderConfig(config: JsonObject): CustomProviderConfig {
  const rawProtocol = config.protocol;
  const protocol: CustomProtocol =
    rawProtocol === "chat-completions" || rawProtocol === "responses" || rawProtocol === "messages"
      ? rawProtocol
      : "chat-completions";

  const baseUrl = readNonEmptyString(config.baseUrl);
  if (!baseUrl) {
    throw new ProviderContractError({
      kind: "invalid-request",
      retryable: false,
      message: "Base URL is required.",
    });
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseUrl);
  } catch (error) {
    throw new ProviderContractError(
      {
        kind: "invalid-request",
        retryable: false,
        message: "Base URL must be a valid HTTP or HTTPS URL.",
      },
      { cause: error },
    );
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new ProviderContractError({
      kind: "invalid-request",
      retryable: false,
      message: "Base URL must use the http or https protocol.",
    });
  }

  const headers = parseCustomHeadersJson(config.headersJson);
  return {
    protocol,
    baseUrl: stripTrailingSlashes(baseUrl),
    ...(headers ? { headers } : {}),
  };
}

function readModelSuggestions(payload: unknown): ProviderModelSuggestion[] {
  const list = asRecord(payload);
  if (!Array.isArray(list?.data) || (list.object !== undefined && list.object !== "list"))
    return [];

  const seen = new Set<string>();
  const suggestions: ProviderModelSuggestion[] = [];
  for (const item of list.data) {
    const model = asRecord(item);
    if (!model || (model.object !== undefined && model.object !== "model")) continue;
    const name = readNonEmptyString(model.id);
    if (!name || seen.has(name)) continue;
    seen.add(name);

    const metadata: ModelListingMetadata = {};
    if (model.object === "model") metadata.object = model.object;
    if (
      typeof model.created === "number" &&
      Number.isSafeInteger(model.created) &&
      model.created >= 0
    ) {
      metadata.createdAtUnixSeconds = model.created;
    }
    const owner = readNonEmptyString(model.owned_by);
    if (owner) metadata.ownedBy = owner;
    suggestions.push({ name, ...(Object.keys(metadata).length ? { metadata } : {}) });
  }
  return suggestions;
}

function createCustomInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readCustomProviderConfig(ctx.config);
  const resolveApiKey = async (): Promise<string | undefined> =>
    readNonEmptyString(await ctx.credentials.get("apiKey"));

  const presetOptions = {
    baseUrl: parsed.baseUrl,
    apiKey: resolveApiKey,
    ...(parsed.headers ? { headers: parsed.headers } : {}),
  };

  // Both SDKs fall back to process credentials for undefined keys. Pass an explicit
  // empty key for anonymous endpoints and remove only the resulting placeholders.
  const customHeaders = new Set(Object.keys(parsed.headers ?? {}).map((key) => key.toLowerCase()));
  const sdkOptions = {
    ...presetOptions,
    apiKey: async () => (await resolveApiKey()) ?? "",
    fetch(input: Parameters<typeof fetch>[0], init?: RequestInit) {
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      if (!customHeaders.has("authorization") && headers.get("authorization") === "Bearer") {
        headers.delete("authorization");
      }
      if (!customHeaders.has("x-api-key") && headers.get("x-api-key") === "") {
        headers.delete("x-api-key");
      }
      return ctx.fetch(input, { ...init, headers });
    },
  };

  const presets = {
    "chat-completions": createChatCompletionsPreset(ctx, presetOptions),
    responses: createResponsesPreset(ctx, {
      ...sdkOptions,
      storedState: false,
      buildFetch({ knobs: { effort } }, baseFetch) {
        if (effort === undefined) return baseFetch;
        // The SDK can discard explicit efforts based on a model ID prefix that
        // does not describe the capabilities of the custom endpoint.
        return (input, init) => {
          if (typeof init?.body !== "string") return baseFetch(input, init);
          const body = asRecord(JSON.parse(init.body));
          const reasoning = asRecord(body?.reasoning);
          if (!body || reasoning?.effort !== undefined) return baseFetch(input, init);
          body.reasoning = { ...reasoning, effort };
          return baseFetch(input, { ...init, body: JSON.stringify(body) });
        };
      },
    }),
    messages: createMessagesPreset(ctx, sdkOptions),
  };

  function presetFor(protocol: string = parsed.protocol) {
    if (protocol === "chat-completions" || protocol === "responses" || protocol === "messages") {
      return presets[protocol];
    }
    throw new ProviderContractError({
      kind: "invalid-request",
      retryable: false,
      message: "Unsupported model protocol.",
    });
  }

  return {
    modelCapabilities: {
      imageGeneration: bindImageGeneration(createOpenAiImagesPreset(ctx, presetOptions)),
      videoGeneration: bindVideoGeneration(createVideoGeneration(ctx, presetOptions)),
    },
    chat: {
      streamTurn(request) {
        return presetFor(request.model.protocol).chat.streamTurn(request);
      },
    },
    jsonSchema: {
      generate(request) {
        return presetFor(request.model.protocol).jsonSchema.generate(request);
      },
    },
    describeModel(name, protocol) {
      const profile = describeModelFromKnowledge(name);
      // An explicit protocol takes its controls from the manual row, even for known IDs.
      if (profile && protocol !== undefined) {
        delete profile.thinking;
        delete profile.effort;
      }
      return profile;
    },
    async testConnection(signal) {
      const apiKey = await resolveApiKey();
      const headers: Record<string, string> = {
        Accept: "application/json",
        ...parsed.headers,
      };
      if (parsed.protocol === "messages") {
        headers["anthropic-version"] = headers["anthropic-version"] ?? ANTHROPIC_API_VERSION;
        if (apiKey) {
          headers["x-api-key"] = apiKey;
        }
      } else if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      }

      // Listing is optional even when the endpoint supports inference.
      const probe = AbortSignal.any([signal, AbortSignal.timeout(MODEL_DISCOVERY_TIMEOUT_MS)]);
      try {
        const response = await ctx.fetch(`${parsed.baseUrl}/models`, {
          method: "GET",
          headers,
          signal: probe,
          redirect: "error",
        });
        if (!response.ok) {
          await response.body?.cancel();
          return;
        }
        const suggestedModels = readModelSuggestions(await response.json());
        if (suggestedModels.length) return { suggestedModels };
      } catch {
        signal.throwIfAborted();
      }
    },
  };
}

export const customProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createCustomInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [CUSTOM_PROVIDER_ID]: customProvider,
    },
  };
}
