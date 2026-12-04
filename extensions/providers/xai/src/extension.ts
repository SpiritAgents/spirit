import { createXai } from "@ai-sdk/xai";
import type { LanguageModel, ToolSet } from "ai";

import {
  classifyHttpStatus,
  ProviderContractError,
  type JsonObject,
  type ModelCapability,
  type ModelProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
  type ProviderTurnPurpose,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

export const XAI_PROVIDER_ID = "xai";
export const DEFAULT_XAI_BASE_URL = "https://api.x.ai/v1";

const XAI_EFFORT_TOKENS: ReadonlySet<string> = new Set(["none", "low", "medium", "high"]);

export interface XaiProviderConfig {
  baseUrl: string;
  webSearchEnabled: boolean;
}

export function readXaiProviderConfig(config: JsonObject): XaiProviderConfig {
  const rawBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  const baseUrl = (rawBaseUrl || DEFAULT_XAI_BASE_URL).replace(/\/+$/u, "");
  const webSearchEnabled =
    typeof config.webSearchEnabled === "boolean" ? config.webSearchEnabled : true;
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
  return !input.webSearchEnabled || input.purpose !== "agent";
}

export function xaiResponsesLocalToolsUnsupportedMessage(): string {
  return "SpaceXSI Responses API does not support local function tools without built-in web search enabled; enable Web Search in the provider settings or use a Chat Completions endpoint.";
}

export function parseXaiCatalogPayload(payload: unknown): ModelProfile[] {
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

    const fallbackCaps: ModelCapability[] = ["languageModel"];
    const known = describeModelFromKnowledge(id, fallbackCaps);
    profiles.push(
      known ?? {
        name: id,
        capabilities: fallbackCaps,
      },
    );
  }
  return profiles;
}

function createXaiInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readXaiProviderConfig(ctx.config);

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "SpaceXSI API key is not configured.",
      });
    }
    return key;
  };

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
      return client.responses(modelName) as unknown as LanguageModel;
    },
    buildProviderOptions: (request) => {
      const xaiOpts: Record<string, unknown> = {
        store: false,
      };
      if (request.purpose === "code-completion") {
        xaiOpts.reasoningEffort = "none";
      } else {
        if (request.knobs.effort !== undefined && XAI_EFFORT_TOKENS.has(request.knobs.effort)) {
          xaiOpts.reasoningEffort = request.knobs.effort;
        }
        const cacheKey = request.promptCacheKey?.trim();
        if (cacheKey) {
          xaiOpts.promptCacheKey = cacheKey;
        }
      }
      if (request.knobs.serviceTier === "default" || request.knobs.serviceTier === "priority") {
        xaiOpts.serviceTier = request.knobs.serviceTier;
      }
      return { xai: xaiOpts };
    },
    buildExtraTools: (request): ToolSet | undefined => {
      if (!parsed.webSearchEnabled || request.purpose !== "agent") {
        return undefined;
      }
      return {
        web_search: toolClient.tools.webSearch(),
      };
    },
    isProviderBuiltinToolName: (name) =>
      name === "web_search" || name === "x_search" || name === "code_execution",
    providerBuiltinToolLabel: (name) =>
      name === "web_search"
        ? "Web Search"
        : name === "x_search"
          ? "X Search"
          : name === "code_execution"
            ? "Code Execution"
            : name,
  });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    let response: Response;
    try {
      response = await ctx.fetch(`${parsed.baseUrl}/models`, {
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
          message: `Failed to reach SpaceXSI models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `SpaceXSI models request failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    }
    return response.json();
  }

  return {
    chat: {
      async *streamTurn(request) {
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
              message: xaiResponsesLocalToolsUnsupportedMessage(),
            },
          };
          return;
        }
        yield* responses.chat.streamTurn(request);
      },
    },
    jsonSchema: responses.jsonSchema,
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseXaiCatalogPayload(payload);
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
