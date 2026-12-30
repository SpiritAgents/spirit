import { isToolPrefixFork } from "@spiritagent/provider";
import { bindImageGeneration } from "@spiritagent/image-generate/provider";
import { bindVideoGeneration } from "@spiritagent/video-generate/provider";
import { createXai } from "@ai-sdk/xai";
import type { ToolSet } from "ai";

import type {
  JsonObject,
  ProviderImplementation,
  ProviderInstance,
  ProviderInstanceContext,
  ProviderTurnPurpose,
} from "@spiritagent/provider";
import {
  fetchProviderJson,
  readBaseUrl,
  readBoolean,
  requireCredential,
} from "@spiritagent/provider/helpers";
import {
  createResponsesPreset,
  includeResponsesToolDefinitions,
} from "@spiritagent/provider/presets/responses";

import { describeXaiModel, parseXaiCatalogPayload } from "./catalog.js";
import { createXaiImageGeneration } from "./image-generation.js";
import { createXaiVideoGeneration } from "./video-generation.js";

export { parseXaiCatalogPayload };

export const XAI_PROVIDER_ID = "xai";
export const DEFAULT_XAI_BASE_URL = "https://api.x.ai/v1";

const XAI_EFFORT_TOKENS: ReadonlySet<string> = new Set(["none", "low", "medium", "high", "xhigh"]);

export interface XaiProviderConfig {
  baseUrl: string;
  webSearchEnabled: boolean;
}

export function readXaiProviderConfig(config: JsonObject): XaiProviderConfig {
  const baseUrl = readBaseUrl(config, DEFAULT_XAI_BASE_URL);
  const webSearchEnabled = readBoolean(config.webSearchEnabled) ?? true;
  return { baseUrl, webSearchEnabled };
}

/**
 * The `@ai-sdk/xai` Responses surface rejects local function tools unless provider web search is
 * active on the request. Fail the turn early with a clear message instead of hitting upstream
 * rejection mid-round.
 */
export function xaiResponsesRejectsLocalFunctionTools(input: {
  webSearchEnabled: boolean;
  purpose: ProviderTurnPurpose;
  localFunctionToolCount: number;
}): boolean {
  if (input.localFunctionToolCount === 0) {
    return false;
  }
  return !input.webSearchEnabled || !includeResponsesToolDefinitions(input.purpose);
}

export function xaiResponsesLocalToolsUnsupportedMessage(): string {
  return "SpaceXSI Responses API does not support local function tools without built-in web search enabled; enable Web Search in the provider settings or use a Chat Completions endpoint.";
}

function createXaiInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readXaiProviderConfig(ctx.config);

  const requireApiKey = (): Promise<string> =>
    requireCredential(ctx, "apiKey", "SpaceXSI API key is not configured.");

  const toolClient = createXai({
    baseURL: parsed.baseUrl,
    apiKey: "placeholder",
    fetch: ctx.fetch,
  });

  const responses = createResponsesPreset(ctx, {
    baseUrl: parsed.baseUrl,
    apiKey: requireApiKey,
    storedState: false,
    skipDefaultOpenAiOptions: true,
    createModel: ({ modelName, apiKey, fetch }) => {
      const client = createXai({
        baseURL: parsed.baseUrl,
        ...(apiKey !== undefined ? { apiKey } : {}),
        fetch,
      });
      return client.responses(modelName);
    },
    buildProviderOptions: (request) => {
      const xaiOpts: Record<string, unknown> = {
        store: false,
      };
      if (request.knobs.effort !== undefined && XAI_EFFORT_TOKENS.has(request.knobs.effort)) {
        xaiOpts.reasoningEffort = request.knobs.effort;
      }
      const cacheKey = request.promptCacheKey?.trim();
      if (cacheKey) {
        xaiOpts.promptCacheKey = cacheKey;
      }
      if (request.knobs.serviceTier === "default" || request.knobs.serviceTier === "priority") {
        xaiOpts.serviceTier = request.knobs.serviceTier;
      }
      return { xai: xaiOpts };
    },
    buildExtraTools: (request): ToolSet | undefined => {
      if (!parsed.webSearchEnabled || !includeResponsesToolDefinitions(request.purpose)) {
        return undefined;
      }
      return {
        web_search: toolClient.tools.webSearch(),
      };
    },
  });

  const mediaOptions = {
    baseUrl: parsed.baseUrl,
    apiKey: requireApiKey,
  };

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: `${parsed.baseUrl}/models`,
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal,
      label: "SpaceXSI models request",
    });
  }

  return {
    chat: {
      async *streamTurn(request) {
        // This SDK requires the search definition alongside local functions.
        // Read-only prefix forks can keep both with selection disabled.
        if (
          request.purpose === "compaction-summary" ||
          (isToolPrefixFork(request.purpose) && !parsed.webSearchEnabled) ||
          request.purpose === "session-title" ||
          request.purpose === "worktree-naming"
        ) {
          yield* responses.chat.streamTurn({ ...request, tools: [] });
          return;
        }
        if (
          xaiResponsesRejectsLocalFunctionTools({
            webSearchEnabled: parsed.webSearchEnabled,
            purpose: request.purpose,
            localFunctionToolCount: request.tools.length,
          })
        ) {
          yield {
            type: "error",
            error: {
              kind: "invalid-request",
              retryable: false,
              message:
                request.purpose === "dream-collector"
                  ? "SpaceXSI Responses cannot run dream tools without provider-side search."
                  : xaiResponsesLocalToolsUnsupportedMessage(),
            },
          };
          return;
        }
        yield* responses.chat.streamTurn(request);
      },
    },
    jsonSchema: responses.jsonSchema,
    modelCapabilities: {
      imageGeneration: bindImageGeneration(createXaiImageGeneration(ctx, mediaOptions)),
      videoGeneration: bindVideoGeneration(createXaiVideoGeneration(ctx, mediaOptions)),
    },
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseXaiCatalogPayload(payload);
      },
    },
    describeModel: describeXaiModel,
    async testConnection(signal: AbortSignal): Promise<void> {
      await fetchModelsPayload(signal);
    },
  };
}

export const xaiProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createXaiInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [XAI_PROVIDER_ID]: xaiProvider,
    },
  };
}
