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

import { rewriteStepFunVideoAssets } from "./file-upload.js";
import { createStepFunImageGeneration } from "./image-generation.js";
import {
  createStepFunSearchMcpServer,
  STEPFUN_SEARCH_MCP_SERVER_NAME,
  type ProviderInstancesAccessor,
} from "./mcp-search.js";
import {
  migrateLegacyStepFunConfig,
  readStepFunProtocol,
  resolveStepFunBaseUrl,
  resolveStepFunOpenAiBaseUrl,
} from "./migrate.js";

export const STEPFUN_PROVIDER_ID = "stepfun";

const STEPFUN_IMAGE_GENERATION_MODEL_IDS = new Set([
  "step-image-edit-2",
  "step-2x-large",
  "step-1x-medium",
]);

const STEPFUN_VISION_MODEL_IDS = new Set(["step-3.7-flash", "step-1o-turbo-vision"]);

export function parseStepFunCatalogPayload(payload: unknown): ModelProfile[] {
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

    const isImageGen = STEPFUN_IMAGE_GENERATION_MODEL_IDS.has(id);
    const capabilities: ModelCapability[] = isImageGen ? ["imageGeneration"] : ["languageModel"];
    if (STEPFUN_VISION_MODEL_IDS.has(id)) {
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

function createStepFunInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const protocol = readStepFunProtocol(ctx.config);
  const baseUrl = resolveStepFunBaseUrl(ctx.config);
  const openAiBaseUrl = resolveStepFunOpenAiBaseUrl(ctx.config);
  const uploadCache = new Map<string, string>();

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "StepFun API key is not configured.",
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
            name: "stepfun",
            baseUrl,
            apiKey: requireApiKey,
          });

  const imageGeneration = createStepFunImageGeneration(ctx, {
    baseUrl: openAiBaseUrl,
    apiKey: requireApiKey,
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
          message: `Failed to reach StepFun models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `StepFun models request failed with HTTP ${response.status}.`,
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
          const rewrittenMessages = await rewriteStepFunVideoAssets(request.messages, {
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
    imageGeneration,
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseStepFunCatalogPayload(payload);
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

export const stepfunProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createStepFunInstance(ctx);
  },
  migrateLegacyConfig(input) {
    return migrateLegacyStepFunConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [STEPFUN_PROVIDER_ID]: stepfunProvider,
    },
    mcpServers: {
      [STEPFUN_SEARCH_MCP_SERVER_NAME]: ({
        providerInstances,
      }: {
        providerInstances?: ProviderInstancesAccessor;
      }) => createStepFunSearchMcpServer(providerInstances ? { providerInstances } : {}),
    },
  };
}
