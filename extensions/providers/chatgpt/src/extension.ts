import { createOpenAI } from "@ai-sdk/openai";
import type { ToolSet } from "ai";

import {
  classifyHttpStatus,
  normalizeEffortToken,
  ProviderContractError,
  type EffortToken,
  type ModelCapability,
  type ModelProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import { migrateLegacyChatGptConfig } from "./migrate.js";
import {
  createChatGptCredentialManager,
  resolveChatGptOAuthEndpoints,
  runChatGptAuthorization,
} from "./oauth.js";

export const CHATGPT_PROVIDER_ID = "chatgpt";

function readPositiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : undefined;
}

function readEfforts(value: unknown): EffortToken[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const efforts: EffortToken[] = [];
  for (const item of value) {
    const raw =
      typeof item === "string"
        ? item
        : item && typeof item === "object"
          ? (item as { effort?: unknown }).effort
          : undefined;
    const token = normalizeEffortToken(raw);
    if (token && token !== "default" && !efforts.includes(token)) {
      efforts.push(token);
    }
  }
  return efforts.length > 0 ? efforts : undefined;
}

function readLowerStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items = value
    .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    .map((entry) => entry.trim().toLowerCase());
  return items.length > 0 ? items : undefined;
}

/**
 * Parses the Sign in with ChatGPT `GET /v1/models` catalog payload (`{ models: [...] }`),
 * filtering out items whose `visibility` is explicitly set to anything other than `"list"`,
 * preserving server ordering, and enriching with Spirit model knowledge. Falls back to standard
 * OpenAI `{ data: [{ id }] }` payloads.
 */
export function parseChatGptCatalogPayload(payload: unknown): ModelProfile[] {
  if (typeof payload !== "object" || payload === null) {
    return [];
  }
  const record = payload as Record<string, unknown>;

  if (!Array.isArray(record.models)) {
    const data = record.data;
    if (!Array.isArray(data)) {
      return [];
    }
    const seen = new Set<string>();
    const out: ModelProfile[] = [];
    for (const item of data) {
      if (typeof item !== "object" || item === null) continue;
      const rawId = (item as { id?: unknown }).id;
      if (typeof rawId !== "string" || !rawId.trim()) continue;
      const id = rawId.trim();
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(describeModelFromKnowledge(id) ?? { name: id, capabilities: ["languageModel"] });
    }
    return out;
  }

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];

  for (const raw of record.models) {
    if (typeof raw !== "object" || raw === null) {
      continue;
    }
    const item = raw as Record<string, unknown>;
    const visibility = typeof item.visibility === "string" ? item.visibility.trim() : undefined;
    if (visibility !== undefined && visibility !== "list") {
      continue;
    }
    const slug =
      typeof item.slug === "string" && item.slug.trim()
        ? item.slug.trim()
        : typeof item.id === "string" && item.id.trim()
          ? item.id.trim()
          : undefined;
    if (!slug || seen.has(slug)) {
      continue;
    }
    seen.add(slug);

    const displayName =
      typeof item.display_name === "string" && item.display_name.trim()
        ? item.display_name.trim()
        : undefined;
    const description =
      typeof item.description === "string" && item.description.trim()
        ? item.description.trim()
        : undefined;
    const contextLength =
      readPositiveInt(item.context_window) ?? readPositiveInt(item.context_length);
    const outputLimit =
      readPositiveInt(item.max_output_tokens) ?? readPositiveInt(item.output_limit);
    const inputModalities = readLowerStringArray(item.input_modalities);
    const supportedEfforts = readEfforts(item.supported_reasoning_levels);
    const defaultEffort = normalizeEffortToken(item.default_reasoning_level);

    const known = describeModelFromKnowledge(slug);

    const capabilities: ModelCapability[] = ["languageModel"];
    if (inputModalities?.includes("image") || known?.capabilities.includes("image")) {
      capabilities.push("image");
    }
    if (inputModalities?.includes("audio") || known?.capabilities.includes("audio")) {
      capabilities.push("audio");
    }
    if (inputModalities?.includes("video") || known?.capabilities.includes("video")) {
      capabilities.push("video");
    }

    const effortValues = supportedEfforts ?? known?.effort?.values;
    const mergedDefaultEffort =
      defaultEffort && defaultEffort !== "default" ? defaultEffort : known?.effort?.default;

    const profile: ModelProfile = {
      ...(known ?? { name: slug, capabilities }),
      name: slug,
      ...(displayName ? { displayName } : {}),
      ...(description ? { description } : {}),
      capabilities: [...new Set<ModelCapability>(capabilities)],
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(outputLimit !== undefined ? { outputLimit } : {}),
      ...(effortValues && effortValues.length > 0
        ? {
            effort: {
              values: effortValues,
              ...(mergedDefaultEffort ? { default: mergedDefaultEffort } : {}),
            },
          }
        : {}),
    };
    profiles.push(profile);
  }

  return profiles;
}

function createAuthRetryFetch(
  baseFetch: typeof globalThis.fetch,
  refreshAfterUnauthorized: (rejectedToken: string) => Promise<string>,
): typeof globalThis.fetch {
  return (async (
    input: Parameters<typeof globalThis.fetch>[0],
    init?: Parameters<typeof globalThis.fetch>[1],
  ): Promise<Response> => {
    const response = await baseFetch(input, init);
    if (response.status !== 401) {
      return response;
    }

    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    const authHeader = headers.get("authorization") ?? "";
    const match = /^Bearer\s+(.+)$/iu.exec(authHeader.trim());
    const rejectedToken = match?.[1]?.trim();
    if (!rejectedToken) {
      return response;
    }

    const refreshedToken = await refreshAfterUnauthorized(rejectedToken);
    if (!refreshedToken || refreshedToken === rejectedToken) {
      return response;
    }

    // Drain the rejected response body before retrying once with the rotated Bearer token.
    await response.body?.cancel().catch(() => undefined);
    headers.set("authorization", `Bearer ${refreshedToken}`);
    return baseFetch(input, { ...init, headers });
  }) as typeof globalThis.fetch;
}

function createChatGptInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const endpoints = resolveChatGptOAuthEndpoints();
  const baseUrl = endpoints.resource.replace(/\/+$/u, "");
  const webSearchEnabled =
    typeof ctx.config.webSearchEnabled === "boolean" ? ctx.config.webSearchEnabled : true;

  const credentialManager = createChatGptCredentialManager({
    instanceId: ctx.instanceId,
    credentials: ctx.credentials,
    fetch: ctx.fetch,
    endpoints,
  });

  const authRetryFetch = createAuthRetryFetch(ctx.fetch, (rejected) =>
    credentialManager.refreshAfterUnauthorized(rejected),
  );

  const toolClient = createOpenAI({
    baseURL: baseUrl,
    apiKey: "placeholder",
    fetch: authRetryFetch,
  });

  const responses = createResponsesPreset(ctx, {
    baseUrl,
    apiKey: () => credentialManager.getAccessToken(),
    fetch: authRetryFetch,
    storedState: false,
    reasoningSummary: "auto",
    buildExtraTools: (request): ToolSet | undefined => {
      if (!webSearchEnabled || request.purpose !== "agent") {
        return undefined;
      }
      return {
        web_search: toolClient.tools.webSearch(),
      };
    },
    isProviderBuiltinToolName: (name) => name === "web_search" || name === "code_interpreter",
    providerBuiltinToolLabel: (name) =>
      name === "web_search"
        ? "Web Search"
        : name === "code_interpreter"
          ? "Code Interpreter"
          : name,
  });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const token = await credentialManager.getAccessToken();
    let response: Response;
    try {
      response = await authRetryFetch(`${baseUrl}/models`, {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
        },
        signal,
      });
    } catch (error) {
      throw new ProviderContractError(
        {
          kind: signal.aborted ? "aborted" : "network",
          retryable: !signal.aborted,
          message: `Failed to reach ChatGPT models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `ChatGPT models request failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    }
    return response.json();
  }

  return {
    chat: responses.chat,
    jsonSchema: responses.jsonSchema,
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseChatGptCatalogPayload(payload);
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

export const chatgptProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createChatGptInstance(ctx);
  },
  authorize(ctx) {
    return runChatGptAuthorization(ctx);
  },
  migrateLegacyConfig(input) {
    return migrateLegacyChatGptConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [CHATGPT_PROVIDER_ID]: chatgptProvider,
    },
  };
}
