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
import { createMessagesPreset } from "@spiritagent/provider/presets/messages";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

import { rewriteKimiCodeVideoAssets } from "./file-upload.js";
import {
  createKimiCodeSearchMcpServer,
  KIMI_CODE_SEARCH_MCP_SERVER_NAME,
  type ProviderInstancesAccessor,
} from "./mcp-search.js";
import {
  migrateLegacyKimiCodeConfig,
  readKimiCodeProtocol,
  resolveKimiCodeBaseUrl,
  resolveKimiCodeOpenAiBaseUrl,
} from "./migrate.js";

export const KIMI_CODE_PROVIDER_ID = "kimi-code";

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function parseKimiCodeCatalogPayload(payload: unknown): ModelProfile[] {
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
    const record = asRecord(item);
    if (!record || typeof record.id !== "string") {
      continue;
    }
    const id = record.id.trim();
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);

    const capabilities: ModelCapability[] = ["languageModel"];
    const modalitiesInput = asRecord(record.modalities)?.input;
    if (Array.isArray(modalitiesInput)) {
      const normalized = new Set(
        modalitiesInput
          .filter((entry): entry is string => typeof entry === "string")
          .map((entry) => entry.trim().toLowerCase()),
      );
      if (normalized.has("image")) {
        capabilities.push("image");
      }
      if (normalized.has("video")) {
        capabilities.push("video");
      }
    }

    const displayName =
      typeof record.display_name === "string" && record.display_name.trim().length > 0
        ? record.display_name.trim()
        : undefined;

    const rawContext = asRecord(record.limit)?.context;
    const contextLength =
      typeof rawContext === "number" && Number.isFinite(rawContext) && rawContext > 0
        ? Math.floor(rawContext)
        : undefined;

    const reasoning = asRecord(record.reasoning);
    const reasoningType =
      typeof reasoning?.type === "string" ? reasoning.type.trim().toLowerCase() : undefined;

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

    const known = describeModelFromKnowledge(id, capabilities);
    const mergedCapabilities = known
      ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
      : capabilities;

    const profile: ModelProfile = {
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      ...(displayName ? { displayName } : {}),
      capabilities: mergedCapabilities,
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(reasoningType === "only" ? { thinking: { always: true } } : {}),
      ...(effort ? { effort } : {}),
    };
    profiles.push(profile);
  }
  return profiles;
}

function createKimiCodeInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const protocol = readKimiCodeProtocol(ctx.config);
  const baseUrl = resolveKimiCodeBaseUrl(ctx.config);
  const openAiBaseUrl = resolveKimiCodeOpenAiBaseUrl(ctx.config);
  const uploadCache = new Map<string, string>();

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Kimi Code API key is not configured.",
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
      : createChatCompletionsPreset(ctx, {
          name: "kimi-code",
          baseUrl,
          apiKey: requireApiKey,
          includeUsage: true,
        });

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
          message: `Failed to reach Kimi Code models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `Kimi Code models request failed with HTTP ${response.status}.`,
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
          yield* facets.chat.streamTurn(request);
          return;
        }
        try {
          const apiKey = await requireApiKey();
          const rewrittenMessages = await rewriteKimiCodeVideoAssets(request.messages, {
            baseUrl: openAiBaseUrl,
            apiKey,
            fetch: ctx.fetch,
            assets: ctx.assets,
            signal: request.signal,
            cache: uploadCache,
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
    describeModel(name: string) {
      return describeModelFromKnowledge(name);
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
  migrateLegacyConfig(input) {
    return migrateLegacyKimiCodeConfig(input);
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
