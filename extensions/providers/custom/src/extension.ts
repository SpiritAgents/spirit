import {
  classifyHttpStatus,
  ProviderContractError,
  type JsonObject,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createMessagesPreset } from "@spiritagent/provider/presets/messages";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import { migrateLegacyCustomConfig, type CustomProtocol } from "./migrate.js";

export const CUSTOM_PROVIDER_ID = "custom";
const ANTHROPIC_API_VERSION = "2023-06-01";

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
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ProviderContractError({
      kind: "invalid-request",
      retryable: false,
      message: "Custom headers JSON must be an object mapping header names to strings.",
    });
  }
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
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

  const baseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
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
    baseUrl: baseUrl.replace(/\/+$/u, ""),
    ...(headers ? { headers } : {}),
  };
}

function createCustomInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readCustomProviderConfig(ctx.config);
  const resolveApiKey = async (): Promise<string | undefined> => {
    const raw = await ctx.credentials.get("apiKey");
    const trimmed = raw?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  };

  const presetOptions = {
    baseUrl: parsed.baseUrl,
    apiKey: resolveApiKey,
    ...(parsed.headers ? { headers: parsed.headers } : {}),
  };

  const facets =
    parsed.protocol === "responses"
      ? createResponsesPreset(ctx, { ...presetOptions, storedState: false })
      : parsed.protocol === "messages"
        ? createMessagesPreset(ctx, presetOptions)
        : createChatCompletionsPreset(ctx, presetOptions);

  return {
    chat: facets.chat,
    jsonSchema: facets.jsonSchema,
    describeModel(name: string) {
      return describeModelFromKnowledge(name);
    },
    async testConnection(signal: AbortSignal): Promise<void> {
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

      let response: Response;
      try {
        response = await ctx.fetch(`${parsed.baseUrl}/models`, {
          method: "GET",
          headers,
          signal,
        });
      } catch (error) {
        throw new ProviderContractError(
          {
            kind: signal.aborted ? "aborted" : "network",
            retryable: !signal.aborted,
            message: `Failed to reach ${parsed.baseUrl}: ${error instanceof Error ? error.message : String(error)}`,
          },
          { cause: error },
        );
      }

      // Many custom proxies do not expose GET /models (404/405); accept reachability unless auth/server fails.
      if (response.ok || response.status === 404 || response.status === 405) {
        return;
      }
      const body = await response.text().catch(() => "");
      const { kind, retryable } = classifyHttpStatus(response.status);
      throw new ProviderContractError({
        kind,
        retryable,
        message: body.trim() || `Connection test failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    },
  };
}

export const customProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createCustomInstance(ctx);
  },
  migrateLegacyConfig(input) {
    return migrateLegacyCustomConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [CUSTOM_PROVIDER_ID]: customProvider,
    },
  };
}
