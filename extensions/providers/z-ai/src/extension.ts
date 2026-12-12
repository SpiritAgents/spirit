import type {
  ModelCapability,
  ModelProfile,
  ProviderImplementation,
  ProviderInstance,
  ProviderInstanceContext,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readCatalogArrayField,
  readNonEmptyString,
  requireCredential,
} from "@spiritagent/provider/helpers";
import type { ProviderInstancesAccessor } from "@spiritagent/provider/mcp";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

import { resolveZAiBaseUrl } from "./endpoints.js";
import { createZAiSearchMcpServer, Z_AI_SEARCH_MCP_SERVER_NAME } from "./mcp-search.js";

export const Z_AI_PROVIDER_ID = "z-ai";

export function parseZAiCatalogPayload(payload: unknown): ModelProfile[] {
  const raw = readCatalogArrayField(payload, "data", "Z.ai catalog response");

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    const id = readNonEmptyString(asRecord(item)?.id);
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

function createZAiInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const baseUrl = resolveZAiBaseUrl(ctx.config);

  const requireApiKey = (): Promise<string> =>
    requireCredential(ctx, "apiKey", "Z.ai API key is not configured.");

  const preset = createChatCompletionsPreset(ctx, {
    name: "z-ai",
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
      return thinkingType !== undefined ? { zAi: { thinking: { type: thinkingType } } } : undefined;
    },
  });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: `${baseUrl}/models`,
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
      label: "Z.ai models request",
    });
  }

  return {
    chat: preset.chat,
    jsonSchema: preset.jsonSchema,
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseZAiCatalogPayload(payload);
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

export const zAiProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createZAiInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [Z_AI_PROVIDER_ID]: zAiProvider,
    },
    mcpServers: {
      [Z_AI_SEARCH_MCP_SERVER_NAME]: ({
        providerInstances,
      }: {
        providerInstances?: ProviderInstancesAccessor;
      }) => createZAiSearchMcpServer(providerInstances ? { providerInstances } : {}),
    },
  };
}
