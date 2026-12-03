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

import {
  CLOUDFLARE_GATEWAY_ID_HEADER,
  cloudflareAiGatewayApiBaseFromAccountId,
  validateCloudflareAccountId,
  validateCloudflareGatewayId,
} from "./cloudflare-ai-gateway-resource.js";
import { migrateLegacyCloudflareGatewayConfig, type CloudflareGatewayProtocol } from "./migrate.js";

export const CLOUDFLARE_AI_GATEWAY_PROVIDER_ID = "cloudflare-ai-gateway";
const ANTHROPIC_API_VERSION = "2023-06-01";

export interface CloudflareGatewayProviderConfig {
  accountId: string;
  gatewayId?: string;
  protocol: CloudflareGatewayProtocol;
  baseUrl?: string;
}

export function readCloudflareGatewayConfig(config: JsonObject): CloudflareGatewayProviderConfig {
  const rawProtocol = config.protocol;
  const protocol: CloudflareGatewayProtocol =
    rawProtocol === "chat-completions" ||
    rawProtocol === "responses" ||
    rawProtocol === "messages"
      ? rawProtocol
      : "chat-completions";

  let accountId: string;
  try {
    accountId = validateCloudflareAccountId(
      typeof config.accountId === "string" ? config.accountId : "",
    );
  } catch (error) {
    throw new ProviderContractError(
      {
        kind: "invalid-request",
        retryable: false,
        message: error instanceof Error ? error.message : String(error),
      },
      { cause: error },
    );
  }

  let gatewayId: string | undefined;
  const rawGatewayId = typeof config.gatewayId === "string" ? config.gatewayId.trim() : "";
  if (rawGatewayId.length > 0) {
    try {
      gatewayId = validateCloudflareGatewayId(rawGatewayId);
    } catch (error) {
      throw new ProviderContractError(
        {
          kind: "invalid-request",
          retryable: false,
          message: error instanceof Error ? error.message : String(error),
        },
        { cause: error },
      );
    }
  }

  const baseUrl =
    typeof config.baseUrl === "string" && config.baseUrl.trim().length > 0
      ? config.baseUrl.trim().replace(/\/+$/u, "")
      : undefined;

  return {
    accountId,
    ...(gatewayId ? { gatewayId } : {}),
    protocol,
    ...(baseUrl ? { baseUrl } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Forces `reasoning_effort` and `reasoning.effort` to `"none"` on Chat Completions requests that
 * also include function tools, matching Cloudflare AI Gateway REST endpoint rules.
 */
export function patchToolsRejectReasoningEffortBody(
  body: Record<string, unknown>,
): Record<string, unknown> {
  const tools = body.tools;
  if (!Array.isArray(tools) || !tools.some((t) => isRecord(t) && t.type === "function")) {
    return body;
  }

  const topLevelEffort = body.reasoning_effort;
  const reasoning = body.reasoning;
  const nestedEffort = isRecord(reasoning) ? reasoning.effort : undefined;
  const hasNonNoneEffort =
    (topLevelEffort !== undefined && topLevelEffort !== null && topLevelEffort !== "none") ||
    (nestedEffort !== undefined && nestedEffort !== null && nestedEffort !== "none");

  if (!hasNonNoneEffort) {
    return body;
  }

  const patched: Record<string, unknown> = {
    ...body,
    reasoning_effort: "none",
  };
  if (
    isRecord(reasoning) &&
    nestedEffort !== undefined &&
    nestedEffort !== null &&
    nestedEffort !== "none"
  ) {
    patched.reasoning = { ...reasoning, effort: "none" };
  }
  return patched;
}

function resolveRequestUrl(input: Parameters<typeof globalThis.fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function wrapCloudflareChatFetch(
  baseFetch: typeof globalThis.fetch,
  getGatewayAuthHeader: () => Promise<string | undefined>,
): typeof globalThis.fetch {
  return async (input, init) => {
    const cfAuth = await getGatewayAuthHeader();
    let nextInit = init;

    if (cfAuth) {
      const headers = new Headers(init?.headers);
      headers.set("cf-aig-authorization", cfAuth);
      nextInit = { ...nextInit, headers };
    }

    if (
      nextInit?.method?.toUpperCase() === "POST" &&
      resolveRequestUrl(input).includes("/chat/completions") &&
      typeof nextInit.body === "string"
    ) {
      try {
        const parsed = JSON.parse(nextInit.body) as unknown;
        if (isRecord(parsed)) {
          const patched = patchToolsRejectReasoningEffortBody(parsed);
          if (patched !== parsed) {
            nextInit = { ...nextInit, body: JSON.stringify(patched) };
          }
        }
      } catch {
        // Leave non-JSON bodies untouched.
      }
    }

    return baseFetch(input, nextInit);
  };
}

function wrapCloudflareAuthFetch(
  baseFetch: typeof globalThis.fetch,
  getGatewayAuthHeader: () => Promise<string | undefined>,
): typeof globalThis.fetch {
  return async (input, init) => {
    const cfAuth = await getGatewayAuthHeader();
    if (!cfAuth) {
      return baseFetch(input, init);
    }
    const headers = new Headers(init?.headers);
    headers.set("cf-aig-authorization", cfAuth);
    return baseFetch(input, { ...init, headers });
  };
}

function createCloudflareGatewayInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readCloudflareGatewayConfig(ctx.config);
  const baseUrl = parsed.baseUrl ?? cloudflareAiGatewayApiBaseFromAccountId(parsed.accountId);

  const resolveTokens = async (): Promise<{
    apiKey: string | undefined;
    providerToken: string | undefined;
  }> => {
    const [rawApiKey, rawProviderToken] = await Promise.all([
      ctx.credentials.get("apiKey"),
      ctx.credentials.get("providerToken"),
    ]);
    const apiKey = rawApiKey?.trim() || undefined;
    const providerToken = rawProviderToken?.trim() || undefined;
    return { apiKey, providerToken };
  };

  // When both tokens are configured, `apiKey` authenticates the Cloudflare gateway via
  // `cf-aig-authorization` and `providerToken` authenticates the upstream provider.
  // When only one token is present, pass it as the standard Authorization / x-api-key credential.
  const resolvePrimaryApiKey = async (): Promise<string | undefined> => {
    const { apiKey, providerToken } = await resolveTokens();
    return providerToken ?? apiKey;
  };

  const resolveGatewayAuthHeader = async (): Promise<string | undefined> => {
    const { apiKey, providerToken } = await resolveTokens();
    if (apiKey && providerToken) {
      return `Bearer ${apiKey}`;
    }
    return undefined;
  };

  const staticHeaders: Record<string, string> | undefined = parsed.gatewayId
    ? { [CLOUDFLARE_GATEWAY_ID_HEADER]: parsed.gatewayId }
    : undefined;

  const facets =
    parsed.protocol === "responses"
      ? createResponsesPreset(ctx, {
          baseUrl,
          apiKey: resolvePrimaryApiKey,
          ...(staticHeaders ? { headers: staticHeaders } : {}),
          storedState: false,
          reasoningSummary: "auto",
          fetch: wrapCloudflareAuthFetch(ctx.fetch, resolveGatewayAuthHeader),
        })
      : parsed.protocol === "messages"
        ? createMessagesPreset(ctx, {
            baseUrl,
            apiKey: resolvePrimaryApiKey,
            ...(staticHeaders ? { headers: staticHeaders } : {}),
            fetch: wrapCloudflareAuthFetch(ctx.fetch, resolveGatewayAuthHeader),
          })
        : createChatCompletionsPreset(ctx, {
            baseUrl,
            apiKey: resolvePrimaryApiKey,
            ...(staticHeaders ? { headers: staticHeaders } : {}),
            fetch: wrapCloudflareChatFetch(ctx.fetch, resolveGatewayAuthHeader),
          });

  return {
    chat: facets.chat,
    jsonSchema: facets.jsonSchema,
    describeModel(name: string) {
      return describeModelFromKnowledge(name);
    },
    async testConnection(signal: AbortSignal): Promise<void> {
      const primaryKey = await resolvePrimaryApiKey();
      const gatewayAuth = await resolveGatewayAuthHeader();
      const headers: Record<string, string> = {
        Accept: "application/json",
        ...staticHeaders,
      };
      if (gatewayAuth) {
        headers["cf-aig-authorization"] = gatewayAuth;
      }
      if (parsed.protocol === "messages") {
        headers["anthropic-version"] = ANTHROPIC_API_VERSION;
        if (primaryKey) {
          headers["x-api-key"] = primaryKey;
        }
      } else if (primaryKey) {
        headers.Authorization = `Bearer ${primaryKey}`;
      }

      let response: Response;
      try {
        response = await ctx.fetch(`${baseUrl}/models`, {
          method: "GET",
          headers,
          signal,
        });
      } catch (error) {
        throw new ProviderContractError(
          {
            kind: signal.aborted ? "aborted" : "network",
            retryable: !signal.aborted,
            message: `Failed to reach Cloudflare AI Gateway: ${error instanceof Error ? error.message : String(error)}`,
          },
          { cause: error },
        );
      }

      if (response.ok || response.status === 404 || response.status === 405) {
        return;
      }
      const body = await response.text().catch(() => "");
      const { kind, retryable } = classifyHttpStatus(response.status);
      throw new ProviderContractError({
        kind,
        retryable,
        message:
          body.trim() ||
          `Cloudflare AI Gateway connection test failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    },
  };
}

export const cloudflareAiGatewayProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createCloudflareGatewayInstance(ctx);
  },
  migrateLegacyConfig(input) {
    return migrateLegacyCloudflareGatewayConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [CLOUDFLARE_AI_GATEWAY_PROVIDER_ID]: cloudflareAiGatewayProvider,
    },
  };
}
