import { createOpenAI } from "@ai-sdk/openai";
import {
  jsonSchema as aiJsonSchema,
  Output,
  streamText,
  type ModelMessage,
  type ToolSet,
} from "ai";

import {
  classifyHttpStatus,
  isJsonObject,
  normalizeEffortToken,
  ProviderContractError,
  type EffortToken,
  type JsonObject,
  type JsonValue,
  type ModelCapability,
  type ModelProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
  type ProviderJsonSchemaCapability,
  type ProviderJsonSchemaRequest,
  type ProviderMessage,
  type ProviderUsage,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import {
  createChatGptCredentialManager,
  resolveChatGptOAuthEndpoints,
  runChatGptAuthorization,
} from "./oauth.js";
import {
  createStatelessStreamingResponsesFetch,
  patchStatelessStreamingResponsesBody,
} from "./stateless-streaming-fetch.js";

export { createStatelessStreamingResponsesFetch, patchStatelessStreamingResponsesBody };

export const CHATGPT_PROVIDER_ID = "chatgpt";

const CHATGPT_NON_RETRYABLE_CODES: ReadonlySet<string> = new Set([
  "subscription_sharing_usage_limit_exceeded",
]);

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

function toJsonValue(value: unknown): JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => toJsonValue(item));
  }
  if (typeof value === "object") {
    const out: JsonObject = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry !== undefined) {
        out[key] = toJsonValue(entry);
      }
    }
    return out;
  }
  return String(value);
}

function normalizeUsage(usage: unknown): ProviderUsage {
  if (typeof usage !== "object" || usage === null) {
    return { inputTokens: 0, outputTokens: 0 };
  }
  const rec = usage as Record<string, unknown>;
  const inputTokens =
    typeof rec.inputTokens === "number" && Number.isFinite(rec.inputTokens) ? rec.inputTokens : 0;
  const outputTokens =
    typeof rec.outputTokens === "number" && Number.isFinite(rec.outputTokens)
      ? rec.outputTokens
      : 0;
  const inputDetails = isJsonObject(rec.inputTokenDetails as JsonValue | undefined)
    ? (rec.inputTokenDetails as Record<string, unknown>)
    : undefined;
  const outputDetails = isJsonObject(rec.outputTokenDetails as JsonValue | undefined)
    ? (rec.outputTokenDetails as Record<string, unknown>)
    : undefined;
  const reasoningTokens =
    typeof outputDetails?.reasoningTokens === "number" ? outputDetails.reasoningTokens : undefined;
  const cacheReadTokens =
    typeof inputDetails?.cacheReadTokens === "number" ? inputDetails.cacheReadTokens : undefined;
  const cacheWriteTokens =
    typeof inputDetails?.cacheWriteTokens === "number" ? inputDetails.cacheWriteTokens : undefined;
  return {
    inputTokens,
    outputTokens,
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
  };
}

async function buildJsonSchemaMessages(
  ctx: ProviderInstanceContext,
  request: ProviderJsonSchemaRequest,
): Promise<ModelMessage[]> {
  const out: ModelMessage[] = [];
  const systemText = (request.system ?? [])
    .map((section) => section.trim())
    .filter((section) => section.length > 0)
    .join("\n\n");
  if (systemText.length > 0) {
    out.push({ role: "system", content: systemText });
  }

  for (const msg of request.messages as readonly ProviderMessage[]) {
    if (msg.role === "system") {
      if (msg.content.trim().length > 0) {
        out.push({ role: "system", content: msg.content });
      }
      continue;
    }
    if (msg.role === "user") {
      const parts = await Promise.all(
        msg.content.map(async (part) => {
          if (part.type === "text") {
            return { type: "text" as const, text: part.text };
          }
          if (part.type === "image") {
            if (part.asset) {
              const loaded = await ctx.assets.read(part.asset);
              return {
                type: "image" as const,
                image: loaded.bytes,
                mediaType: part.mimeType ?? loaded.mimeType,
              };
            }
            if (part.url) {
              return {
                type: "image" as const,
                image: new URL(part.url),
                ...(part.mimeType ? { mediaType: part.mimeType } : {}),
              };
            }
          }
          if (part.asset) {
            const loaded = await ctx.assets.read(part.asset);
            return {
              type: "file" as const,
              data: loaded.bytes,
              mediaType: part.mimeType ?? loaded.mimeType,
            };
          }
          return { type: "text" as const, text: "" };
        }),
      );
      out.push({
        role: "user",
        content: parts.length > 0 ? parts : [{ type: "text", text: "" }],
      });
      continue;
    }
    if (msg.role === "assistant") {
      const text = msg.content
        .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
        .map((part) => part.text)
        .join("");
      out.push({ role: "assistant", content: text });
    }
  }
  return out;
}

function classifyStreamingJsonSchemaError(error: unknown, aborted: boolean): ProviderContractError {
  if (error instanceof ProviderContractError) {
    return error;
  }
  if (aborted) {
    return new ProviderContractError(
      {
        kind: "aborted",
        retryable: false,
        message: error instanceof Error && error.message ? error.message : "Request aborted.",
      },
      { cause: error },
    );
  }
  const status =
    typeof error === "object" && error !== null && "statusCode" in error
      ? Number((error as { statusCode?: unknown }).statusCode)
      : undefined;
  const message = error instanceof Error ? error.message : String(error);
  if (typeof status === "number" && Number.isFinite(status) && status >= 400) {
    const { kind, retryable } = classifyHttpStatus(status);
    return new ProviderContractError(
      {
        kind,
        retryable,
        message,
        detail: { status },
      },
      { cause: error },
    );
  }
  return new ProviderContractError(
    {
      kind: "unknown",
      retryable: false,
      message,
    },
    { cause: error },
  );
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
  const statelessStreamingFetch = createStatelessStreamingResponsesFetch(authRetryFetch);

  const toolClient = createOpenAI({
    baseURL: baseUrl,
    apiKey: "placeholder",
    fetch: statelessStreamingFetch,
  });

  const responses = createResponsesPreset(ctx, {
    baseUrl,
    apiKey: () => credentialManager.getAccessToken(),
    fetch: statelessStreamingFetch,
    storedState: false,
    reasoningSummary: "auto",
    nonRetryableCodes: CHATGPT_NON_RETRYABLE_CODES,
    buildProviderOptions: () => ({
      openai: {
        systemMessageMode: "developer",
        serviceTier: undefined,
      },
    }),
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

  // The ChatGPT OAuth Responses endpoint is strictly streaming-only and rejects `max_output_tokens`,
  // so structured JSON generation runs via `streamText(..., { output: Output.object(...) })`
  // omitting `maxOutputTokens`.
  const streamingJsonSchema: ProviderJsonSchemaCapability = {
    async generate(request) {
      try {
        const apiKey = await credentialManager.getAccessToken();
        const client = createOpenAI({
          baseURL: baseUrl,
          apiKey,
          fetch: statelessStreamingFetch,
        });
        const messages = await buildJsonSchemaMessages(ctx, request);
        const openaiOpts: Record<string, unknown> = {
          store: false,
          systemMessageMode: "developer",
        };
        if (request.purpose === "code-completion") {
          if (
            request.model.profile === undefined ||
            request.model.profile.effort?.values?.includes("none") === true
          ) {
            openaiOpts.reasoningEffort = "none";
          }
        } else if (request.knobs?.effort !== undefined) {
          openaiOpts.reasoningEffort = request.knobs.effort;
        }
        if (request.knobs?.mode === "standard" || request.knobs?.mode === "pro") {
          openaiOpts.reasoningMode = request.knobs.mode;
        }

        const streamed = streamText({
          model: client.responses(request.model.name),
          messages,
          allowSystemInMessages: true,
          output: Output.object({
            name: request.schemaName,
            schema: aiJsonSchema(request.schema as Parameters<typeof aiJsonSchema>[0]),
          }),
          providerOptions: {
            openai: openaiOpts,
          } as NonNullable<Parameters<typeof streamText>[0]["providerOptions"]>,
          abortSignal: request.signal,
        });

        const [output, usage] = await Promise.all([streamed.output, streamed.usage]);
        return {
          value: toJsonValue(output),
          usage: normalizeUsage(usage),
        };
      } catch (error) {
        throw classifyStreamingJsonSchemaError(error, request.signal.aborted);
      }
    },
  };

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
    jsonSchema: streamingJsonSchema,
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
};

export function activate() {
  return {
    providers: {
      [CHATGPT_PROVIDER_ID]: chatgptProvider,
    },
  };
}
