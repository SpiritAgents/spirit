import { createMoonshotAI } from "@ai-sdk/moonshotai";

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
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

import { rewriteMoonshotVideoAssets } from "./file-upload.js";
import {
  createMoonshotSearchMcpServer,
  MOONSHOT_SEARCH_MCP_SERVER_NAME,
  type ProviderInstancesAccessor,
} from "./mcp-search.js";
import { migrateLegacyMoonshotConfig, resolveMoonshotBaseUrl } from "./migrate.js";

export const MOONSHOT_PROVIDER_ID = "moonshot-ai";

export function moonshotSupportedReasoningEfforts(
  supportsReasoning: boolean,
  modelId: string,
): EffortToken[] {
  if (!supportsReasoning) {
    return [];
  }
  const normalizedId = modelId.trim().toLowerCase();
  const bareId = normalizedId.includes("/")
    ? normalizedId.slice(normalizedId.lastIndexOf("/") + 1)
    : normalizedId;
  // Current Kimi K2 models reject reasoning_effort; supports_reasoning must not synthesize tiers.
  if (/^kimi-k2(?:[.-]|$)/u.test(bareId)) {
    return [];
  }
  if (/^kimi-k3(?:-|$)/u.test(bareId) || bareId.startsWith("kimi-k")) {
    return ["low", "high", "max"];
  }
  return ["minimal", "low", "medium", "high"];
}

export function parseMoonshotCatalogPayload(payload: unknown): ModelProfile[] {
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
    const record = item as Record<string, unknown>;
    const rawId = record.id;
    if (typeof rawId !== "string") {
      continue;
    }
    const id = rawId.trim();
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);

    const capabilities: ModelCapability[] = ["languageModel"];
    if (record.supports_image_in === true) {
      capabilities.push("image");
    }
    if (record.supports_video_in === true) {
      capabilities.push("video");
    }

    const contextLength =
      typeof record.context_length === "number" &&
      Number.isFinite(record.context_length) &&
      record.context_length > 0
        ? Math.floor(record.context_length)
        : undefined;

    const known = describeModelFromKnowledge(id, capabilities);
    const mergedCapabilities = known
      ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
      : capabilities;

    let effort = known?.effort;
    if (!effort && record.supports_reasoning === true) {
      const derivedEfforts = moonshotSupportedReasoningEfforts(true, id);
      if (derivedEfforts.length > 0) {
        effort = { values: derivedEfforts };
      }
    }

    const profile: ModelProfile = {
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      capabilities: mergedCapabilities,
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(effort ? { effort } : {}),
    };
    profiles.push(profile);
  }
  return profiles;
}

function createMoonshotInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const baseUrl = resolveMoonshotBaseUrl(ctx.config);
  const uploadCache = new Map<string, string>();

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Moonshot AI API key is not configured.",
      });
    }
    return key;
  };

  const preset = createChatCompletionsPreset(ctx, {
    name: "moonshotai",
    baseUrl,
    apiKey: requireApiKey,
    createModel: ({ modelName, apiKey, fetch }) => {
      const client = createMoonshotAI({
        baseURL: baseUrl,
        ...(apiKey !== undefined ? { apiKey } : {}),
        fetch,
      });
      return client.chatModel(modelName);
    },
    buildProviderOptions: (request) => {
      const opts: Record<string, unknown> = {};
      if (request.purpose === "code-completion") {
        opts.thinking = { type: "disabled" };
      } else {
        if (request.knobs.thinking === true) {
          opts.thinking = { type: "enabled" };
        } else if (request.knobs.thinking === false) {
          opts.thinking = { type: "disabled" };
        }
        const effort = normalizeEffortToken(request.knobs.effort);
        if (effort === "low" || effort === "high" || effort === "max") {
          opts.reasoningEffort = effort;
        }
      }
      return Object.keys(opts).length > 0 ? { moonshotai: opts } : undefined;
    },
  });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    let response: Response;
    try {
      response = await ctx.fetch(`${baseUrl}/models`, {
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
          message: `Failed to reach Moonshot AI models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `Moonshot AI models request failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    }
    return response.json();
  }

  return {
    chat: {
      async *streamTurn(request) {
        const hasAssetVideo = request.messages.some(
          (msg) =>
            msg.role === "user" && msg.content.some((part) => part.type === "video" && part.asset),
        );
        if (!hasAssetVideo) {
          yield* preset.chat.streamTurn(request);
          return;
        }
        try {
          const apiKey = await requireApiKey();
          const rewrittenMessages = await rewriteMoonshotVideoAssets(request.messages, {
            baseUrl,
            apiKey,
            fetch: ctx.fetch,
            assets: ctx.assets,
            signal: request.signal,
            cache: uploadCache,
          });
          yield* preset.chat.streamTurn({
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
    jsonSchema: preset.jsonSchema,
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseMoonshotCatalogPayload(payload);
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

export const moonshotProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createMoonshotInstance(ctx);
  },
  migrateLegacyConfig(input) {
    return migrateLegacyMoonshotConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [MOONSHOT_PROVIDER_ID]: moonshotProvider,
    },
    mcpServers: {
      [MOONSHOT_SEARCH_MCP_SERVER_NAME]: ({
        providerInstances,
      }: {
        providerInstances?: ProviderInstancesAccessor;
      }) => createMoonshotSearchMcpServer(providerInstances ? { providerInstances } : {}),
    },
  };
}
