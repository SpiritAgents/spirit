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
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import {
  createDeepSeekSearchMcpServer,
  DEEPSEEK_SEARCH_MCP_SERVER_NAME,
  type ProviderInstancesAccessor,
} from "./mcp-search.js";
import {
  migrateLegacyDeepSeekConfig,
  readDeepSeekProtocol,
  resolveDeepSeekBaseUrl,
  resolveDeepSeekOpenAiBaseUrl,
} from "./migrate.js";

export const DEEPSEEK_PROVIDER_ID = "deepseek";

/** DeepSeek `/models` has no modality fields; only `deepseek-v4-flash-vision-exp` accepts image input. */
export function isDeepSeekV4VisionListedModelId(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase();
  const slashIndex = normalized.lastIndexOf("/");
  const id = slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized;
  return id === "deepseek-v4-flash-vision-exp";
}

export function parseDeepSeekCatalogPayload(payload: unknown): ModelProfile[] {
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
    if (isDeepSeekV4VisionListedModelId(id)) {
      capabilities.push("image");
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

function createDeepSeekInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const protocol = readDeepSeekProtocol(ctx.config);
  const baseUrl = resolveDeepSeekBaseUrl(ctx.config);
  const modelsBaseUrl = resolveDeepSeekOpenAiBaseUrl(ctx.config);

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "DeepSeek API key is not configured.",
      });
    }
    return key;
  };

  const facets =
    protocol === "messages"
      ? createMessagesPreset(ctx, {
          baseUrl,
          apiKey: requireApiKey,
        })
      : protocol === "responses"
        ? createResponsesPreset(ctx, {
            baseUrl,
            apiKey: requireApiKey,
            storedState: false,
          })
        : createChatCompletionsPreset(ctx, {
            name: "deepseek",
            baseUrl,
            apiKey: requireApiKey,
          });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    let response: Response;
    try {
      response = await ctx.fetch(`${modelsBaseUrl}/models`, {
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
          message: `Failed to reach DeepSeek models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `DeepSeek models request failed with HTTP ${response.status}.`,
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
        const payload = await fetchModelsPayload(signal);
        return parseDeepSeekCatalogPayload(payload);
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

export const deepseekProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createDeepSeekInstance(ctx);
  },
  migrateLegacyConfig(input) {
    return migrateLegacyDeepSeekConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [DEEPSEEK_PROVIDER_ID]: deepseekProvider,
    },
    mcpServers: {
      [DEEPSEEK_SEARCH_MCP_SERVER_NAME]: ({
        providerInstances,
      }: {
        providerInstances?: ProviderInstancesAccessor;
      }) => createDeepSeekSearchMcpServer(providerInstances ? { providerInstances } : {}),
    },
  };
}
