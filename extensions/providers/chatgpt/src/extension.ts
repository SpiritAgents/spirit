import { createOpenAI } from "@ai-sdk/openai";
import type { ToolSet } from "ai";

import {
  isProviderContractError,
  normalizeEffortToken,
  ProviderContractError,
  type EffortToken,
  type ModelCapability,
  type ModelProfile,
  type ModelServiceTierProfile,
  type ProviderChatCapability,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
  type ProviderJsonSchemaCapability,
  type ProviderMessage,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readBoolean,
  readFiniteNumber,
  readNonEmptyString,
  readPositiveInteger,
  readStringArray,
  stripTrailingSlashes,
} from "@spiritagent/provider/helpers";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";
import {
  classifyPresetError,
  streamAiSdkJsonSchema,
} from "@spiritagent/provider/presets/stream-bridge";

import {
  createChatGptCredentialManager,
  resolveChatGptOAuthEndpoints,
  runChatGptAuthorization,
} from "./oauth.js";
import { createStatelessStreamingResponsesFetch } from "./stateless-streaming-fetch.js";

export { createStatelessStreamingResponsesFetch };

export const CHATGPT_PROVIDER_ID = "chatgpt";

const CHATGPT_NON_RETRYABLE_CODES: ReadonlySet<string> = new Set([
  "subscription_sharing_usage_limit_exceeded",
]);
const RUNTIME_META_PRIME_RETRY_COOLDOWN_MS = 60_000;

function readEfforts(value: unknown): EffortToken[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const efforts: EffortToken[] = [];
  for (const item of value) {
    const raw = typeof item === "string" ? item : asRecord(item)?.effort;
    const token = normalizeEffortToken(raw);
    if (token && token !== "default" && !efforts.includes(token)) {
      efforts.push(token);
    }
  }
  return efforts.length > 0 ? efforts : undefined;
}

interface ChatGptModelRuntimeMeta {
  supportsReasoningSummaries: boolean;
  supportsSearchTool: boolean;
}

function readServiceTiers(value: unknown): ModelServiceTierProfile[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const seen = new Set<string>();
  const tiers: ModelServiceTierProfile[] = [];
  for (const raw of value) {
    const item = asRecord(raw);
    if (!item) {
      continue;
    }
    const id = readNonEmptyString(item.id);
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const displayName = readNonEmptyString(item.name);
    const description = readNonEmptyString(item.description);
    tiers.push({
      id,
      ...(displayName ? { displayName } : {}),
      ...(description ? { description } : {}),
    });
  }
  return tiers.length > 0 ? tiers : undefined;
}

function parseChatGptCatalogWithMetadata(payload: unknown): {
  profiles: ModelProfile[];
  runtimeMeta: Map<string, ChatGptModelRuntimeMeta>;
} {
  const runtimeMeta = new Map<string, ChatGptModelRuntimeMeta>();
  const record = asRecord(payload);
  if (!record) {
    throw new ProviderContractError({
      kind: "server",
      retryable: true,
      message:
        'ChatGPT catalog response must be a JSON object containing a "models" or "data" array.',
    });
  }

  if (!Array.isArray(record.models)) {
    const data = record.data;
    if (!Array.isArray(data)) {
      throw new ProviderContractError({
        kind: "server",
        retryable: true,
        message: 'ChatGPT catalog response is missing a valid "models" or "data" array.',
      });
    }
    const seen = new Set<string>();
    const out: ModelProfile[] = [];
    for (const item of data) {
      const id = readNonEmptyString(asRecord(item)?.id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ name: id, capabilities: ["languageModel"] });
    }
    return { profiles: out, runtimeMeta };
  }

  const seen = new Set<string>();
  const entries: Array<{
    profile: ModelProfile;
    priority: number | undefined;
    order: number;
  }> = [];

  for (const [order, raw] of record.models.entries()) {
    const item = asRecord(raw);
    if (!item) {
      continue;
    }
    if (item.supported_in_api === false) {
      continue;
    }
    const slug = readNonEmptyString(item.slug) ?? readNonEmptyString(item.id);
    if (!slug) {
      continue;
    }

    // Record runtime metadata before visibility filtering so previously configured hidden models
    // still respect upstream reasoning-summary and web-search capability flags.
    if (!runtimeMeta.has(slug)) {
      runtimeMeta.set(slug, {
        supportsReasoningSummaries:
          item.supports_reasoning_summaries !== false &&
          item.supports_reasoning_summary_parameter !== false,
        supportsSearchTool: item.supports_search_tool !== false,
      });
    }

    const visibility = typeof item.visibility === "string" ? item.visibility.trim() : undefined;
    if (visibility !== undefined && visibility !== "list") {
      continue;
    }
    if (seen.has(slug)) {
      continue;
    }
    seen.add(slug);

    const displayName = readNonEmptyString(item.display_name);
    const description = readNonEmptyString(item.description);
    const contextLength = readPositiveInteger(item.context_window);
    const inputModalities = readStringArray(item.input_modalities, { lowercase: true });
    const supportedEfforts = readEfforts(item.supported_reasoning_levels);
    const parsedDefaultEffort = normalizeEffortToken(item.default_reasoning_level);
    const defaultEffort =
      parsedDefaultEffort &&
      parsedDefaultEffort !== "default" &&
      supportedEfforts?.includes(parsedDefaultEffort)
        ? parsedDefaultEffort
        : undefined;
    const applyPatch = readNonEmptyString(item.apply_patch_tool_type) !== undefined;
    const serviceTiers = readServiceTiers(item.service_tiers);

    const capabilities: ModelCapability[] = ["languageModel"];
    if (inputModalities?.includes("image")) {
      capabilities.push("image");
    }
    if (inputModalities?.includes("audio")) {
      capabilities.push("audio");
    }
    if (inputModalities?.includes("video")) {
      capabilities.push("video");
    }

    const priority = readFiniteNumber(item.priority);

    const profile: ModelProfile = {
      name: slug,
      ...(displayName ? { displayName } : {}),
      ...(description ? { description } : {}),
      capabilities,
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(supportedEfforts && supportedEfforts.length > 0
        ? {
            effort: {
              values: supportedEfforts,
              ...(defaultEffort ? { default: defaultEffort } : {}),
            },
          }
        : {}),
      ...(serviceTiers ? { serviceTiers } : {}),
      ...(applyPatch ? { applyPatch: true } : {}),
    };
    entries.push({ profile, priority, order });
  }

  entries.sort((left, right) => {
    if (left.priority !== undefined && right.priority !== undefined) {
      return left.priority !== right.priority
        ? left.priority - right.priority
        : left.order - right.order;
    }
    if (left.priority !== undefined) {
      return -1;
    }
    if (right.priority !== undefined) {
      return 1;
    }
    return left.order - right.order;
  });

  return {
    profiles: entries.map((entry) => entry.profile),
    runtimeMeta,
  };
}

/**
 * Parses the Sign in with ChatGPT `GET /v1/models` catalog payload (`{ models: [...] }`)
 * strictly from upstream dynamic metadata without merging static model knowledge.
 * Filters out non-`"list"` visibility and `supported_in_api: false` entries, sorts by
 * ascending `priority`, and ignores non-canonical effort tokens (such as `"ultra"`).
 */
export function parseChatGptCatalogPayload(payload: unknown): ModelProfile[] {
  return parseChatGptCatalogWithMetadata(payload).profiles;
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

/**
 * Structured-output requests send no `tools` array, so strip `tool` turns and non-text assistant
 * parts (`tool-call`, `reasoning`, `provider-tool`) that the ChatGPT Responses endpoint rejects.
 */
function sanitizeChatGptJsonSchemaMessages(
  messages: readonly ProviderMessage[],
): ProviderMessage[] {
  const out: ProviderMessage[] = [];
  for (const msg of messages) {
    if (msg.role === "tool") {
      continue;
    }
    if (msg.role === "assistant") {
      out.push({
        role: "assistant",
        content: msg.content.filter((part) => part.type === "text"),
      });
      continue;
    }
    out.push(msg);
  }
  return out;
}

function createChatGptInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const endpoints = resolveChatGptOAuthEndpoints();
  const baseUrl = stripTrailingSlashes(endpoints.resource);
  const webSearchEnabled = readBoolean(ctx.config.webSearchEnabled) ?? true;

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

  const modelRuntimeMeta = new Map<string, ChatGptModelRuntimeMeta>();
  let runtimeMetaPrimed = false;
  let nextPrimeAttemptAt = 0;
  let primePromise: Promise<void> | undefined;

  const responses = createResponsesPreset(ctx, {
    baseUrl,
    apiKey: () => credentialManager.getAccessToken(),
    fetch: authRetryFetch,
    buildFetch: (request, baseFetch) =>
      createStatelessStreamingResponsesFetch(
        baseFetch,
        request.knobs.serviceTier !== undefined
          ? { serviceTier: request.knobs.serviceTier }
          : undefined,
      ),
    storedState: false,
    reasoningSummary: "auto",
    nonRetryableCodes: CHATGPT_NON_RETRYABLE_CODES,
    buildProviderOptions: (request) => {
      const meta = modelRuntimeMeta.get(request.model.name);
      const openai: Record<string, unknown> = {
        systemMessageMode: "developer",
        // Service tiers are injected directly at the fetch boundary so @ai-sdk/openai neither
        // rejects dynamic tier IDs nor drops tiers on nano/codex model slugs.
        serviceTier: undefined,
      };
      if (meta?.supportsReasoningSummaries === false) {
        // Passing null (not undefined) prevents @ai-sdk/openai from defaulting reasoning.summary to "detailed".
        openai.reasoningSummary = null;
      }
      if (
        request.purpose === "code-completion" &&
        request.model.profile?.effort?.values?.includes("none") !== true
      ) {
        openai.reasoningEffort = undefined;
      }
      return { openai };
    },
    buildExtraTools: (request): ToolSet | undefined => {
      const meta = modelRuntimeMeta.get(request.model.name);
      if (!webSearchEnabled || request.purpose !== "agent" || meta?.supportsSearchTool === false) {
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
  // so structured JSON generation runs via the shared streaming JSON-Schema bridge omitting `maxOutputTokens`.
  const streamingJsonSchema: ProviderJsonSchemaCapability = {
    async generate(request) {
      let apiKey: string;
      try {
        apiKey = await credentialManager.getAccessToken();
      } catch (error) {
        if (isProviderContractError(error)) {
          throw error;
        }
        throw new ProviderContractError(
          classifyPresetError(error, {
            nonRetryableCodes: CHATGPT_NON_RETRYABLE_CODES,
            aborted: request.signal.aborted,
          }),
          { cause: error },
        );
      }

      const client = createOpenAI({
        baseURL: baseUrl,
        apiKey,
        fetch: createStatelessStreamingResponsesFetch(
          authRetryFetch,
          request.knobs?.serviceTier !== undefined
            ? { serviceTier: request.knobs.serviceTier }
            : undefined,
        ),
      });
      const openaiOpts: Record<string, unknown> = {
        store: false,
        systemMessageMode: "developer",
        // Structured JSON calls never surface reasoning summaries; passing null (not undefined)
        // prevents @ai-sdk/openai from defaulting reasoning.summary to "detailed".
        reasoningSummary: null,
      };
      if (request.purpose === "code-completion") {
        if (request.model.profile?.effort?.values?.includes("none") === true) {
          openaiOpts.reasoningEffort = "none";
        }
      } else if (request.knobs?.effort !== undefined) {
        openaiOpts.reasoningEffort = request.knobs.effort;
      }

      return streamAiSdkJsonSchema({
        ctx,
        request: {
          ...request,
          messages: sanitizeChatGptJsonSchemaMessages(request.messages),
        },
        model: client.responses(request.model.name),
        omitMaxOutputTokens: true,
        providerOptions: { openai: openaiOpts },
        nonRetryableCodes: CHATGPT_NON_RETRYABLE_CODES,
      });
    },
  };

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const token = await credentialManager.getAccessToken();
    return fetchProviderJson({
      fetch: authRetryFetch,
      url: `${baseUrl}/models`,
      headers: {
        Authorization: `Bearer ${token}`,
      },
      signal,
      label: "ChatGPT models request",
    });
  }

  async function fetchAndRecordCatalog(signal: AbortSignal): Promise<ModelProfile[]> {
    const payload = await fetchModelsPayload(signal);
    const { profiles, runtimeMeta } = parseChatGptCatalogWithMetadata(payload);
    modelRuntimeMeta.clear();
    for (const [slug, meta] of runtimeMeta) {
      modelRuntimeMeta.set(slug, meta);
    }
    runtimeMetaPrimed = true;
    return profiles;
  }

  async function ensureRuntimeMetaPrimed(signal: AbortSignal): Promise<void> {
    if (runtimeMetaPrimed || signal.aborted) {
      return;
    }
    if (!primePromise) {
      if (Date.now() < nextPrimeAttemptAt) {
        return;
      }
      const inFlight = fetchAndRecordCatalog(ctx.signal)
        .then(() => undefined)
        .catch(() => {
          nextPrimeAttemptAt = Date.now() + RUNTIME_META_PRIME_RETRY_COOLDOWN_MS;
        })
        .finally(() => {
          if (primePromise === inFlight) {
            primePromise = undefined;
          }
        });
      primePromise = inFlight;
    }
    const activePrime = primePromise;
    await new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const onAbort = () => {
        resolve();
      };
      signal.addEventListener("abort", onAbort, { once: true });
      void activePrime.finally(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      });
    });
  }

  const chat: ProviderChatCapability = {
    async *streamTurn(request) {
      await ensureRuntimeMetaPrimed(request.signal);
      yield* responses.chat.streamTurn(request);
    },
  };

  return {
    chat,
    jsonSchema: streamingJsonSchema,
    catalog: {
      async list(signal) {
        return fetchAndRecordCatalog(signal);
      },
    },
    async testConnection(signal: AbortSignal): Promise<void> {
      await fetchAndRecordCatalog(signal);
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
