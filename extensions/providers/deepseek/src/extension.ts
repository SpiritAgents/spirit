import {
  isJsonObject,
  type JsonValue,
  type ModelCapability,
  type ModelProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
  type ProviderTurnRequest,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readCatalogArrayField,
  readNonEmptyString,
  requireCredential,
} from "@spiritagent/provider/helpers";
import type { ProviderInstancesAccessor } from "@spiritagent/provider/mcp";
import {
  describeModelFromKnowledge,
  lookupModelKnowledge,
} from "@spiritagent/provider/model-knowledge";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

import { resolveDeepSeekBaseUrl } from "./endpoints.js";
import { createDeepSeekSearchMcpServer, DEEPSEEK_SEARCH_MCP_SERVER_NAME } from "./mcp-search.js";

export const DEEPSEEK_PROVIDER_ID = "deepseek";

/** DeepSeek `/models` has no modality fields; only `deepseek-v4-flash-vision-exp` accepts image input. */
export function isDeepSeekV4VisionListedModelId(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase();
  const slashIndex = normalized.lastIndexOf("/");
  const id = slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized;
  return id === "deepseek-v4-flash-vision-exp";
}

export function parseDeepSeekCatalogPayload(payload: unknown): ModelProfile[] {
  const raw = readCatalogArrayField(payload, "data", "DeepSeek catalog response");

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    const id = readNonEmptyString(asRecord(item)?.id);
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

  const requireApiKey = (): Promise<string> =>
    requireCredential(ctx, "apiKey", "DeepSeek API key is not configured.");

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
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: `${baseUrl}/models`,
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
      label: "DeepSeek models request",
    });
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
