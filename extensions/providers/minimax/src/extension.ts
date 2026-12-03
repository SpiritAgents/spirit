import { createMiniMax } from "@ai-sdk/minimax";

import {
  classifyHttpStatus,
  ProviderContractError,
  type ModelCapability,
  type ModelProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createMessagesPreset } from "@spiritagent/provider/presets/messages";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

import { rewriteMiniMaxVideoAssets } from "./file-upload.js";
import {
  migrateLegacyMiniMaxConfig,
  readMiniMaxProtocol,
  resolveMiniMaxBaseUrl,
  resolveMiniMaxFileUploadUrl,
  resolveMiniMaxOpenAiBaseUrl,
} from "./migrate.js";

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
  if (typeof payload !== "object" || payload === null) {
    return [];
  }
  const raw = (payload as { data?: unknown }).data;
  if (!Array.isArray(raw)) {
    return [];
  }

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const rawId = (item as { id?: unknown }).id;
    if (typeof rawId !== "string") {
      continue;
    }
    const id = rawId.trim();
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

/**
 * Wraps `fetch` to inject MiniMax's in-band `web_search_20250305` tool declaration into model
 * request bodies during agent turns.
 */
export function createMiniMaxWebSearchFetch(
  baseFetch: typeof globalThis.fetch,
): typeof globalThis.fetch {
  return async (input, init) => {
    if (init?.method?.toUpperCase() === "GET" || typeof init?.body !== "string") {
      return baseFetch(input, init);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(init.body);
    } catch {
      return baseFetch(input, init);
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return baseFetch(input, init);
    }

    const record = parsed as Record<string, unknown>;
    const isModelRequest = Array.isArray(record.messages) || Array.isArray(record.input);
    if (!isModelRequest) {
      return baseFetch(input, init);
    }

    const existingTools = Array.isArray(record.tools) ? [...record.tools] : [];
    const alreadyPresent = existingTools.some(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        (entry as Record<string, unknown>).type === MINIMAX_WEB_SEARCH_TOOL.type &&
        (entry as Record<string, unknown>).name === MINIMAX_WEB_SEARCH_TOOL.name,
    );
    if (!alreadyPresent) {
      existingTools.push(MINIMAX_WEB_SEARCH_TOOL);
    }

    return baseFetch(input, {
      ...init,
      body: JSON.stringify({ ...record, tools: existingTools }),
    });
  };
}

function createMiniMaxInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const protocol = readMiniMaxProtocol(ctx.config);
  const baseUrl = resolveMiniMaxBaseUrl(ctx.config);
  const openAiBaseUrl = resolveMiniMaxOpenAiBaseUrl(ctx.config);
  const uploadUrl = resolveMiniMaxFileUploadUrl(ctx.config);
  const webSearchEnabled =
    typeof ctx.config.webSearchEnabled === "boolean" ? ctx.config.webSearchEnabled : true;
  const uploadCache = new Map<string, string>();

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "MiniMax API key is not configured.",
      });
    }
    return key;
  };

  const buildFacets = (fetchImpl: typeof globalThis.fetch) => {
    if (protocol === "chat-completions") {
      return createChatCompletionsPreset(ctx, {
        name: "minimax",
        baseUrl,
        apiKey: requireApiKey,
        fetch: fetchImpl,
        isProviderBuiltinToolName: (name) =>
          name === "web_search" || name.startsWith("web_search_"),
        providerBuiltinToolLabel: (name) =>
          name === "web_search" || name.startsWith("web_search_") ? "Web Search" : name,
      });
    }
    return createMessagesPreset(ctx, {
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
      isProviderBuiltinToolName: (name) => name === "web_search" || name.startsWith("web_search_"),
      providerBuiltinToolLabel: (name) =>
        name === "web_search" || name.startsWith("web_search_") ? "Web Search" : name,
    });
  };

  const plainFacets = buildFacets(ctx.fetch);
  const agentFacets = webSearchEnabled
    ? buildFacets(createMiniMaxWebSearchFetch(ctx.fetch))
    : plainFacets;

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    let response: Response;
    try {
      response = await ctx.fetch(`${openAiBaseUrl}/models`, {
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
          message: `Failed to reach MiniMax models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `MiniMax models request failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    }
    return response.json();
  }

  return {
    chat: {
      async *streamTurn(request) {
        const active = request.purpose === "agent" ? agentFacets : plainFacets;
        const hasAssetVideo = request.messages.some(
          (msg) =>
            msg.role === "user" && msg.content.some((part) => part.type === "video" && part.asset),
        );
        if (!hasAssetVideo) {
          yield* active.chat.streamTurn(request);
          return;
        }
        try {
          const apiKey = await requireApiKey();
          const rewrittenMessages = await rewriteMiniMaxVideoAssets(request.messages, {
            uploadUrl,
            apiKey,
            fetch: ctx.fetch,
            assets: ctx.assets,
            signal: request.signal,
            cache: uploadCache,
          });
          yield* active.chat.streamTurn({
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
  migrateLegacyConfig(input) {
    return migrateLegacyMiniMaxConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [MINIMAX_PROVIDER_ID]: minimaxProvider,
    },
  };
}
