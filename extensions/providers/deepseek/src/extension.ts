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
  type ProviderTurnRequest,
} from "@spiritagent/provider";
import {
  describeModelFromKnowledge,
  lookupModelKnowledge,
} from "@spiritagent/provider/model-knowledge";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

import { resolveDeepSeekBaseUrl } from "./endpoints.js";
import {
  createDeepSeekSearchMcpServer,
  DEEPSEEK_SEARCH_MCP_SERVER_NAME,
  type ProviderInstancesAccessor,
} from "./mcp-search.js";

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

type DeepSeekThinkingWireType = "enabled" | "disabled";

function supportsDeepSeekThinkingSwitch(request: {
  model: { name: string; profile?: ModelProfile };
}): boolean {
  const thinking = request.model.profile?.thinking;
  if (thinking !== undefined && "switchable" in thinking && thinking.switchable === true) {
    return true;
  }
  const knowledge = lookupModelKnowledge(request.model.name);
  return knowledge?.supportsThinkingSwitch === true || knowledge?.thinkingSwitch !== undefined;
}

export function resolveDeepSeekThinkingType(request: {
  purpose: ProviderTurnRequest["purpose"];
  model: { name: string; profile?: ModelProfile };
  knobs?: { thinking?: boolean };
}): DeepSeekThinkingWireType | undefined {
  if (!supportsDeepSeekThinkingSwitch(request)) {
    return undefined;
  }
  if (request.purpose === "code-completion") {
    return "disabled";
  }
  if (request.knobs?.thinking === true) {
    return "enabled";
  }
  if (request.knobs?.thinking === false) {
    return "disabled";
  }
  return undefined;
}

function createDeepSeekThinkingBodyFetch(
  baseFetch: typeof globalThis.fetch,
  thinkingType: DeepSeekThinkingWireType,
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
          thinking: { type: thinkingType },
        }),
      });
    } catch {
      return baseFetch(input, init);
    }
  };
}

function createDeepSeekInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const baseUrl = resolveDeepSeekBaseUrl(ctx.config);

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

  const makeChatFacets = (thinkingType?: DeepSeekThinkingWireType) =>
    createChatCompletionsPreset(ctx, {
      name: "deepseek",
      baseUrl,
      apiKey: requireApiKey,
      fetch: thinkingType ? createDeepSeekThinkingBodyFetch(ctx.fetch, thinkingType) : ctx.fetch,
      buildProviderOptions: (request) => {
        if (request.purpose === "code-completion" || thinkingType === "disabled") {
          return { deepseek: { reasoningEffort: undefined } };
        }
        return undefined;
      },
    });

  const defaultFacets = makeChatFacets();
  const facets = {
    chat: {
      streamTurn(request: ProviderTurnRequest) {
        const thinkingType = resolveDeepSeekThinkingType(request);
        const target = thinkingType ? makeChatFacets(thinkingType) : defaultFacets;
        return target.chat.streamTurn(request);
      },
    },
    jsonSchema: {
      generate(request: Parameters<NonNullable<ProviderInstance["jsonSchema"]>["generate"]>[0]) {
        const thinkingType = resolveDeepSeekThinkingType(request);
        const target = thinkingType ? makeChatFacets(thinkingType) : defaultFacets;
        return target.jsonSchema.generate(request);
      },
    },
  };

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
