import { createFireworks } from "@ai-sdk/fireworks";

import {
  classifyHttpStatus,
  isJsonObject,
  ProviderContractError,
  type JsonValue,
  type ModelCapability,
  type ModelProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
  type ProviderJsonSchemaRequest,
  type ProviderTurnRequest,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createMessagesPreset } from "@spiritagent/provider/presets/messages";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import { resolveFireworksBaseUrl } from "./endpoints.js";

export const FIREWORKS_PROVIDER_ID = "fireworks-ai";

const FIREWORKS_SERVERLESS_FILTER = "supports_serverless=true";
const FIREWORKS_NON_CHAT_KINDS = new Set(["EMBEDDING_MODEL"]);
/**
 * `@ai-sdk/fireworks` clamps `minimal` -> `low` and `xhigh`/`max` -> `high`. Inject these raw wire
 * values directly into the outgoing JSON body so Fireworks receives the requested effort verbatim.
 */
const FIREWORKS_RAW_REASONING_EFFORTS = new Set(["minimal", "xhigh", "max"]);

function createFireworksRawReasoningEffortFetch(
  baseFetch: typeof globalThis.fetch,
  reasoningEffort: string,
): typeof globalThis.fetch {
  return async (input, init) => {
    if (typeof init?.body !== "string") {
      return baseFetch(input, init);
    }
    try {
      const body = JSON.parse(init.body) as JsonValue;
      if (!isJsonObject(body)) {
        return baseFetch(input, init);
      }
      return baseFetch(input, {
        ...init,
        body: JSON.stringify({
          ...body,
          reasoning_effort: reasoningEffort,
        }),
      });
    } catch {
      return baseFetch(input, init);
    }
  };
}

/** Fireworks hosts its model catalog on the API root rather than under `/inference/v1`. */
export function fireworksModelsListUrl(baseUrl: string, pageToken?: string): string {
  const url = new URL("/v1/accounts/fireworks/models", baseUrl);
  url.searchParams.set("filter", FIREWORKS_SERVERLESS_FILTER);
  url.searchParams.set("pageSize", "200");
  if (pageToken?.trim()) {
    url.searchParams.set("pageToken", pageToken.trim());
  }
  return url.toString();
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readOptionalString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readPositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : undefined;
}

function isFireworksChatModel(record: Record<string, unknown>): boolean {
  const kind = readOptionalString(record.kind);
  if (kind && FIREWORKS_NON_CHAT_KINDS.has(kind)) {
    return false;
  }
  return asRecord(record.conversationConfig) !== undefined;
}

export function parseFireworksCatalogPayload(payload: unknown): ModelProfile[] {
  const record = asRecord(payload);
  if (!record || !Array.isArray(record.models)) {
    return [];
  }

  const byId = new Map<string, ModelProfile>();
  for (const item of record.models) {
    const model = asRecord(item);
    if (!model || !isFireworksChatModel(model)) {
      continue;
    }
    const id = readOptionalString(model.name);
    if (!id || byId.has(id)) {
      continue;
    }

    const displayName = readOptionalString(model.displayName);
    const description = readOptionalString(model.description);
    const contextLength = readPositiveInteger(model.contextLength);
    const capabilities: ModelCapability[] = ["languageModel"];
    if (model.supportsImageInput === true) {
      capabilities.push("image");
    }

    const known = describeModelFromKnowledge(id, capabilities);
    const mergedCapabilities = known
      ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
      : capabilities;

    byId.set(id, {
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      capabilities: mergedCapabilities,
      ...(displayName ? { displayName } : {}),
      ...(description ? { description } : {}),
      ...(contextLength !== undefined ? { contextLength } : {}),
    });
  }

  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function createFireworksInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const { protocol, baseUrl } = resolveFireworksBaseUrl(ctx.config);

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Fireworks AI API key is not configured.",
      });
    }
    return key;
  };

  const makeChatCompletionsFacets = (rawReasoningEffort?: string) =>
    createChatCompletionsPreset(ctx, {
      name: "fireworks",
      baseUrl,
      apiKey: requireApiKey,
      fetch: rawReasoningEffort
        ? createFireworksRawReasoningEffortFetch(ctx.fetch, rawReasoningEffort)
        : ctx.fetch,
      createModel: ({ modelName, apiKey, fetch }) =>
        createFireworks({
          baseURL: baseUrl,
          ...(apiKey !== undefined ? { apiKey } : {}),
          fetch,
        })(modelName),
      ...(rawReasoningEffort
        ? {
            buildProviderOptions: (request) =>
              request.purpose !== "code-completion"
                ? { fireworks: { reasoningEffort: undefined } }
                : undefined,
          }
        : {}),
    });

  const defaultChatFacets =
    protocol === "chat-completions" ? makeChatCompletionsFacets() : undefined;

  const resolveRawReasoningEffort = (
    purpose: string,
    effort: string | undefined,
  ): string | undefined =>
    purpose !== "code-completion" && effort && FIREWORKS_RAW_REASONING_EFFORTS.has(effort)
      ? effort
      : undefined;

  const facets =
    protocol === "responses"
      ? createResponsesPreset(ctx, {
          baseUrl,
          apiKey: requireApiKey,
          storedState: false,
          reasoningSummary: "auto",
        })
      : protocol === "messages"
        ? createMessagesPreset(ctx, {
            baseUrl,
            apiKey: requireApiKey,
          })
        : {
            chat: {
              streamTurn(request: ProviderTurnRequest) {
                const rawEffort = resolveRawReasoningEffort(request.purpose, request.knobs.effort);
                const target = rawEffort
                  ? makeChatCompletionsFacets(rawEffort)
                  : defaultChatFacets!;
                return target.chat.streamTurn(request);
              },
            },
            jsonSchema: {
              generate(request: ProviderJsonSchemaRequest) {
                const rawEffort = resolveRawReasoningEffort(request.purpose, request.knobs?.effort);
                const target = rawEffort
                  ? makeChatCompletionsFacets(rawEffort)
                  : defaultChatFacets!;
                return target.jsonSchema.generate(request);
              },
            },
          };

  async function fetchModelsPage(signal: AbortSignal, pageToken?: string): Promise<unknown> {
    const apiKey = await requireApiKey();
    const url = fireworksModelsListUrl(baseUrl, pageToken);
    let response: Response;
    try {
      response = await ctx.fetch(url, {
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
          message: `Failed to reach Fireworks AI models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `Fireworks AI models request failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    }
    return response.json();
  }

  return {
    chat: facets.chat,
    jsonSchema: facets.jsonSchema,
    catalog: {
      async list(signal) {
        const merged = new Map<string, ModelProfile>();
        const seenTokens = new Set<string>();
        let pageToken: string | undefined;

        do {
          const payload = await fetchModelsPage(signal, pageToken);
          for (const profile of parseFireworksCatalogPayload(payload)) {
            if (!merged.has(profile.name)) {
              merged.set(profile.name, profile);
            }
          }
          const next = readOptionalString(asRecord(payload)?.nextPageToken);
          if (next && !seenTokens.has(next)) {
            seenTokens.add(next);
            pageToken = next;
          } else {
            pageToken = undefined;
          }
        } while (pageToken);

        return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
      },
    },
    describeModel(name: string) {
      return describeModelFromKnowledge(name);
    },
    async testConnection(signal: AbortSignal): Promise<void> {
      await fetchModelsPage(signal);
    },
  };
}

export const fireworksProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createFireworksInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [FIREWORKS_PROVIDER_ID]: fireworksProvider,
    },
  };
}
