import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

import {
  normalizeEffortToken,
  ProviderContractError,
  type EffortToken,
  type ModelCapability,
  type ModelProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readCatalogArrayField,
  readNonEmptyString,
  readPositiveInteger,
  readStringArray,
  requireCredential,
} from "@spiritagent/provider/helpers";
import type { ProviderInstancesAccessor } from "@spiritagent/provider/mcp";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";
import { rewriteMoonshotVideoAssets } from "@spiritagent/provider/presets/moonshot-files";

import { resolveKimiCodeBaseUrl } from "./endpoints.js";
import { createKimiCodeSearchMcpServer, KIMI_CODE_SEARCH_MCP_SERVER_NAME } from "./mcp-search.js";

export const KIMI_CODE_PROVIDER_ID = "kimi-code";

export function parseKimiCodeCatalogPayload(payload: unknown): ModelProfile[] {
  const raw = readCatalogArrayField(payload, "data", "Kimi Code catalog response");

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    const id = readNonEmptyString(record?.id);
    if (!record || !id || seen.has(id)) {
      continue;
    }
    seen.add(id);

    const capabilities: ModelCapability[] = ["languageModel"];
    const inputModalities = readStringArray(asRecord(record.modalities)?.input, {
      lowercase: true,
    });
    if (inputModalities?.includes("image")) {
      capabilities.push("image");
    }
    if (inputModalities?.includes("video")) {
      capabilities.push("video");
    }

    const displayName = readNonEmptyString(record.display_name);
    const contextLength = readPositiveInteger(asRecord(record.limit)?.context);

    const reasoning = asRecord(record.reasoning);
    const reasoningType = readNonEmptyString(reasoning?.type)?.toLowerCase();

    let effort: ModelProfile["effort"];
    const effortRecord = asRecord(reasoning?.effort);
    if (effortRecord && Array.isArray(effortRecord.valid)) {
      const validEfforts: EffortToken[] = [];
      const seenEfforts = new Set<EffortToken>();
      for (const candidate of effortRecord.valid) {
        const token = normalizeEffortToken(candidate);
        if (token && token !== "default" && !seenEfforts.has(token)) {
          seenEfforts.add(token);
          validEfforts.push(token);
        }
      }
      if (validEfforts.length > 0) {
        const defaultToken = normalizeEffortToken(effortRecord.default);
        const defaultEffort =
          defaultToken && defaultToken !== "default" && validEfforts.includes(defaultToken)
            ? defaultToken
            : undefined;
        effort = {
          values: validEfforts,
          ...(defaultEffort ? { default: defaultEffort } : {}),
        };
      }
    }

    const profile: ModelProfile = {
      name: id,
      ...(displayName ? { displayName } : {}),
      capabilities,
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(reasoningType === "only" ? { thinking: { always: true } } : {}),
      ...(effort ? { effort } : {}),
    };
    profiles.push(profile);
  }
  return profiles;
}

function createKimiCodeInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const baseUrl = resolveKimiCodeBaseUrl(ctx.config);
  const uploadCache = new Map<string, string>();
  const uploadMimeCache = new Map<string, string>();

  const requireApiKey = (): Promise<string> =>
    requireCredential(ctx, "apiKey", "Kimi Code API key is not configured.");

  const facets = createChatCompletionsPreset(ctx, {
    name: "kimi-code",
    baseUrl,
    apiKey: requireApiKey,
    includeUsage: true,
    createModel: ({ modelName, apiKey, fetch }) =>
      createOpenAICompatible({
        name: "kimi-code",
        baseURL: baseUrl,
        ...(apiKey !== undefined ? { apiKey } : {}),
        includeUsage: true,
        supportsStructuredOutputs: true,
        supportedUrls: () => ({
          "video/*": [/^ms:\/\//iu],
        }),
        fetch,
      }).chatModel(modelName),
  });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: `${baseUrl}/models`,
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
      label: "Kimi Code models request",
    });
  }

  return {
    chat: {
      async *streamTurn(request) {
        const hasAssetVideo = request.messages.some(
          (msg) =>
            msg.role === "user" && msg.content.some((part) => part.type === "video" && part.asset),
        );
        if (!hasAssetVideo) {
          yield* facets.chat.streamTurn(request);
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
            mimeTypeCache: uploadMimeCache,
            boundaryPrefix: "----spirit-kc-",
            providerLabel: "Kimi Code",
          });
          yield* facets.chat.streamTurn({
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
    jsonSchema: facets.jsonSchema,
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseKimiCodeCatalogPayload(payload);
      },
    },
    async testConnection(signal: AbortSignal): Promise<void> {
      await fetchModelsPayload(signal);
    },
  };
}

export const kimiCodeProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createKimiCodeInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [KIMI_CODE_PROVIDER_ID]: kimiCodeProvider,
    },
    mcpServers: {
      [KIMI_CODE_SEARCH_MCP_SERVER_NAME]: ({
        providerInstances,
      }: {
        providerInstances?: ProviderInstancesAccessor;
      }) => createKimiCodeSearchMcpServer(providerInstances ? { providerInstances } : {}),
    },
  };
}
