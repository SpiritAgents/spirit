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
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

import { resolveZhipuAiBaseUrl } from "./endpoints.js";
import {
  createZhipuAiSearchMcpServer,
  ZHIPU_AI_SEARCH_MCP_SERVER_NAME,
  type ProviderInstancesAccessor,
} from "./mcp-search.js";

export const ZHIPU_AI_PROVIDER_ID = "zhipu-ai";

export function parseZhipuAiCatalogPayload(payload: unknown): ModelProfile[] {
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
    const known = describeModelFromKnowledge(id, capabilities);
    profiles.push(known ?? { name: id, capabilities });
  }
  return profiles;
}

function createZhipuAiInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const baseUrl = resolveZhipuAiBaseUrl(ctx.config);

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Zhipu AI API key is not configured.",
      });
    }
    return key;
  };

  const preset = createChatCompletionsPreset(ctx, {
    name: "zhipu-ai",
    baseUrl,
    apiKey: requireApiKey,
    buildProviderOptions: (request) => {
      const profileThinking = request.model.profile?.thinking;
      const knownThinking = describeModelFromKnowledge(request.model.name)?.thinking;
      const supportsThinkingSwitch =
        (profileThinking !== undefined &&
          "switchable" in profileThinking &&
          profileThinking.switchable === true) ||
        (knownThinking !== undefined &&
          "switchable" in knownThinking &&
          knownThinking.switchable === true);
      const thinkingType: "enabled" | "disabled" | undefined =
        request.purpose === "code-completion"
          ? supportsThinkingSwitch
            ? "disabled"
            : undefined
          : request.knobs.thinking === true
            ? "enabled"
            : request.knobs.thinking === false
              ? "disabled"
              : undefined;
      return thinkingType !== undefined
        ? { zhipuAi: { thinking: { type: thinkingType } } }
        : undefined;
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
          message: `Failed to reach Zhipu AI models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `Zhipu AI models request failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    }
    return response.json();
  }

  return {
    chat: preset.chat,
    jsonSchema: preset.jsonSchema,
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseZhipuAiCatalogPayload(payload);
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

export const zhipuAiProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createZhipuAiInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [ZHIPU_AI_PROVIDER_ID]: zhipuAiProvider,
    },
    mcpServers: {
      [ZHIPU_AI_SEARCH_MCP_SERVER_NAME]: ({
        providerInstances,
      }: {
        providerInstances?: ProviderInstancesAccessor;
      }) => createZhipuAiSearchMcpServer(providerInstances ? { providerInstances } : {}),
    },
  };
}
