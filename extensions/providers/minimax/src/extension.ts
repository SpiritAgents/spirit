import { createMiniMax } from "@ai-sdk/minimax";

import {
  ProviderContractError,
  type ModelCapability,
  type ModelProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readBoolean,
  readCatalogArrayField,
  readNonEmptyString,
  requireCredential,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createMessagesPreset } from "@spiritagent/provider/presets/messages";

import {
  resolveMiniMaxBaseUrl,
  resolveMiniMaxFileUploadUrl,
  resolveMiniMaxOpenAiBaseUrl,
} from "./endpoints.js";
import {
  MINIMAX_VIDEO_PLACEHOLDER_PREFIX,
  prepareMiniMaxVideoMessages,
  rewriteMiniMaxVideoPlaceholdersInRecord,
} from "./file-upload.js";

export const MINIMAX_PROVIDER_ID = "minimax";

const MINIMAX_WEB_SEARCH_TOOL = {
  type: "web_search_20250305",
  name: "web_search",
} as const;

/** MiniMax `/models` returns no multimodal fields; M3 models support image and video input. */
export function isMiniMaxM3MultimodalModelId(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase();
  const slashIndex = normalized.lastIndexOf("/");
  const id = slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized;
  return id.includes("m3") || id.includes("minimax-m3");
}

export function parseMiniMaxCatalogPayload(payload: unknown): ModelProfile[] {
  const raw = readCatalogArrayField(payload, "data", "MiniMax catalog response");

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    const id = readNonEmptyString(asRecord(item)?.id);
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);

    const capabilities: ModelCapability[] = ["languageModel"];
    if (isMiniMaxM3MultimodalModelId(id)) {
      capabilities.push("image", "video");
    }

    const known = describeModelFromKnowledge(id, capabilities);
    const mergedCapabilities = known
      ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
      : capabilities;

    profiles.push({
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      capabilities: mergedCapabilities,
    });
  }
  return profiles;
}

function injectMiniMaxWebSearchToolInRecord(record: Record<string, unknown>): boolean {
  const isModelRequest = Array.isArray(record.messages) || Array.isArray(record.input);
  if (!isModelRequest) {
    return false;
  }

  const existingTools = Array.isArray(record.tools) ? record.tools : undefined;
  if (
    existingTools?.some((entry) => {
      const toolRecord = asRecord(entry);
      return (
        toolRecord?.type === MINIMAX_WEB_SEARCH_TOOL.type &&
        toolRecord?.name === MINIMAX_WEB_SEARCH_TOOL.name
      );
    })
  ) {
    return false;
  }

  record.tools = existingTools
    ? [...existingTools, MINIMAX_WEB_SEARCH_TOOL]
    : [MINIMAX_WEB_SEARCH_TOOL];
  return true;
}

function createMiniMaxRequestFetch(
  baseFetch: typeof globalThis.fetch,
  options: {
    injectWebSearch: boolean;
    videoPlaceholders?: ReadonlyMap<string, string>;
  },
): typeof globalThis.fetch {
  const hasVideoPlaceholders =
    options.videoPlaceholders !== undefined && options.videoPlaceholders.size > 0;
  if (!options.injectWebSearch && !hasVideoPlaceholders) {
    return baseFetch;
  }

  return async (input, init) => {
    if (init?.method?.toUpperCase() === "GET" || typeof init?.body !== "string") {
      return baseFetch(input, init);
    }

    const mightHaveVideo =
      hasVideoPlaceholders && init.body.includes(MINIMAX_VIDEO_PLACEHOLDER_PREFIX);
    if (!options.injectWebSearch && !mightHaveVideo) {
      return baseFetch(input, init);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(init.body);
    } catch {
      return baseFetch(input, init);
    }

    const record = asRecord(parsed);
    if (!record) {
      return baseFetch(input, init);
    }

    let changed = false;
    if (mightHaveVideo && options.videoPlaceholders) {
      changed = rewriteMiniMaxVideoPlaceholdersInRecord(record, options.videoPlaceholders);
    }
    if (options.injectWebSearch && injectMiniMaxWebSearchToolInRecord(record)) {
      changed = true;
    }

    if (!changed) {
      return baseFetch(input, init);
    }

    return baseFetch(input, {
      ...init,
      body: JSON.stringify(record),
    });
  };
}

export function createMiniMaxWebSearchFetch(
  baseFetch: typeof globalThis.fetch,
): typeof globalThis.fetch {
  return createMiniMaxRequestFetch(baseFetch, { injectWebSearch: true });
}

function createMiniMaxInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const baseUrl = resolveMiniMaxBaseUrl(ctx.config);
  const openAiBaseUrl = resolveMiniMaxOpenAiBaseUrl(ctx.config);
  const uploadUrl = resolveMiniMaxFileUploadUrl(ctx.config);
  const webSearchEnabled = readBoolean(ctx.config.webSearchEnabled) ?? true;
  const uploadCache = new Map<string, string>();

  const requireApiKey = (): Promise<string> =>
    requireCredential(ctx, "apiKey", "MiniMax API key is not configured.");

  const buildFacets = (fetchImpl: typeof globalThis.fetch) =>
    createMessagesPreset(ctx, {
      baseUrl,
      apiKey: requireApiKey,
      fetch: fetchImpl,
      promptCaching: false,
      createModel: ({ modelName, apiKey, fetch }) => {
        const client = createMiniMax({
          baseURL: baseUrl,
          ...(apiKey !== undefined ? { apiKey } : {}),
          fetch,
        });
        return client.chat(modelName);
      },
    });

  const plainFacets = buildFacets(ctx.fetch);
  const agentFacets = webSearchEnabled
    ? buildFacets(createMiniMaxWebSearchFetch(ctx.fetch))
    : plainFacets;

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: `${openAiBaseUrl}/models`,
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
      label: "MiniMax models request",
    });
  }

  return {
    chat: {
      async *streamTurn(request) {
        const useWebSearch = request.purpose === "agent" && webSearchEnabled;
        const active = useWebSearch ? agentFacets : plainFacets;
        const hasVideoPart = request.messages.some(
          (msg) => msg.role === "user" && msg.content.some((part) => part.type === "video"),
        );
        if (!hasVideoPart) {
          yield* active.chat.streamTurn(request);
          return;
        }
        try {
          const apiKey = await requireApiKey();
          const { messages: rewrittenMessages, videoPlaceholders } =
            await prepareMiniMaxVideoMessages(request.messages, {
              uploadUrl,
              apiKey,
              fetch: ctx.fetch,
              assets: ctx.assets,
              signal: request.signal,
              cache: uploadCache,
            });
          const turnFacets = buildFacets(
            createMiniMaxRequestFetch(ctx.fetch, {
              injectWebSearch: useWebSearch,
              videoPlaceholders,
            }),
          );
          yield* turnFacets.chat.streamTurn({
            ...request,
            messages: rewrittenMessages,
          });
        } catch (error) {
          const providerError =
            error instanceof ProviderContractError
              ? error.providerError
              : {
                  kind: "unknown" as const,
                  retryable: false,
                  message: error instanceof Error ? error.message : String(error),
                };
          yield { type: "error", error: providerError };
        }
      },
    },
    jsonSchema: plainFacets.jsonSchema,
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseMiniMaxCatalogPayload(payload);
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

export const minimaxProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createMiniMaxInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [MINIMAX_PROVIDER_ID]: minimaxProvider,
    },
  };
}
